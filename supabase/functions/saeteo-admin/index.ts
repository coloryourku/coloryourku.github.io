// 운영진 POST API: {"action": "...", "payload": {...}}.
// 매 요청마다 JWT·aal2·활성 관리자·역할을 서버에서 검증. actor는 토큰에서만 결정(payload의 actor 무시).
// 모든 쓰기는 service_role 전용 RPC(=단일 transaction + 감사로그)로 수행.
// 수정은 id + expected_row_version 조건부, 0행이면 409. 서버는 실패한 mutation을 재시도하지 않는다.
import { HttpError, json, serveJson, UUID_RE } from "../_shared/http.ts";
import { serviceClient } from "../_shared/env.ts";
import { type Admin, requireAdmin } from "../_shared/admin-auth.ts";
import { takeRateLimits } from "../_shared/guard.ts";
import {
  FORM_ID_RE, type FormMapping, getFormQuestions, googleStatus, listResponses, responseToRow,
} from "../_shared/google-forms.ts";
import { consentFields } from "../_shared/email.ts";
import type { User } from "npm:@supabase/supabase-js@2.121.0";

type Payload = Record<string, unknown>;
type Ctx = { origin: string };
type Handler = (p: Payload, a: Admin, ctx: Ctx) => Promise<unknown>;

const OWNER = new Set([
  "participants.assignmentTemplate", "participants.export", "groups.publishAll", "groups.hideAll",
  "settings.update", "admins.list", "admins.save", "admins.disable", "audit.list",
  "admins.invite", "admins.inviteResend", "admins.inviteCancel", "admins.inviteRepair",
  "forms.questions", "forms.saveConfig", "groups.rosterSet",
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

/* ───────── 운영진 초대 공통 ───────── */
const EMAIL_RE = /^[^@\s"'<>()\[\],;:\\]{1,64}@[A-Za-z0-9.-]{1,185}\.[A-Za-z]{2,24}$/;
function emailOf(v: unknown): string {
  const e = typeof v === "string" ? v.trim().toLowerCase() : "";
  if (e.length > 254 || !EMAIL_RE.test(e)) throw new HttpError(400, "invalid_input", "이메일 형식이 올바르지 않습니다.");
  return e;
}
function nameOf(v: unknown): string {
  const n = typeof v === "string" ? v.trim().normalize("NFC") : "";
  if ([...n].length < 1 || [...n].length > 80) throw new HttpError(400, "invalid_input", "운영진 이름은 1~80자로 입력해 주세요.");
  return n;
}
/** 역할 기본값 editor. owner 지정은 confirm_owner=true가 있어야 한다(목록 수정에서 기존 owner 유지 시는 예외: allowKeep). */
function roleOf(v: unknown, confirmOwner: unknown, allowKeep = false): "owner" | "editor" {
  if (v !== "owner" && v !== "editor") throw new HttpError(400, "invalid_input", "역할 값이 올바르지 않습니다.");
  if (v === "owner" && !allowKeep && confirmOwner !== true) {
    throw new HttpError(400, "owner_confirm_required", "owner 지정은 별도 확인이 필요합니다.");
  }
  return v;
}
function adminUrl(origin: string): string {
  return origin.replace(/\/$/, "") + "/admin.html";
}
async function allAuthUsers(): Promise<User[]> {
  const out: User[] = [];
  for (let pageNo = 1; pageNo <= 10; pageNo++) {
    const { data, error } = await serviceClient().auth.admin.listUsers({ page: pageNo, perPage: 200 });
    if (error) throw new HttpError(503, "unavailable", "계정 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    out.push(...data.users);
    if (data.users.length < 200) break;
  }
  return out;
}
async function findAuthUser(email: string): Promise<User | null> {
  return (await allAuthUsers()).find((u) => (u.email ?? "").toLowerCase() === email) ?? null;
}
function mfaVerified(u: User | null): boolean {
  return ((u?.factors ?? []) as { factor_type: string; status: string }[]).some((f) => f.factor_type === "totp" && f.status === "verified");
}
/** u는 getUserById 결과여야 한다(factors 포함). 초대 진행 상태: invited(메일 발송·수락 전) → mfa_pending(비밀번호 설정, OTP 미등록) → ready. 비활성은 disabled. */
function authState(u: User | null, active: boolean) {
  const mfa = mfaVerified(u);
  const status = !u ? "missing" : !active ? "disabled" : !u.email_confirmed_at ? "invited" : !mfa ? "mfa_pending" : "ready";
  return {
    email: u?.email ?? null, mfa_verified: mfa, status,
    invited_at: u?.invited_at ?? null, last_sign_in_at: u?.last_sign_in_at ?? null,
    can_resend: !!u && !u.email_confirmed_at && !u.last_sign_in_at,
    can_cancel: !!u && !!u.invited_at && !u.email_confirmed_at && !u.last_sign_in_at,
  };
}
/** 수락 전(비밀번호 미설정, 로그인 기록 없음) 초대 계정만 반환. */
async function pendingInvite(userId: string): Promise<User> {
  const { data, error } = await serviceClient().auth.admin.getUserById(userId);
  if (error || !data?.user) throw new HttpError(404, "not_found", "초대를 찾을 수 없습니다.");
  const u = data.user;
  if (!u.invited_at || u.email_confirmed_at || u.last_sign_in_at) {
    throw new HttpError(409, "invite_accepted", "이미 초대를 수락한 계정입니다. 취소 대신 비활성화를 사용해 주세요.");
  }
  return u;
}
/** 같은 owner 10회/시간, 같은 이메일 3회/시간(재발송 포함). Supabase Auth 메일 발송 한도와 별개. */
async function inviteLimits(actor: string, email: string): Promise<void> {
  await takeRateLimits([
    { scope: "admin-invite:actor", key: actor, limit: 10, windowSeconds: 3600 },
    { scope: "admin-invite:email", key: email, limit: 3, windowSeconds: 3600 },
  ]);
}
/** 기존 owner를 강등·비활성화할 때, 실제 로그인 가능한(이메일 인증 + OTP 등록) 다른 활성 owner가 있어야 한다. */
async function requireOtherReadyOwner(exceptUserId: string): Promise<void> {
  const { data, error } = await serviceClient().from("saeteo_admins").select("user_id").eq("role", "owner").eq("active", true);
  if (error) dbError(error);
  const others = (data ?? []).map((r) => r.user_id).filter((id) => id !== exceptUserId);
  for (const id of others) {
    const { data: u } = await serviceClient().auth.admin.getUserById(id);
    if (u?.user?.email_confirmed_at && mfaVerified(u.user)) return;
  }
  throw new HttpError(409, "conflict", "OTP까지 등록을 마친 다른 활성 owner가 최소 1명 필요합니다.");
}
/** 초대 작업 기록(작업 코드·대상 ID만). 기록 실패는 오류 코드 이름만 로그에 남긴다. */
async function auditSafe(actor: string, action: string, entityId: string | null): Promise<void> {
  const { error } = await serviceClient().rpc("saeteo_audit", {
    p_actor: actor, p_action: action, p_entity: "admin", p_entity_id: entityId, p_count: 1,
  });
  if (error) console.error("audit failed", action, error.code ?? "unknown");
}
/** Supabase Auth 초대 오류 → 운영진이 이해할 수 있는 실패 사유. 내부 메시지·이메일은 노출하지 않는다. */
function inviteError(e: { code?: string; status?: number; message?: string } | null): HttpError {
  const code = e?.code ?? "";
  const msg = (e?.message ?? "").toLowerCase();
  if (code === "over_email_send_rate_limit" || e?.status === 429) {
    return new HttpError(429, "email_rate_limited", "메일 발송 한도에 걸렸습니다(Supabase 메일 한도). 잠시 후 재발송해 주세요.");
  }
  if (code === "email_exists" || code === "user_already_exists") {
    return new HttpError(409, "account_exists", "이미 가입된 계정입니다.");
  }
  if (code === "email_address_invalid" || code === "validation_failed") {
    return new HttpError(400, "invalid_email", "이메일 주소를 확인해 주세요.");
  }
  if (code === "email_address_not_authorized" || msg.includes("not authorized")) {
    return new HttpError(502, "email_not_authorized", "기본 메일 서버가 이 주소로 발송하지 않습니다. 사용자 지정 SMTP 설정이 필요합니다.");
  }
  return new HttpError(502, "email_send_failed", "초대 메일을 보내지 못했습니다. 잠시 후 다시 시도해 주세요.");
}

const NOTICE_FIELDS = ["title", "body", "home_summary", "show_home", "pinned", "is_published", "published_at"];
const QA_FIELDS = ["kind", "category", "question", "answer", "sort_order", "is_published", "published_at"];
const PARTICIPANT_FIELDS = ["application_ref", "name", "phone_last4", "department", "application_status", "division"];
// 참가자→조 외래키가 2개(group_id, (group_id, division_code))라 PostgREST 임베드는 이름을 지정해야 한다.
const GROUP_EMBED = "saeteo_groups!saeteo_participants_group_id_fkey";
const GROUP_ROW_FIELDS = ["application_ref", "group_code", "group_name", "division"];
/** 학부 코드(BME 등). 실제 존재 여부는 DB가 확인한다. */
function division(v: unknown, nullable = true): string | null {
  if (nullable && (v === null || v === undefined || v === "")) return null;
  if (typeof v !== "string" || !/^[A-Z]{2,8}$/.test(v)) throw new HttpError(400, "invalid_input", "학부 코드가 올바르지 않습니다.");
  return v;
}
const IMPORT_MAX = 1000;
/** 명단 행: 허용 열만 + 동의·이메일(이메일 원문은 해시로 바꾸고 버린다). 클라이언트가 보낸 email_hash는 받지 않는다. */
async function rowsWithConsent(rows: unknown[], fields: string[]): Promise<Payload[]> {
  const out: Payload[] = [];
  for (const r of rows) {
    const o = obj(r, "row");
    out.push({ ...pick(o, fields), ...(await consentFields(o)) });
  }
  return out;
}
function formId(v: unknown): string {
  if (typeof v !== "string") throw new HttpError(400, "invalid_input", "폼 ID가 필요합니다.");
  // 폼 주소 전체를 붙여 넣어도 /forms/d/<ID>/ 에서 ID만 꺼낸다(응답용 /d/e/ 주소는 편집 ID가 아니므로 거부).
  const s = v.trim();
  if (/\/forms\/d\/e\//.test(s)) {
    throw new HttpError(400, "invalid_input", "응답용 주소(/d/e/...)가 아니라 폼 편집 화면 주소(/forms/d/.../edit)의 ID를 넣어 주세요.");
  }
  const m = /\/forms\/d\/([A-Za-z0-9_-]+)/.exec(s);
  const id = m ? m[1] : s;
  if (!FORM_ID_RE.test(id)) throw new HttpError(400, "invalid_input", "폼 ID 형식이 올바르지 않습니다.");
  return id;
}
async function formLimits(actor: string): Promise<void> {
  await takeRateLimits([{ scope: "forms-google:actor", key: actor, limit: 60, windowSeconds: 3600 }]);
}
type SnapRow = { row: Record<string, string>; issues: string[]; submitted_at: string };
/** 연결된 폼의 전체 응답을 명단 행으로 바꾸고, 기존 행은 DB의 현재 신청 상태를 유지한다. hash = 미리보기와 반영 사이 변경 확인. */
async function formSnapshot(actor: string): Promise<{ title: string; hash: string; rows: SnapRow[] }> {
  const cfg = await rpc("saeteo_admin_get_form_config", { p_actor: actor }) as
    { form_id: string | null; form_title: string | null; mapping: FormMapping; phone_mode: "full" | "last4" };
  if (!cfg.form_id) throw new HttpError(400, "not_configured", "연결된 Google 폼이 없습니다. owner가 먼저 폼을 연결해 주세요.");
  const responses = await listResponses(cfg.form_id);
  const rows: SnapRow[] = [];
  for (const r of responses) {
    const x = responseToRow(r, cfg.mapping, cfg.phone_mode);
    const { email, ...row } = x.row as Record<string, unknown>;
    rows.push({ row: { ...row, ...(await consentFields({ ...row, email })) } as Record<string, string>, issues: x.issues, submitted_at: r.lastSubmittedTime });
  }
  const refs = rows.map((x) => x.row.application_ref);
  const status = new Map<string, string>();
  for (let i = 0; i < refs.length; i += 500) {
    const { data, error } = await serviceClient().from("saeteo_participants").select("application_ref,application_status,row_version")
      .in("application_ref", refs.slice(i, i + 500));
    if (error) dbError(error);
    for (const d of data ?? []) status.set(d.application_ref, `${d.application_status}:${d.row_version}`);
  }
  for (const x of rows) {
    const s = status.get(x.row.application_ref);
    if (s) x.row.application_status = s.split(":")[0]; // 폼 동기화는 기존 신청 상태(참가 확정 등)를 절대 바꾸지 않는다
  }
  rows.sort((p, q) => p.row.application_ref < q.row.application_ref ? -1 : 1);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(
    rows.map((x) => [x.row, x.issues, status.get(x.row.application_ref) ?? null])))));
  return { title: cfg.form_title ?? "", hash: [...digest].map((b) => b.toString(16).padStart(2, "0")).join(""), rows };
}
const PARTICIPANT_COLS = "id,application_ref,name,phone_last4,department,application_status,division_code,group_id,row_version,created_at,updated_at";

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
      .select(`${PARTICIPANT_COLS},name_public,email_hash,${GROUP_EMBED}(group_code,group_name)`, { count: "exact" })
      .order("created_at", { ascending: true }).order("application_ref").range(from, to);
    if (["pending", "confirmed", "cancelled"].includes(String(p.status))) q = q.eq("application_status", p.status as string);
    if (p.division === "NONE") q = q.is("division_code", null);
    else if (p.division) q = q.eq("division_code", division(p.division) as string);
    if (typeof p.q === "string" && p.q.trim()) {
      const field = ["name", "application_ref", "department", "phone_last4"].includes(String(p.field)) ? String(p.field) : "name";
      q = q.ilike(field, `%${likeEscape(p.q.trim().normalize("NFC").slice(0, 80))}%`);
    }
    const { data, error, count } = await q;
    if (error) dbError(error);
    // 이메일 해시는 화면으로 보내지 않고 등록 여부만 알린다.
    const items = (data ?? []).map(({ email_hash, ...x }) => ({ ...x, has_email: !!email_hash }));
    return { items, total: count };
  },
  "participants.save": async (p, a) => {
    const raw = obj(p.data);
    const data = { ...pick(raw, PARTICIPANT_FIELDS), ...(await consentFields(raw)) };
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
      p_actor: a.userId, p_rows: await rowsWithConsent(arr(p.rows, IMPORT_MAX), PARTICIPANT_FIELDS),
    }),
  }),
  "participants.importCommit": async (p, a) =>
    rpc("saeteo_admin_import_participants", {
      p_actor: a.userId,
      p_rows: await rowsWithConsent(arr(p.rows, IMPORT_MAX), [...PARTICIPANT_FIELDS, "expected_row_version", "confirm_change"]),
    }),
  "participants.stats": (_p, a) => rpc("saeteo_admin_participant_stats", { p_actor: a.userId }),

  /* Google Forms: owner가 폼 연결·질문 매핑, 운영진이 응답 가져오기(미리보기 → 선택 행만 반영). */
  "forms.status": async (_p, a) => ({
    ...googleStatus(),
    config: await rpc("saeteo_admin_get_form_config", { p_actor: a.userId }),
  }),
  "forms.questions": async (p, a) => {
    await formLimits(a.userId);
    return await getFormQuestions(formId(p.form_id));
  },
  "forms.saveConfig": (p, a) => {
    const m = obj(p.mapping, "mapping");
    const mapping: Record<string, string | null> = {};
    for (const k of ["name", "phone", "division", "department", "email", "consent"]) {
      const v = m[k];
      if (v === null || v === undefined || v === "") mapping[k] = null;
      else if (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v)) mapping[k] = v;
      else throw new HttpError(400, "invalid_input", "질문 매핑이 올바르지 않습니다.");
    }
    return rpc("saeteo_admin_save_form_config", {
      p_actor: a.userId, p_expected_version: version(p.expected_row_version),
      p_form_id: p.form_id === null || p.form_id === "" ? null : formId(p.form_id),
      p_form_title: typeof p.form_title === "string" ? p.form_title.slice(0, 300) : null,
      p_mapping: mapping, p_phone_mode: p.phone_mode === "last4" ? "last4" : "full",
    });
  },
  "forms.syncPreview": async (_p, a) => {
    await formLimits(a.userId);
    const snap = await formSnapshot(a.userId);
    const results: unknown[] = [];
    for (let i = 0; i < snap.rows.length; i += IMPORT_MAX) {
      const chunk = snap.rows.slice(i, i + IMPORT_MAX).map((x) => x.row);
      results.push(...(await rpc("saeteo_admin_preview_participants", { p_actor: a.userId, p_rows: chunk }) as unknown[]));
    }
    return {
      form_title: snap.title, snapshot: snap.hash, total: snap.rows.length,
      items: snap.rows.map((x, i) => {
        const { email_hash, ...row } = x.row as Record<string, unknown>;
        return { ...row, has_email: typeof email_hash === "string" && email_hash !== "invalid", submitted_at: x.submitted_at, issues: x.issues, preview: results[i] };
      }),
    };
  },
  "forms.syncCommit": async (p, a) => {
    await formLimits(a.userId);
    const picked = arr(p.rows, IMPORT_MAX).map((r) => obj(r, "row"));
    const snap = await formSnapshot(a.userId);
    if (typeof p.snapshot !== "string" || p.snapshot !== snap.hash) {
      throw new HttpError(409, "conflict", "미리보기 이후 폼 응답이나 명단이 바뀌었습니다. 다시 가져오기(미리보기) 해 주세요.");
    }
    const byRef = new Map(snap.rows.map((x) => [x.row.application_ref, x]));
    const seen = new Set<string>();
    const rows = picked.map((r) => {
      const ref = String(r.application_ref ?? "");
      const x = byRef.get(ref);
      if (!x || seen.has(ref)) throw new HttpError(400, "invalid_input", "선택한 응답을 찾을 수 없습니다. 다시 미리보기 해 주세요.");
      if (x.issues.length) throw new HttpError(400, "invalid", "오류가 있는 응답은 반영할 수 없습니다.");
      seen.add(ref);
      return { ...x.row, expected_row_version: version(r.expected_row_version, true), confirm_change: r.confirm_change === true };
    });
    const res = await rpc("saeteo_admin_import_participants", { p_actor: a.userId, p_rows: rows });
    await rpc("saeteo_admin_mark_form_sync", { p_actor: a.userId });
    return res;
  },
  "participants.assignmentTemplate": async (p, a) => {
    const cols = p.include_phone_last4 === true
      ? "application_ref,name,department,division_code,phone_last4" : "application_ref,name,department,division_code";
    const div = division(p.division);
    let q = serviceClient().from("saeteo_participants").select(cols).eq("application_status", "confirmed");
    if (div) q = q.eq("division_code", div);
    const { data, error } = await q.order("division_code").order("department").order("name").order("application_ref").limit(2000);
    if (error) dbError(error);
    await rpc("saeteo_admin_log_export", { p_actor: a.userId, p_action: "participants.assignmentTemplate", p_count: data?.length ?? 0 });
    return { rows: data };
  },
  "participants.export": async (_p, a) => {
    const { data, error } = await serviceClient().from("saeteo_participants")
      .select(`application_ref,name,phone_last4,department,application_status,division_code,${GROUP_EMBED}(group_code,group_name)`)
      .order("application_ref").limit(5000);
    if (error) dbError(error);
    await rpc("saeteo_admin_log_export", { p_actor: a.userId, p_action: "participants.export", p_count: data?.length ?? 0 });
    return { rows: data };
  },

  "divisions.list": async () => {
    const { data, error } = await serviceClient().from("saeteo_divisions").select("code,name,sort_order").order("sort_order");
    if (error) dbError(error);
    return { items: data };
  },
  "groups.summary": async (_p, a) => {
    const s = await rpc("saeteo_admin_group_summary", { p_actor: a.userId }) as { settings: Record<string, unknown> };
    const { data, error } = await serviceClient().from("saeteo_settings").select("group_roster_enabled").eq("id", 1).single();
    if (error) dbError(error);
    s.settings.group_roster_enabled = data.group_roster_enabled;
    return s;
  },
  "groups.rosterSet": (p, a) =>
    rpc("saeteo_admin_set_group_roster", { p_actor: a.userId, p_enabled: bool(p.enabled, "enabled") }),
  // division이 있으면 그 학부만, 없으면 기존처럼 전체 학부 CSV.
  "groups.importPreview": (p, a) => {
    const rows = arr(p.rows, 2000).map((r) => pick(obj(r, "row"), GROUP_ROW_FIELDS));
    const div = division(p.division);
    return div
      ? rpc("saeteo_admin_preview_division_group_batch", { p_actor: a.userId, p_division: div, p_rows: rows })
      : rpc("saeteo_admin_preview_group_batch", { p_actor: a.userId, p_rows: rows });
  },
  "groups.applyBatch": async (p, a) => {
    const div = division(p.division);
    if (p.confirm_replace_all !== true) {
      throw new HttpError(400, "invalid_input", div ? "이 학부의 기존 조 편성 교체를 확인해 주세요." : "기존 조 편성 전체 교체를 확인해 주세요.");
    }
    const rows = arr(p.rows, 2000).map((r) => pick(obj(r, "row"), GROUP_ROW_FIELDS));
    if (div) {
      return await rpc("saeteo_apply_division_group_batch", {
        p_rows: rows, p_actor: a.userId, p_division: div, p_expected_revision: version(p.expected_revision),
      });
    }
    const revision = await rpc("saeteo_apply_group_batch", {
      p_rows: rows, p_actor: a.userId, p_expected_revision: version(p.expected_revision),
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
    // listUsers 응답에는 OTP(factors) 정보가 없으므로 운영진 상태는 계정별 조회로 판정한다.
    const items = [];
    for (const r of data ?? []) {
      const { data: u } = await db.auth.admin.getUserById(r.user_id);
      items.push({ ...r, ...authState(u?.user ?? null, r.active) });
    }
    const users = await allAuthUsers();
    const adminIds = new Set((data ?? []).map((r) => r.user_id));
    // 초대 메일은 발송됐지만 권한 등록이 안 된 계정(복구 대상). 수락 전 계정만 표시한다.
    const orphans = users.filter((u) => !adminIds.has(u.id) && u.invited_at && !u.email_confirmed_at && !u.last_sign_in_at)
      .map((u) => ({ user_id: u.id, email: u.email ?? null, invited_at: u.invited_at, status: "unregistered" }));
    return { items, orphans };
  },
  // 관리자 페이지에서 새 운영진 초대: Auth 초대 메일 발송 → 권한 등록(같은 요청). 기존 계정·기존 권한은 덮어쓰지 않는다.
  "admins.invite": async (p, a, ctx) => {
    const email = emailOf(p.email);
    const name = nameOf(p.display_name);
    const role = roleOf(p.role ?? "editor", p.confirm_owner);
    await inviteLimits(a.userId, email);
    const existing = await findAuthUser(email);
    if (existing) {
      const { data: row, error } = await serviceClient().from("saeteo_admins").select("user_id").eq("user_id", existing.id).maybeSingle();
      if (error) dbError(error);
      if (row) throw new HttpError(409, "already_admin", "이미 운영진으로 등록된 계정입니다. 목록에서 상태를 확인해 주세요.");
      if (existing.email_confirmed_at || existing.last_sign_in_at) {
        throw new HttpError(409, "account_exists", "이미 가입된 계정입니다. 기존 계정에 권한을 주려면 아래 '기존 계정에 권한 지정'을 사용해 주세요.");
      }
      throw new HttpError(409, "invite_unregistered", "권한 등록이 끝나지 않은 초대가 있습니다. 목록의 '권한 등록 재시도' 또는 '초대 취소'를 사용해 주세요.");
    }
    const { data: inv, error: invErr } = await serviceClient().auth.admin.inviteUserByEmail(email, { redirectTo: adminUrl(ctx.origin) });
    if (invErr || !inv?.user?.id) {
      await auditSafe(a.userId, "admins.inviteFailed", null);
      throw inviteError(invErr);
    }
    const userId = inv.user.id;
    const { error: regErr } = await serviceClient().rpc("saeteo_admin_save_admin", {
      p_actor: a.userId, p_user_id: userId, p_display_name: name, p_role: role, p_active: true,
    });
    if (regErr) {
      // 복구: 방금 만든 초대 계정을 지워 원상태로 되돌린다. 실패하면 '권한 미등록 초대'로 목록에 남아 재시도·취소할 수 있다.
      const { error: delErr } = await serviceClient().auth.admin.deleteUser(userId);
      await auditSafe(a.userId, "admins.inviteFailed", delErr ? userId : null);
      if (!delErr) throw new HttpError(500, "register_failed", "권한 등록에 실패해 초대를 취소했습니다. 잠시 후 다시 초대해 주세요.");
      throw new HttpError(500, "register_failed_unregistered", "초대 메일은 발송됐지만 권한 등록에 실패했습니다. 목록의 '권한 등록 재시도' 또는 '초대 취소'를 사용해 주세요.");
    }
    await auditSafe(a.userId, "admins.invite", userId);
    return { user_id: userId, status: "invited" };
  },
  "admins.inviteResend": async (p, a, ctx) => {
    const u = await pendingInvite(uuid(p.user_id, "user_id"));
    const email = (u.email ?? "").toLowerCase();
    await inviteLimits(a.userId, email);
    const { error } = await serviceClient().auth.admin.inviteUserByEmail(email, { redirectTo: adminUrl(ctx.origin) });
    if (error) {
      await auditSafe(a.userId, "admins.inviteFailed", u.id);
      throw inviteError(error);
    }
    await auditSafe(a.userId, "admins.inviteResend", u.id);
    return { user_id: u.id, status: "invited" };
  },
  // 수락 전(비밀번호 미설정·로그인 기록 없음) 초대만 취소(Auth 계정 삭제 → 권한 행도 함께 삭제). 수락한 계정은 비활성화를 쓴다.
  "admins.inviteCancel": async (p, a) => {
    const u = await pendingInvite(uuid(p.user_id, "user_id"));
    const { error } = await serviceClient().auth.admin.deleteUser(u.id);
    if (error) throw new HttpError(502, "cancel_failed", "초대를 취소하지 못했습니다. 잠시 후 다시 시도해 주세요.");
    await auditSafe(a.userId, "admins.inviteCancel", u.id);
    return { user_id: u.id, status: "cancelled" };
  },
  // 권한 등록에 실패한 초대(권한 행 없음, 수락 전)에 권한을 등록한다. 기존 권한 행이 있으면 거부(덮어쓰지 않음).
  "admins.inviteRepair": async (p, a) => {
    const u = await pendingInvite(uuid(p.user_id, "user_id"));
    const { data: row, error } = await serviceClient().from("saeteo_admins").select("user_id").eq("user_id", u.id).maybeSingle();
    if (error) dbError(error);
    if (row) throw new HttpError(409, "already_admin", "이미 권한이 등록되어 있습니다.");
    const r = await rpc("saeteo_admin_save_admin", {
      p_actor: a.userId, p_user_id: u.id, p_display_name: nameOf(p.display_name),
      p_role: roleOf(p.role ?? "editor", p.confirm_owner), p_active: true,
    });
    await auditSafe(a.userId, "admins.inviteRepair", u.id);
    return r;
  },
  "admins.save": async (p, a) => {
    const role = roleOf(p.role, p.confirm_owner, true);
    let userId: string;
    let current: { role: string; active: boolean } | null = null;
    if (typeof p.user_id === "string" && p.user_id) {
      // 목록에서 기존 운영진 수정
      userId = uuid(p.user_id, "user_id");
      const { data, error } = await serviceClient().from("saeteo_admins").select("role,active").eq("user_id", userId).maybeSingle();
      if (error) dbError(error);
      if (!data) throw new HttpError(404, "not_found", "운영진을 찾을 수 없습니다.");
      current = data;
    } else {
      // 이미 가입된 Auth 계정에 새로 권한 지정. 기존 운영진이면 덮어쓰지 않는다.
      const u = await findAuthUser(emailOf(p.email));
      if (!u) throw new HttpError(404, "not_found", "해당 계정이 없습니다. 새 운영진은 '운영진 초대'를 사용해 주세요.");
      const { data, error } = await serviceClient().from("saeteo_admins").select("user_id").eq("user_id", u.id).maybeSingle();
      if (error) dbError(error);
      if (data) throw new HttpError(409, "already_admin", "이미 운영진으로 등록된 계정입니다. 목록에서 권한을 변경해 주세요.");
      userId = u.id;
    }
    const active = p.active === undefined ? true : bool(p.active, "active");
    if (role === "owner" && current?.role !== "owner" && p.confirm_owner !== true) {
      throw new HttpError(400, "owner_confirm_required", "owner 지정은 별도 확인이 필요합니다.");
    }
    if (current?.role === "owner" && current.active && (role !== "owner" || !active)) await requireOtherReadyOwner(userId);
    return rpc("saeteo_admin_save_admin", {
      p_actor: a.userId, p_user_id: userId, p_display_name: nameOf(p.display_name), p_role: role, p_active: active,
    });
  },
  "admins.disable": async (p, a) => {
    const userId = uuid(p.user_id, "user_id");
    const { data, error } = await serviceClient().from("saeteo_admins").select("display_name,role,active").eq("user_id", userId).maybeSingle();
    if (error) dbError(error);
    if (!data) throw new HttpError(404, "not_found", "운영진을 찾을 수 없습니다.");
    if (data.role === "owner" && data.active) await requireOtherReadyOwner(userId);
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
  const result = await handlers[action](payload, admin, { origin });
  return json(origin, 200, { ok: true, role: admin.role, result });
}));
