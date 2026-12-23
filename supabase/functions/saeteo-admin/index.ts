// 운영진 POST API: {"action": "...", "payload": {...}}.
// 매 요청마다 JWT·aal2·활성 관리자·역할을 서버에서 검증. actor는 토큰에서만 결정(payload의 actor 무시).
// 모든 쓰기는 service_role 전용 RPC(=단일 transaction + 감사로그)로 수행.
// 수정은 id + expected_row_version 조건부, 0행이면 409. 서버는 실패한 mutation을 재시도하지 않는다.
import { HttpError, json, serveJson, UUID_RE } from "../_shared/http.ts";
import { serviceClient } from "../_shared/env.ts";
import { type Admin, requireAdmin } from "../_shared/admin-auth.ts";

type Payload = Record<string, unknown>;
type Handler = (p: Payload, a: Admin) => Promise<unknown>;

const OWNER = new Set([
  "participants.assignmentTemplate", "participants.export", "groups.publishAll", "groups.hideAll",
  "settings.update", "admins.list", "admins.save", "admins.disable", "audit.list",
]);

function uuid(v: unknown, field = "id"): string {
  if (typeof v !== "string" || !UUID_RE.test(v)) throw new HttpError(400, "invalid_input", `${field} 형식이 올바르지 않습니다.`);
  return v.toLowerCase();
}
function version(v: unknown, nullable = false): number | null {
  if (nullable && (v === null || v === undefined)) return null;
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) {
    throw new HttpError(400, "invalid_input", "expected_row_version이 필요합니다.");
  }
  return v;
}
function bool(v: unknown, field: string): boolean {
  if (typeof v !== "boolean") throw new HttpError(400, "invalid_input", `${field} 값이 올바르지 않습니다.`);
  return v;
}
function obj(v: unknown, field = "data"): Payload {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new HttpError(400, "invalid_input", `${field} 형식이 올바르지 않습니다.`);
  return v as Payload;
}
function arr(v: unknown, max: number): unknown[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) {
    throw new HttpError(400, "invalid_input", `rows는 1~${max}행이어야 합니다.`);
  }
  return v;
}
function pick(o: Payload, keys: string[]): Payload {
  const r: Payload = {};
  for (const k of keys) if (k in o) r[k] = o[k];
  return r;
}
function page(p: Payload): { from: number; to: number } {
  const size = Math.min(Math.max(Number(p.page_size ?? 50) | 0, 1), 200);
  const n = Math.max(Number(p.page ?? 0) | 0, 0);
  return { from: n * size, to: n * size + size - 1 };
}
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

/** PostgREST/RPC 오류 → HTTP. 내부 SQL 세부 정보는 노출하지 않음(우리 RPC 메시지만 전달). */
function dbError(error: { message?: string; code?: string } | null): never {
  const msg = error?.message ?? "";
  const code = error?.code ?? "";
  if (msg.startsWith("not authorized")) throw new HttpError(403, "forbidden", "권한이 없습니다.");
  if (msg.startsWith("conflict") || msg.startsWith("stale group preview") || msg.startsWith("last owner")) {
    throw new HttpError(409, "conflict", msg.startsWith("stale group preview")
      ? "다른 변경이 먼저 반영되었습니다. 다시 미리보기 해 주세요."
      : msg.startsWith("last owner")
      ? "활성 owner가 최소 1명 필요합니다."
      : "다른 운영진이 먼저 수정했습니다. 최신 내용을 다시 불러와 비교해 주세요.");
  }
  if (msg.startsWith("not found")) throw new HttpError(404, "not_found", "대상을 찾을 수 없습니다.");
  if (
    msg.startsWith("invalid") || msg.startsWith("batch must cover") || msg.startsWith("duplicate application ref") ||
    msg.startsWith("inconsistent group name") || msg.startsWith("valid complete batch required") ||
    msg.startsWith("assignment row count mismatch")
  ) throw new HttpError(400, "invalid", msg.slice(0, 300));
  if (["23514", "23502", "22P02", "22001", "22007", "22008", "22023"].includes(code)) {
    throw new HttpError(400, "invalid", "입력값이 올바르지 않습니다.");
  }
  if (code === "23505") throw new HttpError(409, "conflict", "이미 존재하는 항목입니다.");
  console.error("db error", code || "unknown");
  throw new HttpError(500, "server_error", "잠시 후 다시 시도해 주세요.");
}

async function rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await serviceClient().rpc(fn, args);
  if (error) dbError(error);
  return data;
}

const NOTICE_FIELDS = ["title", "body", "home_summary", "show_home", "pinned", "is_published", "published_at"];
const QA_FIELDS = ["kind", "category", "question", "answer", "sort_order", "is_published", "published_at"];
const PARTICIPANT_FIELDS = ["application_ref", "name", "phone_last4", "department", "application_status"];
const PARTICIPANT_COLS = "id,application_ref,name,phone_last4,department,application_status,group_id,row_version,created_at,updated_at";

function contentHandlers(prefix: "notices" | "publicQa"): Record<string, Handler> {
  const table = prefix === "notices" ? "saeteo_notices" : "saeteo_public_qa";
  const kind = prefix === "notices" ? "notice" : "public_qa";
  return {
    [`${prefix}.list`]: async (p) => {
      let q = serviceClient().from(table).select("*");
      if (prefix === "publicQa" && (p.kind === "faq" || p.kind === "qna")) q = q.eq("kind", p.kind);
      q = prefix === "notices"
        ? q.order("pinned", { ascending: false }).order("created_at", { ascending: false })
        : q.order("kind").order("sort_order").order("created_at", { ascending: false });
      const { data, error } = await q.limit(500);
      if (error) dbError(error);
      return { items: data };
    },
    [`${prefix}.save`]: (p, a) =>
      rpc(prefix === "notices" ? "saeteo_admin_save_notice" : "saeteo_admin_save_public_qa", {
        p_actor: a.userId,
        p_id: uuid(p.id),
        p_expected_version: version(p.expected_row_version, true),
        p_data: pick(obj(p.data), prefix === "notices" ? NOTICE_FIELDS : QA_FIELDS),
      }),
    [`${prefix}.publish`]: (p, a) =>
      rpc("saeteo_admin_set_published", {
        p_actor: a.userId, p_kind: kind, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version),
        p_published: true, p_published_at: typeof p.published_at === "string" && p.published_at ? p.published_at : null,
      }),
    [`${prefix}.unpublish`]: (p, a) =>
      rpc("saeteo_admin_set_published", {
        p_actor: a.userId, p_kind: kind, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version),
        p_published: false, p_published_at: null,
      }),
    [`${prefix}.delete`]: async (p, a) => {
      await rpc("saeteo_admin_delete_content", {
        p_actor: a.userId, p_kind: kind, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version),
      });
      return { deleted: true };
    },
  };
}

const handlers: Record<string, Handler> = {
  "dashboard.get": (_p, a) => rpc("saeteo_admin_dashboard", { p_actor: a.userId }),
  "settings.get": async () => {
    const { data, error } = await serviceClient().from("saeteo_settings").select("*").eq("id", 1).single();
    if (error) dbError(error);
    return data;
  },
  "settings.update": (p, a) =>
    rpc("saeteo_admin_update_settings", {
      p_actor: a.userId,
      p_registration_lookup: bool(p.registration_lookup_enabled, "registration_lookup_enabled"),
      p_qna_submission: bool(p.qna_submission_enabled, "qna_submission_enabled"),
    }),

  ...contentHandlers("notices"),
  ...contentHandlers("publicQa"),

  "questions.list": async (p) => {
    const { from, to } = page(p);
    let q = serviceClient().from("saeteo_qna_private")
      .select("id,category,question,status,answer,answered_at,public_item_id,row_version,created_at", { count: "exact" })
      .order("created_at", { ascending: false }).range(from, to);
    if (p.status === "pending" || p.status === "answered" || p.status === "closed") q = q.eq("status", p.status);
    const { data, error, count } = await q;
    if (error) dbError(error);
    return { items: data, total: count };
  },
  "questions.answer": (p, a) =>
    rpc("saeteo_admin_answer_question", {
      p_actor: a.userId, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version),
      p_answer: typeof p.answer === "string" ? p.answer : null,
    }),
  "questions.close": (p, a) =>
    rpc("saeteo_admin_close_question", { p_actor: a.userId, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version) }),
  "questions.publishPublic": (p, a) => {
    if (p.confirmed_no_personal_info !== true) {
      throw new HttpError(400, "invalid_input", "공개 문구에 개인정보가 없는지 확인해 주세요.");
    }
    return rpc("saeteo_admin_publish_question_public", {
      p_actor: a.userId, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version),
      p_public_id: uuid(p.public_id, "public_id"),
      p_category: typeof p.category === "string" ? p.category : null,
      p_question: typeof p.question === "string" ? p.question : null,
      p_answer: typeof p.answer === "string" ? p.answer : null,
      p_publish: p.publish === true,
    });
  },

  "participants.list": async (p) => {
    const { from, to } = page(p);
    let q = serviceClient().from("saeteo_participants")
      .select(`${PARTICIPANT_COLS},saeteo_groups(group_name)`, { count: "exact" })
      .order("created_at", { ascending: true }).order("application_ref").range(from, to);
    if (["pending", "confirmed", "cancelled"].includes(String(p.status))) q = q.eq("application_status", p.status as string);
    if (typeof p.q === "string" && p.q.trim()) {
      const field = ["name", "application_ref", "department", "phone_last4"].includes(String(p.field)) ? String(p.field) : "name";
      q = q.ilike(field, `%${likeEscape(p.q.trim().normalize("NFC").slice(0, 80))}%`);
    }
    const { data, error, count } = await q;
    if (error) dbError(error);
    return { items: data, total: count };
  },
  "participants.save": (p, a) => {
    const data = pick(obj(p.data), PARTICIPANT_FIELDS);
    if (version(p.expected_row_version, true) === null && (typeof data.application_ref !== "string" || !data.application_ref.trim())) {
      data.application_ref = `manual-${crypto.randomUUID()}`; // 원본 폼 ID가 없을 때 서버가 발급
    }
    return rpc("saeteo_admin_save_participant", {
      p_actor: a.userId, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version, true), p_data: data,
    });
  },
  "participants.cancel": (p, a) =>
    rpc("saeteo_admin_cancel_participant", { p_actor: a.userId, p_id: uuid(p.id), p_expected_version: version(p.expected_row_version) }),
  "participants.importPreview": async (p, a) => ({
    rows: await rpc("saeteo_admin_preview_participants", {
      p_actor: a.userId, p_rows: arr(p.rows, 200).map((r) => pick(obj(r, "row"), PARTICIPANT_FIELDS)),
    }),
  }),
  "participants.importCommit": (p, a) =>
    rpc("saeteo_admin_import_participants", {
      p_actor: a.userId,
      p_rows: arr(p.rows, 200).map((r) => pick(obj(r, "row"), [...PARTICIPANT_FIELDS, "expected_row_version"])),
    }),
  "participants.assignmentTemplate": async (p, a) => {
    const cols = p.include_phone_last4 === true ? "application_ref,name,department,phone_last4" : "application_ref,name,department";
    const { data, error } = await serviceClient().from("saeteo_participants").select(cols)
      .eq("application_status", "confirmed").order("department").order("name").order("application_ref").limit(2000);
    if (error) dbError(error);
    await rpc("saeteo_admin_log_export", { p_actor: a.userId, p_action: "participants.assignmentTemplate", p_count: data?.length ?? 0 });
    return { rows: data };
  },
  "participants.export": async (_p, a) => {
    const { data, error } = await serviceClient().from("saeteo_participants")
      .select("application_ref,name,phone_last4,department,application_status,saeteo_groups(group_code,group_name)")
      .order("application_ref").limit(5000);
    if (error) dbError(error);
    await rpc("saeteo_admin_log_export", { p_actor: a.userId, p_action: "participants.export", p_count: data?.length ?? 0 });
    return { rows: data };
  },

  "groups.summary": (_p, a) => rpc("saeteo_admin_group_summary", { p_actor: a.userId }),
  "groups.importPreview": (p, a) =>
    rpc("saeteo_admin_preview_group_batch", {
      p_actor: a.userId, p_rows: arr(p.rows, 2000).map((r) => pick(obj(r, "row"), ["application_ref", "group_code", "group_name"])),
    }),
  "groups.applyBatch": async (p, a) => {
    if (p.confirm_replace_all !== true) throw new HttpError(400, "invalid_input", "기존 조 편성 전체 교체를 확인해 주세요.");
    const revision = await rpc("saeteo_apply_group_batch", {
      p_rows: arr(p.rows, 2000).map((r) => pick(obj(r, "row"), ["application_ref", "group_code", "group_name"])),
      p_actor: a.userId,
      p_expected_revision: version(p.expected_revision),
    });
    return { group_revision: revision };
  },
  "groups.publishAll": async (p, a) => {
    await rpc("saeteo_set_group_publication", { p_enabled: true, p_actor: a.userId, p_expected_revision: version(p.expected_revision) });
    return { published: true };
  },
  "groups.hideAll": async (p, a) => {
    await rpc("saeteo_set_group_publication", { p_enabled: false, p_actor: a.userId, p_expected_revision: version(p.expected_revision) });
    return { published: false };
  },

  "admins.list": async () => {
    const db = serviceClient();
    const { data, error } = await db.from("saeteo_admins").select("user_id,display_name,role,active,created_at,updated_at")
      .order("created_at");
    if (error) dbError(error);
    const items = [];
    for (const r of data ?? []) {
      const { data: u } = await db.auth.admin.getUserById(r.user_id);
      const factors = (u?.user?.factors ?? []) as { factor_type: string; status: string }[];
      items.push({ ...r, email: u?.user?.email ?? null, mfa_verified: factors.some((f) => f.factor_type === "totp" && f.status === "verified") });
    }
    return { items };
  },
  "admins.save": async (p, a) => {
    let userId: string;
    if (typeof p.user_id === "string" && p.user_id) userId = uuid(p.user_id, "user_id");
    else if (typeof p.email === "string" && /^[^@\s]+@[^@\s]+$/.test(p.email.trim())) {
      const email = p.email.trim().toLowerCase();
      let found: string | null = null;
      for (let pageNo = 1; pageNo <= 10 && !found; pageNo++) {
        const { data, error } = await serviceClient().auth.admin.listUsers({ page: pageNo, perPage: 200 });
        if (error) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
        found = data.users.find((u) => (u.email ?? "").toLowerCase() === email)?.id ?? null;
        if (data.users.length < 200) break;
      }
      if (!found) throw new HttpError(404, "not_found", "해당 Auth 계정이 없습니다. Supabase에서 먼저 초대해 주세요.");
      userId = found;
    } else throw new HttpError(400, "invalid_input", "user_id 또는 email이 필요합니다.");
    if (p.role !== "owner" && p.role !== "editor") throw new HttpError(400, "invalid_input", "role 값이 올바르지 않습니다.");
    return rpc("saeteo_admin_save_admin", {
      p_actor: a.userId, p_user_id: userId, p_display_name: typeof p.display_name === "string" ? p.display_name : null,
      p_role: p.role, p_active: p.active === undefined ? true : bool(p.active, "active"),
    });
  },
  "admins.disable": async (p, a) => {
    const userId = uuid(p.user_id, "user_id");
    const { data, error } = await serviceClient().from("saeteo_admins").select("display_name,role").eq("user_id", userId).maybeSingle();
    if (error) dbError(error);
    if (!data) throw new HttpError(404, "not_found", "운영진을 찾을 수 없습니다.");
    return rpc("saeteo_admin_save_admin", {
      p_actor: a.userId, p_user_id: userId, p_display_name: data.display_name, p_role: data.role, p_active: false,
    });
  },
  "audit.list": async (p) => {
    const { from, to } = page(p);
    const { data, error, count } = await serviceClient().from("saeteo_admin_audit")
      .select("id,actor_id,action,entity_type,entity_id,affected_count,created_at,saeteo_admins(display_name)", { count: "exact" })
      .order("id", { ascending: false }).range(from, to);
    if (error) dbError(error);
    return { items: data, total: count };
  },
};

Deno.serve(serveJson({ maxBytes: 1_500_000 }, async (body, req, origin) => {
  const action = body.action;
  if (typeof action !== "string" || !Object.hasOwn(handlers, action)) {
    throw new HttpError(400, "unknown_action", "알 수 없는 작업입니다.");
  }
  const admin = await requireAdmin(req);
  if (OWNER.has(action) && admin.role !== "owner") throw new HttpError(403, "forbidden", "owner 권한이 필요합니다.");
  const payload = body.payload === undefined ? {} : obj(body.payload, "payload");
  const result = await handlers[action](payload, admin);
  return json(origin, 200, { ok: true, role: admin.role, result });
}));
