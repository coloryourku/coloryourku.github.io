// ColorYourKU 실제 HTTP API 통합 테스트 — 오직 local Supabase(127.0.0.1)에서만 실행.
// 실행: supabase start → supabase db reset --local → supabase functions serve --env-file supabase/functions/.env
//       deno test -A tests/api/api.test.ts            (Turnstile 항상 통과 테스트 secret)
//       CAPTCHA_PHASE=fail deno test -A tests/api/api.test.ts   (항상 실패 테스트 secret으로 서버 재시작 후)
// 키는 `supabase status -o env`에서 읽고 출력하지 않는다. 데이터는 전부 합성.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.121.0";
import * as OTPAuth from "npm:otpauth@9.6.0";
import { assert, assertEquals, assertMatch } from "jsr:@std/assert@1";
import { responseToRow, unifyDivision } from "../../supabase/functions/_shared/google-forms.ts";

const env: Record<string, string> = {};
{
  const out = new Deno.Command("supabase", { args: ["status", "-o", "env"], stdout: "piped", stderr: "null" }).outputSync();
  for (const line of new TextDecoder().decode(out.stdout).split("\n")) {
    const m = /^([A-Z_]+)="?(.*?)"?$/.exec(line.trim());
    if (m) env[m[1]] = m[2];
  }
}
const API = env.API_URL;
if (!API || new URL(API).hostname !== "127.0.0.1") throw new Error("refusing: not a local Supabase stack");
const PUB = env.PUBLISHABLE_KEY || env.ANON_KEY;
const SECRET = env.SECRET_KEY || env.SERVICE_ROLE_KEY;
const FN = `${API}/functions/v1`;
const ORIGIN = "http://127.0.0.1:8080";
const RUN = crypto.randomUUID().slice(0, 8);
const PASSWORD = `Local-Only-${RUN}-Aa1`;
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const svc = createClient(API, SECRET, opts);

async function call(fn: string, body: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(`${FN}/${fn}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: ORIGIN, apikey: PUB, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await r.text();
  let json: Record<string, unknown> = {};
  try { json = JSON.parse(text); } catch { /* gateway text */ }
  return { status: r.status, json, headers: r.headers };
}
const CAPTCHA = "XXXX.DUMMY.TOKEN.XXXX";

async function adminCall(token: string, action: string, payload: unknown = {}) {
  return call("saeteo-admin", { action, payload }, { Authorization: `Bearer ${token}` });
}

type U = { id: string; email: string; aal1: string; aal2?: string };
async function makeUser(label: string, mfa: boolean): Promise<U> {
  const email = `${label}-${RUN}@example.invalid`;
  const { data, error } = await svc.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  const c: SupabaseClient = createClient(API, PUB, opts);
  const { data: s, error: se } = await c.auth.signInWithPassword({ email, password: PASSWORD });
  if (se) throw se;
  const u: U = { id: data.user.id, email, aal1: s.session!.access_token };
  if (mfa) {
    const { data: f, error: fe } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: `t-${RUN}` });
    if (fe) throw fe;
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(f.totp.secret), digits: 6, period: 30 });
    const { data: v, error: ve } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code: totp.generate() });
    if (ve) throw ve;
    u.aal2 = v.access_token;
  }
  return u;
}

async function hs256(payload: Record<string, unknown>, secret: string) {
  const b64 = (s: string | Uint8Array) =>
    btoa(typeof s === "string" ? s : String.fromCharCode(...s)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const head = b64(JSON.stringify({ alg: "HS256", typ: "JWT" })), body = b64(JSON.stringify(payload));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${head}.${body}`)));
  return `${head}.${body}.${b64(sig)}`;
}

// Google Forms 응답 → 신청 명단 행(서버 코드, 순수 함수): 소속 학부 하나로 통합
Deno.test("Google Forms 소속 학부 통합: 학부·학과 답이 다르면 오류, 같거나 하나만 있으면 학부 이름으로", () => {
  const resp = (div: string, dept: string) => ({ responseId: "ACYDBNjUnit1", lastSubmittedTime: "2026-12-24T00:00:00Z",
    answers: { "q-name": "가상폼", "q-phone": "0001", "q-div": div, "q-dept": dept } as Record<string, string> });
  const m = { name: "q-name", phone: "q-phone", division: "q-div", department: "q-dept" };
  const ok = responseToRow(resp("보건정책관리학부", "보건정책 관리학부"), m, "last4");
  assertEquals([ok.row.division, ok.row.department, ok.issues], ["보건정책관리학부", "보건정책관리학부", []]);
  const only = responseToRow(resp("", "HES"), m, "last4");
  assertEquals([only.row.division, only.row.department, only.issues], ["보건환경융합과학부", "보건환경융합과학부", []]);
  const diff = responseToRow(resp("바이오의공학부", "보건환경융합과학부"), m, "last4");
  assertEquals(diff.issues.length, 1);
  assertMatch(diff.issues[0], /값이 다릅니다/);
  const legacy = responseToRow(resp("바이오의공학부", "가상학과"), m, "last4");
  assertMatch(legacy.issues[0], /값이 다릅니다/);
  assertMatch(responseToRow(resp("간호학부", ""), m, "last4").issues[0], /중 하나/);
  assertMatch(responseToRow(resp("", ""), m, "last4").issues[0], /소속 학부 없음/);
  assertEquals(unifyDivision("바이오시스템의과학부", "").name, "바이오시스템의과학부");
});

if (Deno.env.get("CAPTCHA_PHASE") === "fail") {
  Deno.test("CAPTCHA 실패 secret: 공개 조회/문의 거부(fail closed)", async () => {
    await svc.from("saeteo_settings").update({ registration_lookup_enabled: true, qna_submission_enabled: true }).eq("id", 1);
    const r = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "1234", captcha_token: CAPTCHA });
    assertEquals(r.status, 403);
    assertEquals(r.json.error, "captcha_failed");
    const q = await call("qna-submit", { category: "기타", question: "테스트", captcha_token: CAPTCHA });
    assertEquals(q.status, 403);
    const t = await call("qna-result", { ticket_code: "A".repeat(22), captcha_token: CAPTCHA });
    assertEquals(t.status, 403);
    // 조원 명단 인증번호 요청도 CAPTCHA 실패면 거부(발표·명단 공개가 켜져 있을 때)
    await svc.from("saeteo_settings").update({ group_batch_applied_at: new Date().toISOString(), group_lookup_enabled: true }).eq("id", 1);
    await svc.from("saeteo_settings").update({ group_roster_enabled: true }).eq("id", 1);
    const rs = await call("participant-roster", { action: "start", name: "가상학생", phone: "1234", email: "x@example.invalid", captcha_token: CAPTCHA });
    assertEquals(rs.status, 403);
    await svc.from("saeteo_settings").update({ group_lookup_enabled: false }).eq("id", 1);
    await svc.from("saeteo_settings").update({ registration_lookup_enabled: false, qna_submission_enabled: false }).eq("id", 1);
  });
} else {
  Deno.test("ColorYourKU API end-to-end (local, synthetic)", async (t) => {
    const { count } = await svc.from("saeteo_participants").select("id", { count: "exact", head: true });
    assertEquals(count, 0, "run only on an empty disposable local DB (supabase db reset --local)");

    const owner = await makeUser("owner", true);
    const editor = await makeUser("editor", true);
    const stranger = await makeUser("stranger", true);
    const disabled = await makeUser("disabled", true);
    const aal1Owner = await makeUser("aal1owner", false);
    const ins = await svc.from("saeteo_admins").insert([
      { user_id: owner.id, display_name: "가상 owner", role: "owner", active: true },
      { user_id: editor.id, display_name: "가상 editor", role: "editor", active: true },
      { user_id: disabled.id, display_name: "가상 비활성", role: "editor", active: false },
      { user_id: aal1Owner.id, display_name: "가상 MFA 미설정", role: "owner", active: true },
    ]);
    assertEquals(ins.error, null);

    await t.step("CORS/메서드/본문 제한", async () => {
      const pre = await fetch(`${FN}/participant-lookup`, { method: "OPTIONS", headers: { Origin: ORIGIN } });
      await pre.body?.cancel();
      assertEquals(pre.status, 204);
      const bad = await fetch(`${FN}/participant-lookup`, {
        method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}",
      });
      assertEquals(bad.status, 403);
      // 함수 자체는 CORS 헤더를 붙이지 않음(런타임 직접 호출로 확인). 로컬 Kong은 '*'를 덧붙이므로
      // 여기서는 악성 Origin이 반사되지 않고 처리가 거부되는지만 확인. 호스팅 게이트웨이는 staging에서 확인.
      assert(bad.headers.get("access-control-allow-origin") !== "https://evil.example");
      assertEquals((await bad.json()).error, "origin_not_allowed");
      const ct = await call("participant-lookup", "{}", { "Content-Type": "text/plain" });
      assertEquals(ct.status, 415);
      const big = await call("participant-lookup", JSON.stringify({ pad: "x".repeat(5000) }));
      assertEquals(big.status, 413);
      const nojson = await call("participant-lookup", "{oops");
      assertEquals(nojson.status, 400);
    });

    await t.step("RLS: anon/일반 로그인 직접 접근 거부", async () => {
      const anon = createClient(API, PUB, opts);
      const r1 = await anon.from("saeteo_participants").select("id");
      assert(r1.error, "anon roster read must fail");
      const r2 = await anon.rpc("saeteo_lookup_participant", { p_mode: "lookup", p_name: "x", p_phone: "1234" });
      assert(r2.error, "anon cannot bypass Edge gate");
      const user = createClient(API, PUB, { ...opts, global: { headers: { Authorization: `Bearer ${stranger.aal2}` } } });
      const r3 = await user.from("saeteo_qna_private").select("id");
      assert(r3.error, "authenticated cannot read private Q&A");
      const r4 = await user.from("saeteo_notices").insert({ title: "x", body: "x" });
      assert(r4.error, "authenticated cannot write notices");
      const r5 = await anon.from("saeteo_notices").select("title");
      assertEquals(r5.error, null);
    });

    await t.step("관리자 인증: 토큰 없음/위조/만료/AAL1/비관리자/비활성", async () => {
      const none = await call("saeteo-admin", { action: "dashboard.get" });
      assertEquals(none.status, 401);
      const forged = await hs256({ sub: owner.id, role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) + 3600 }, "wrong-secret-wrong-secret-wrong-secret!!");
      assertEquals((await adminCall(forged, "dashboard.get")).status, 401);
      if (env.JWT_SECRET) {
        const expired = await hs256({ sub: owner.id, role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) - 60, iss: `${API}/auth/v1` }, env.JWT_SECRET);
        assertEquals((await adminCall(expired, "dashboard.get")).status, 401);
        // 서명은 유효하지만 존재하지 않는 세션/사용자: Auth 서버 재확인에서 거부
        const ghost = await hs256({ sub: crypto.randomUUID(), role: "authenticated", aal: "aal2", exp: Math.floor(Date.now() / 1000) + 600, iss: `${API}/auth/v1` }, env.JWT_SECRET);
        assertEquals((await adminCall(ghost, "dashboard.get")).status, 401);
      }
      const aal1 = await adminCall(aal1Owner.aal1, "dashboard.get");
      assertEquals(aal1.status, 403);
      assertEquals(aal1.json.error, "mfa_required");
      assertEquals((await adminCall(owner.aal1, "dashboard.get")).json.error, "mfa_required");
      assertEquals((await adminCall(stranger.aal2!, "dashboard.get")).status, 403);
      assertEquals((await adminCall(disabled.aal2!, "dashboard.get")).status, 403);
      const ok = await adminCall(owner.aal2!, "dashboard.get");
      assertEquals(ok.status, 200);
      assertEquals(ok.headers.get("cache-control"), "no-store");
      const fake = await adminCall(editor.aal2!, "settings.update", { registration_lookup_enabled: true, qna_submission_enabled: true, actor: owner.id });
      assertEquals(fake.status, 403, "editor cannot use owner action even with forged actor in payload");
      for (const a of ["participants.export", "participants.assignmentTemplate", "groups.publishAll", "admins.list", "audit.list"]) {
        assertEquals((await adminCall(editor.aal2!, a, { expected_revision: 0 })).status, 403, a);
      }
      assertEquals((await adminCall(owner.aal2!, "no.such.action")).status, 400);
    });

    await t.step("공지/FAQ: 저장·충돌 409·발행·공개 반영", async () => {
      const id = crypto.randomUUID();
      const c = await adminCall(editor.aal2!, "notices.save", { id, expected_row_version: null, data: { title: `가상공지-${RUN}`, body: "본문", is_published: false } });
      assertEquals(c.status, 200);
      const again = await adminCall(editor.aal2!, "notices.save", { id, expected_row_version: null, data: { title: "x", body: "x" } });
      assertEquals(again.status, 409, "duplicate click");
      const anon = createClient(API, PUB, opts);
      assertEquals((await anon.from("saeteo_notices").select("id").eq("id", id)).data?.length, 0, "draft hidden");
      const pub = await adminCall(editor.aal2!, "notices.publish", { id, expected_row_version: 0 });
      assertEquals(pub.status, 200);
      assertEquals((await anon.from("saeteo_notices").select("id").eq("id", id)).data?.length, 1, "published visible");
      const stale = await adminCall(owner.aal2!, "notices.save", { id, expected_row_version: 0, data: { title: "덮어쓰기", body: "x" } });
      assertEquals(stale.status, 409);
      const unpub = await adminCall(editor.aal2!, "notices.unpublish", { id, expected_row_version: 1 });
      assertEquals(unpub.status, 200);
      assertEquals((await anon.from("saeteo_notices").select("id").eq("id", id)).data?.length, 0, "unpublish reflected");
      assertEquals((await adminCall(editor.aal2!, "notices.delete", { id, expected_row_version: 2 })).status, 200);
      const fid = crypto.randomUUID();
      const f = await adminCall(editor.aal2!, "publicQa.save", { id: fid, expected_row_version: null, data: { kind: "faq", category: "기타", question: `가상FAQ-${RUN}?`, answer: "답", sort_order: 99, is_published: true } });
      assertEquals(f.status, 200);
      assertEquals((await anon.from("saeteo_public_qa").select("id").eq("id", fid)).data?.length, 1);
      const badKind = await adminCall(editor.aal2!, "publicQa.save", { id: crypto.randomUUID(), expected_row_version: null, data: { kind: "x", question: "q", answer: "a" } });
      assertEquals(badKind.status, 400);
    });

    const rows = [
      // 참가 확정자는 학부 필요(division: 코드 또는 학부 이름). 접수 상태는 학부 없이도 가능.
      { application_ref: `T-${RUN}-1`, name: "가상학생", phone_last4: "0007", department: "가상학과", division: "BME", application_status: "confirmed" },
      { application_ref: `T-${RUN}-2`, name: "가상동명", phone_last4: "1111", department: "가상학과", division: "보건정책관리학부", application_status: "confirmed" },
      { application_ref: `T-${RUN}-3`, name: "가상동명", phone_last4: "1111", department: "다른가상학과", application_status: "pending" },
      { application_ref: `T-${RUN}-4`, name: "가상취소", phone_last4: "4444", department: "가상학과", division: "BME", application_status: "cancelled" },
    ];

    await t.step("명단 CSV 미리보기/일괄 등록/개별 수정", async () => {
      const bad = await adminCall(editor.aal2!, "participants.importPreview", { rows: [...rows, { ...rows[0], application_ref: `T-${RUN}-9`, phone_last4: "12" }] });
      assertEquals(bad.status, 200);
      const results = (bad.json.result as { rows: { result: string; warning?: string }[] }).rows;
      assertEquals(results.map((r) => r.result), ["new", "new", "new", "new", "error"]);
      assert(results[1].warning, "same name+suffix warning");
      assertEquals((await adminCall(editor.aal2!, "participants.importCommit", { rows: [...rows, { ...rows[0], application_ref: `T-${RUN}-9`, phone_last4: "12" }] })).status, 400);
      const ok = await adminCall(editor.aal2!, "participants.importCommit", { rows });
      assertEquals(ok.status, 200);
      assertEquals(ok.json.result, { created: 4, updated: 0, unchanged: 0 });
      assertEquals((await adminCall(editor.aal2!, "participants.importPreview", { rows: [rows[0]] })).json.result, {
        rows: [{ row: 1, application_ref: rows[0].application_ref, division_code: "BME", result: "unchanged", errors: [], changed_fields: [], current: { name: "가상학생", phone_last4: "0007", department: "가상학과", application_status: "confirmed", division_code: "BME", name_public: false, has_email: false }, expected_row_version: 0, warning: null,
          duplicate: false, duplicate_in_file: false, duplicate_in_db: false, needs_confirm: false }],
      });
      const list = await adminCall(editor.aal2!, "participants.list", { q: "가상동명", field: "name" });
      assertEquals((list.json.result as { total: number }).total, 2);
      const tooMany = await adminCall(editor.aal2!, "participants.importPreview", { rows: Array.from({ length: 1001 }, () => rows[0]) });
      assertEquals(tooMany.status, 400);
      // 학부 없는 참가 확정자·없는 학부는 오류
      const noDiv = await adminCall(editor.aal2!, "participants.importPreview", { rows: [
        { ...rows[0], application_ref: `T-${RUN}-8`, division: undefined },
        { ...rows[0], application_ref: `T-${RUN}-9`, division: "공과대학" }] });
      assertEquals((noDiv.json.result as { rows: { result: string }[] }).rows.map((r) => r.result), ["error", "error"]);
      const divs = await adminCall(editor.aal2!, "divisions.list");
      assertEquals((divs.json.result as { items: { code: string }[] }).items.map((d) => d.code), ["BME", "HPM", "BSM", "HES"]);
    });

    await t.step("공개 신청 조회: 토글·앞자리 0·동명이인·최소 응답·요청 제한", async () => {
      const off = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "0007", captcha_token: CAPTCHA });
      assertEquals(off.json, { ok: false, error: "현재 조회 준비 중입니다." });
      assertEquals((await adminCall(owner.aal2!, "settings.update", { registration_lookup_enabled: true, qna_submission_enabled: false })).status, 200);
      const noCaptcha = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "0007" });
      assertEquals(noCaptcha.status, 400);
      const ok = await call("participant-lookup", { mode: "lookup", name: " 가상학생 ", phone: "0007", captcha_token: CAPTCHA });
      assertEquals(ok.status, 200);
      assertEquals(ok.json, { ok: true, items: [["신청 상태", "참가 확정"]] });
      assertEquals(ok.headers.get("cache-control"), "no-store");
      const dup = await call("participant-lookup", { mode: "lookup", name: "가상동명", phone: "1111", captcha_token: CAPTCHA });
      const miss = await call("participant-lookup", { mode: "lookup", name: "없는가상인", phone: "2222", captcha_token: CAPTCHA });
      assertEquals(dup.status, miss.status);
      assertEquals(dup.json, miss.json, "duplicate and missing identical");
      // SQL injection 문자열: 값으로만 비교되어 '찾지 못함'과 똑같이 거부(오류·데이터 노출 없음)
      // (따옴표·세미콜론 등은 이름 형식 검사에서 먼저 막히거나, 통과해도 값으로만 비교된다)
      for (const [name, phone] of [["' OR '1'='1' --", "1111"], ["가상학생'); drop table saeteo_participants; --", "0007"]]) {
        const inj = await call("participant-lookup", { mode: "lookup", name, phone, captcha_token: CAPTCHA });
        assert(JSON.stringify(inj.json) === JSON.stringify(miss.json) || (inj.status === 400 && inj.json.error === "invalid_input"), name);
        assertEquals(inj.json.items, undefined);
      }
      assertEquals((await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "0007' OR '1'='1", captcha_token: CAPTCHA })).status, 400);
      assertEquals((await svc.from("saeteo_participants").select("id", { count: "exact", head: true })).error, null, "table intact");
      assertEquals(dup.json.ok, false);
      const cancelled = await call("participant-lookup", { mode: "lookup", name: "가상취소", phone: "4444", captcha_token: CAPTCHA });
      assertEquals(cancelled.json, { ok: true, items: [["신청 상태", "취소"]] });
      const malformed = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "7", captcha_token: CAPTCHA });
      assertEquals(malformed.status, 400);
      const badMode = await call("participant-lookup", { mode: "dump", name: "가상학생", phone: "0007", captcha_token: CAPTCHA });
      assertEquals(badMode.status, 400);
      // 같은 입력 조합 5회/10분: 위에서 가상학생/0007 1회 → 4회 더 허용, 그다음 429 (mode 통합)
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        statuses.push((await call("participant-lookup", { mode: i % 2 ? "group" : "lookup", name: "가상학생", phone: "0007", captcha_token: CAPTCHA })).status);
      }
      // group 토글 OFF면 CAPTCHA/제한 전에 '준비 중' 응답이므로 lookup 요청만 카운트됨 → lookup 3회 추가 = 총 4회
      assertEquals(statuses.filter((s) => s === 429).length, 0);
      const s5 = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "0007", captcha_token: CAPTCHA });
      assertEquals(s5.status, 200);
      const s6 = await call("participant-lookup", { mode: "lookup", name: "가상학생", phone: "0007", captcha_token: CAPTCHA });
      assertEquals(s6.status, 429, "input bucket exhausted");
      assertEquals(s6.json.error, "rate_limited");
    });

    let revision = 0;
    await t.step("조 편성: 미리보기 오류·확인 필수·stale 409·전체 반영·자동 비공개", async () => {
      const sum = await adminCall(editor.aal2!, "groups.summary");
      revision = ((sum.json.result as { settings: { group_revision: number } }).settings.group_revision);
      const badRows = [
        { application_ref: rows[0].application_ref, group_code: "G01", group_name: "1조" },
        { application_ref: rows[2].application_ref, group_code: "G02", group_name: "2조" },
      ];
      const prev = await adminCall(editor.aal2!, "groups.importPreview", { rows: badRows });
      const pr = prev.json.result as { errors: unknown[]; missing_confirmed_refs: string[]; group_revision: number };
      assertEquals(pr.errors.length, 1, "pending participant flagged");
      assertEquals(pr.missing_confirmed_refs, [rows[1].application_ref]);
      const good = [
        { application_ref: rows[0].application_ref, group_code: "G01", group_name: "1조" },
        { application_ref: rows[1].application_ref, group_code: "G02", group_name: "2조" },
      ];
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { rows: good, expected_revision: revision })).status, 400, "confirm required");
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { rows: badRows, expected_revision: revision, confirm_replace_all: true })).status, 400);
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { rows: good, expected_revision: revision + 7, confirm_replace_all: true })).status, 409);
      const ap = await adminCall(editor.aal2!, "groups.applyBatch", { rows: good, expected_revision: revision, confirm_replace_all: true });
      assertEquals(ap.status, 200);
      revision = (ap.json.result as { group_revision: number }).group_revision;
      const s = await adminCall(editor.aal2!, "groups.summary");
      const sr = s.json.result as { unassigned_confirmed: number; settings: { group_lookup_enabled: boolean } };
      assertEquals(sr.unassigned_confirmed, 0);
      assertEquals(sr.settings.group_lookup_enabled, false, "upload does not auto-publish");
      assertEquals((await adminCall(editor.aal2!, "groups.publishAll", { expected_revision: revision })).status, 403);
    });

    await t.step("조 발표 후 본인 조명만, 동명이인 거부, 명단 변경 시 자동 종료", async () => {
      const pre = await call("participant-lookup", { mode: "group", name: "가상동명", phone: "1111", captcha_token: CAPTCHA });
      assertEquals(pre.json, { ok: false, error: "현재 조회 준비 중입니다." });
      assertEquals((await adminCall(owner.aal2!, "groups.publishAll", { expected_revision: revision - 1 })).status, 409);
      assertEquals((await adminCall(owner.aal2!, "groups.publishAll", { expected_revision: revision })).status, 200);
      const dup = await call("participant-lookup", { mode: "group", name: "가상동명", phone: "1111", captcha_token: CAPTCHA });
      assertEquals(dup.json.ok, false, "duplicate name+suffix cannot reveal group");
      const tmpl = await adminCall(owner.aal2!, "participants.assignmentTemplate");
      assertEquals((tmpl.json.result as { rows: unknown[] }).rows.length, 2);
      // 개별 수정(학과만)은 스냅샷 유지
      const list = await adminCall(editor.aal2!, "participants.list", { q: rows[1].application_ref, field: "application_ref" });
      const p = (list.json.result as { items: { id: string; row_version: number }[] }).items[0];
      const fix = await adminCall(editor.aal2!, "participants.save", { id: p.id, expected_row_version: p.row_version, data: { ...rows[1], department: "교정가상학과" } });
      assertEquals(fix.status, 200);
      assertEquals((await adminCall(editor.aal2!, "participants.save", { id: p.id, expected_row_version: p.row_version, data: rows[1] })).status, 409, "stale edit");
      const settings1 = await adminCall(editor.aal2!, "settings.get");
      assertEquals((settings1.json.result as { group_lookup_enabled: boolean }).group_lookup_enabled, true);
      const cancel = await adminCall(editor.aal2!, "participants.cancel", { id: p.id, expected_row_version: p.row_version + 1 });
      assertEquals(cancel.status, 200);
      const settings2 = await adminCall(editor.aal2!, "settings.get");
      assertEquals((settings2.json.result as { group_lookup_enabled: boolean }).group_lookup_enabled, false, "roster change closes announcement");
    });

    await t.step("학부별 조 편성: 학부 범위·다른 학부 거부·같은 조 번호·다른 학부 보존·발표 조건", async () => {
      const more = [
        { application_ref: `T-${RUN}-5`, name: "가상정책하나", phone_last4: "0505", department: "가상", division: "HPM", application_status: "confirmed" },
        { application_ref: `T-${RUN}-6`, name: "가상정책둘", phone_last4: "0606", department: "가상", division: "HPM", application_status: "confirmed" },
        { application_ref: `T-${RUN}-7`, name: "가상의공둘", phone_last4: "0707", department: "바이오의공학부", application_status: "confirmed" },
      ];
      assertEquals((await adminCall(editor.aal2!, "participants.importCommit", { rows: more })).status, 200);
      type Div = { code: string; confirmed: number; assigned: number; unassigned: number; revision: number; applied_at: string | null; groups: { group_code: string; count: number }[] };
      const summary = async () => (await adminCall(editor.aal2!, "groups.summary")).json.result as { complete: boolean; settings: { group_revision: number; group_lookup_enabled: boolean }; divisions: Div[] };
      const d = (s: { divisions: Div[] }, c: string) => s.divisions.find((x) => x.code === c)!;
      let s = await summary();
      assertEquals(s.divisions.map((x) => x.code), ["BME", "HPM", "BSM", "HES"]);
      assertEquals([d(s, "BME").confirmed, d(s, "HPM").confirmed, d(s, "BSM").confirmed], [2, 2, 0]);
      assertEquals(s.complete, false);

      const hpm = [
        { application_ref: more[0].application_ref, group_code: "1", group_name: "1조" },
        { application_ref: more[1].application_ref, group_code: "2", group_name: "2조" },
      ];
      // 다른 학부 참가자 섞기 → 미리보기 오류, 반영 400
      const mixed = [...hpm, { application_ref: rows[0].application_ref, group_code: "1", group_name: "1조" }];
      const pv = (await adminCall(editor.aal2!, "groups.importPreview", { division: "HPM", rows: mixed })).json.result as { errors: { row: number; errors: string[] }[]; division_revision: number; confirmed_total: number };
      assertEquals(pv.confirmed_total, 2);
      assertEquals(pv.errors.map((e) => e.row), [3]);
      assert(pv.errors[0].errors.some((e) => e.startsWith("다른 학부 참가자")));
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { division: "HPM", rows: mixed, expected_revision: pv.division_revision, confirm_replace_all: true })).status, 400);
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { division: "HPM", rows: [hpm[0]], expected_revision: pv.division_revision, confirm_replace_all: true })).status, 400, "missing member");
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { division: "XX1", rows: hpm, expected_revision: 0, confirm_replace_all: true })).status, 400, "bad division code");
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { division: "HPM", rows: hpm, expected_revision: pv.division_revision + 1, confirm_replace_all: true })).status, 409, "stale");
      const ap1 = await adminCall(editor.aal2!, "groups.applyBatch", { division: "HPM", rows: hpm, expected_revision: pv.division_revision, confirm_replace_all: true });
      assertEquals(ap1.status, 200);
      assertEquals((ap1.json.result as { complete: boolean }).complete, false, "BME still pending");

      const bmePv = (await adminCall(editor.aal2!, "groups.importPreview", { division: "BME", rows: [] as unknown[] }));
      assertEquals(bmePv.status, 400, "empty rows rejected");
      const bme = [
        { application_ref: rows[0].application_ref, group_code: "1", group_name: "1조", division: "바이오의공학부" },
        { application_ref: more[2].application_ref, group_code: "1", group_name: "1조", division: "BME" },
      ];
      const bmeRev = d(await summary(), "BME").revision;
      const ap2 = await adminCall(editor.aal2!, "groups.applyBatch", { division: "BME", rows: bme, expected_revision: bmeRev, confirm_replace_all: true });
      assertEquals(ap2.status, 200);
      assertEquals((ap2.json.result as { complete: boolean }).complete, true);
      s = await summary();
      assertEquals(d(s, "BME").groups.map((g) => `${g.group_code}:${g.count}`), ["1:2"]);
      assertEquals(d(s, "HPM").groups.map((g) => `${g.group_code}:${g.count}`), ["1:1", "2:1"], "same group number 1 in two divisions");

      // HPM 다시 반영해도 BME 배정은 그대로
      const hpm2 = [{ ...hpm[0], group_code: "2", group_name: "2조" }, { ...hpm[1], group_code: "1", group_name: "1조" }];
      assertEquals((await adminCall(editor.aal2!, "groups.applyBatch", { division: "HPM", rows: hpm2, expected_revision: d(s, "HPM").revision, confirm_replace_all: true })).status, 200);
      const listB = await adminCall(editor.aal2!, "participants.list", { division: "BME", status: "confirmed" });
      const itemsB = (listB.json.result as { items: { division_code: string; saeteo_groups: { group_code: string } | null }[] }).items;
      assertEquals(itemsB.map((x) => `${x.division_code}:${x.saeteo_groups?.group_code}`), ["BME:1", "BME:1"], "BME untouched");

      // 양식: owner 전용, 학부 필터
      assertEquals((await adminCall(editor.aal2!, "participants.assignmentTemplate", { division: "HPM" })).status, 403);
      const tm = (await adminCall(owner.aal2!, "participants.assignmentTemplate", { division: "HPM" })).json.result as { rows: { division_code: string }[] };
      assertEquals(tm.rows.map((r) => r.division_code), ["HPM", "HPM"]);

      // 최종 발표 → 공개 조회는 조명만(학부 없음)
      s = await summary();
      assertEquals(s.complete, true);
      assertEquals((await adminCall(owner.aal2!, "groups.publishAll", { expected_revision: s.settings.group_revision })).status, 200);
      const look = await call("participant-lookup", { mode: "group", name: "가상정책하나", phone: "0505", captcha_token: CAPTCHA });
      // 이름 없이 학부·조·조 번호·조원 수만
      assertEquals(look.json, { ok: true, items: [["학부", "보건정책관리학부"], ["조", "2조"], ["조 번호", "2"], ["조원 수", "1명"]] });
      // 한 학부 명단 변경 → 그 학부만 무효, 발표 닫힘
      const pl = (await adminCall(editor.aal2!, "participants.list", { q: more[2].application_ref, field: "application_ref" })).json.result as { items: { id: string; row_version: number }[] };
      assertEquals((await adminCall(editor.aal2!, "participants.cancel", { id: pl.items[0].id, expected_row_version: pl.items[0].row_version })).status, 200);
      s = await summary();
      assertEquals([d(s, "BME").applied_at === null, d(s, "HPM").applied_at !== null, s.settings.group_lookup_enabled], [true, true, false]);
      assertEquals(d(s, "HPM").assigned, 2, "HPM assignments kept");
    });

    await t.step("명단 보호·집계·Google Forms 연결/동기화(가짜 Google 서버)", async () => {
      // 확정자 상태를 파일로 바꾸려면 행별 확인 필요(없으면 전체 거부)
      const cur = (await svc.from("saeteo_participants").select("row_version,application_status").eq("application_ref", rows[0].application_ref).single()).data!;
      const pv = await adminCall(editor.aal2!, "participants.importPreview", { rows: [{ ...rows[0], application_status: "pending" }] });
      assertEquals((pv.json.result as { rows: { needs_confirm: boolean }[] }).rows[0].needs_confirm, cur.application_status === "confirmed");
      if (cur.application_status === "confirmed") {
        const noConfirm = await adminCall(editor.aal2!, "participants.importCommit", { rows: [{ ...rows[0], application_status: "pending", expected_row_version: cur.row_version }] });
        assertEquals(noConfirm.status, 400);
        assertEquals((await svc.from("saeteo_participants").select("application_status").eq("application_ref", rows[0].application_ref).single()).data!.application_status, "confirmed");
      }
      const stats = await adminCall(editor.aal2!, "participants.stats");
      assertEquals(stats.status, 200);
      assertEquals((stats.json.result as { divisions: unknown[] }).divisions.length, 4);
      assert(!JSON.stringify(stats.json).includes("가상"), "집계에 이름 없음");

      // 가짜 Google: 토큰 + 폼 + 응답. 실제 Google로는 요청하지 않는다.
      const FORM = `1FAIpQLSdLocalTestForm${RUN}`;
      let responses = [
        { responseId: `ACYDBNj${RUN}a`, lastSubmittedTime: "2026-12-24T01:00:00Z", answers: {
          "q-name": { questionId: "q-name", textAnswers: { answers: [{ value: "가상폼일" }] } },
          "q-phone": { questionId: "q-phone", textAnswers: { answers: [{ value: "010-1234-0042" }] } },
          "q-div": { questionId: "q-div", textAnswers: { answers: [{ value: "보건환경융합과학부" }] } } } },
        { responseId: `ACYDBNj${RUN}b`, lastSubmittedTime: "2026-12-24T01:05:00Z", answers: {
          "q-name": { questionId: "q-name", textAnswers: { answers: [{ value: "가상폼이" }] } },
          "q-phone": { questionId: "q-phone", textAnswers: { answers: [{ value: "12" }] } },
          "q-div": { questionId: "q-div", textAnswers: { answers: [{ value: "바이오의공학부" }] } } } },
      ];
      const seen: string[] = [];
      const ac = new AbortController();
      const server = Deno.serve({ hostname: "0.0.0.0", port: 54399, signal: ac.signal, onListen() {} }, async (req) => {
        const u = new URL(req.url);
        seen.push(u.pathname);
        if (u.pathname === "/token") {
          const body = new URLSearchParams(await req.text());
          const parts = (body.get("assertion") ?? "").split(".");
          const claim = JSON.parse(atob(parts[1].replace(/-/g, "+").replace(/_/g, "/")));
          if (parts.length !== 3 || !claim.scope.includes("forms.responses.readonly") || claim.scope.includes("auth/forms ") ||
              claim.scope.includes("drive")) return new Response("bad", { status: 400 });
          return Response.json({ access_token: "local-fake-token", expires_in: 3600 });
        }
        if (req.headers.get("authorization") !== "Bearer local-fake-token") return new Response("unauth", { status: 401 });
        if (u.pathname === `/v1/forms/${FORM}`) {
          return Response.json({ info: { title: "가상 신청 폼" }, items: [
            { title: "이름", questionItem: { question: { questionId: "q-name", textQuestion: {} } } },
            { title: "전화번호", questionItem: { question: { questionId: "q-phone", textQuestion: {} } } },
            { title: "학부", questionItem: { question: { questionId: "q-div", choiceQuestion: {} } } },
            { title: "안내", textItem: {} }] });
        }
        if (u.pathname === `/v1/forms/${FORM}/responses`) return Response.json({ responses });
        return new Response("nf", { status: 404 });
      });
      try {
        const st = await adminCall(editor.aal2!, "forms.status");
        assertEquals(st.status, 200);
        const sres = st.json.result as { configured: boolean; service_account_email: string; config: { row_version: number } };
        assertEquals(sres.configured, true);
        assertEquals(sres.service_account_email, "local-test@example.invalid");
        assert(!JSON.stringify(st.json).includes("PRIVATE"), "키 내용 비노출");
        // owner만 질문 조회·연결
        assertEquals((await adminCall(editor.aal2!, "forms.questions", { form_id: FORM })).status, 403);
        assertEquals((await adminCall(editor.aal2!, "forms.saveConfig", { form_id: FORM, mapping: {}, expected_row_version: 1 })).status, 403);
        assertEquals((await adminCall(owner.aal2!, "forms.questions", { form_id: "https://docs.google.com/forms/d/e/1FAIpQLSxx/viewform" })).status, 400);
        const qs = await adminCall(owner.aal2!, "forms.questions", { form_id: `https://docs.google.com/forms/d/${FORM}/edit` });
        assertEquals(qs.status, 200);
        assertEquals((qs.json.result as { questions: { questionId: string }[] }).questions.map((q) => q.questionId), ["q-name", "q-phone", "q-div"]);
        assertEquals((await adminCall(editor.aal2!, "forms.syncPreview")).status, 400); // 아직 연결 전
        const saved = await adminCall(owner.aal2!, "forms.saveConfig", { form_id: FORM, form_title: "가상 신청 폼",
          mapping: { name: "q-name", phone: "q-phone", division: "q-div" }, phone_mode: "full", expected_row_version: sres.config.row_version });
        assertEquals(saved.status, 200);
        assertEquals((await adminCall(owner.aal2!, "forms.saveConfig", { form_id: FORM, mapping: { name: "q-name", phone: "q-phone", division: "q-div" },
          expected_row_version: sres.config.row_version })).status, 409);

        type Item = { application_ref: string; application_status: string; issues: string[]; preview: { result: string; expected_row_version: number | null; needs_confirm: boolean } };
        let pv2 = await adminCall(editor.aal2!, "forms.syncPreview");
        assertEquals(pv2.status, 200);
        let r2 = pv2.json.result as { snapshot: string; items: Item[] };
        assertEquals(r2.items.map((x) => [x.application_status, x.issues.length ? "error" : x.preview.result]), [["pending", "new"], ["pending", "error"]]);
        // 오류 응답은 반영 불가, 정상 응답만 반영
        assertEquals((await adminCall(editor.aal2!, "forms.syncCommit", { snapshot: r2.snapshot, rows: [{ application_ref: r2.items[1].application_ref }] })).status, 400);
        assertEquals((await adminCall(editor.aal2!, "forms.syncCommit", { snapshot: "stale", rows: [{ application_ref: r2.items[0].application_ref }] })).status, 409);
        const c1 = await adminCall(editor.aal2!, "forms.syncCommit", { snapshot: r2.snapshot, rows: [{ application_ref: r2.items[0].application_ref, expected_row_version: null }] });
        assertEquals(c1.status, 200);
        assertEquals(c1.json.result, { created: 1, updated: 0, unchanged: 0 });
        const ref = r2.items[0].application_ref;
        assertEquals(ref, `GF-ACYDBNj${RUN}a`);
        const row = (await svc.from("saeteo_participants").select("phone_last4,division_code,application_status,department,row_version,id").eq("application_ref", ref).single()).data!;
        assertEquals([row.phone_last4, row.division_code, row.application_status, row.department], ["0042", "HES", "pending", "보건환경융합과학부"]);
        // 같은 응답을 다시 가져와도 중복 등록 없음(responseId 기준)
        pv2 = await adminCall(editor.aal2!, "forms.syncPreview");
        r2 = pv2.json.result as { snapshot: string; items: Item[] };
        assertEquals(r2.items[0].preview.result, "unchanged");
        // 운영진이 참가 확정 → 응답자가 폼을 수정(이름 변경) → 상태는 확정 유지, 변경 미리보기
        const conf = await adminCall(editor.aal2!, "participants.save", { id: row.id, expected_row_version: row.row_version, data: {
          application_ref: ref, name: "가상폼일", phone_last4: "0042", department: "보건환경융합과학부", division: "HES", application_status: "confirmed" } });
        assertEquals(conf.status, 200);
        responses = [{ ...responses[0], lastSubmittedTime: "2026-12-24T02:00:00Z", answers: { ...responses[0].answers,
          "q-name": { questionId: "q-name", textAnswers: { answers: [{ value: "가상폼일수정" }] } } } }, responses[1]];
        pv2 = await adminCall(editor.aal2!, "forms.syncPreview");
        r2 = pv2.json.result as { snapshot: string; items: Item[] };
        assertEquals(r2.items[0].application_status, "confirmed");
        assertEquals(r2.items[0].preview.result, "changed");
        assertEquals((r2.items[0].preview as unknown as { changed_fields: string[] }).changed_fields, ["name"]);
        assertEquals(r2.items[0].preview.needs_confirm, false);
        const c2 = await adminCall(editor.aal2!, "forms.syncCommit", { snapshot: r2.snapshot, rows: [{ application_ref: ref, expected_row_version: r2.items[0].preview.expected_row_version }] });
        assertEquals(c2.json.result, { created: 0, updated: 1, unchanged: 0 });
        const after = (await svc.from("saeteo_participants").select("name,application_status").eq("application_ref", ref).single()).data!;
        assertEquals([after.name, after.application_status], ["가상폼일수정", "confirmed"]);
        // 학부를 바꾼 응답 수정은 확정자라 행별 확인이 필요
        responses = [{ ...responses[0], answers: { ...responses[0].answers, "q-div": { questionId: "q-div", textAnswers: { answers: [{ value: "바이오의공학부" }] } } } }];
        pv2 = await adminCall(editor.aal2!, "forms.syncPreview");
        r2 = pv2.json.result as { snapshot: string; items: Item[] };
        assertEquals(r2.items[0].preview.needs_confirm, true);
        assertEquals((await adminCall(editor.aal2!, "forms.syncCommit", { snapshot: r2.snapshot, rows: [{ application_ref: ref, expected_row_version: r2.items[0].preview.expected_row_version }] })).status, 400);
        assertEquals((await svc.from("saeteo_participants").select("division_code").eq("application_ref", ref).single()).data!.division_code, "HES");
        const audit = await svc.from("saeteo_admin_audit").select("action").in("action", ["forms.configSave", "forms.sync"]);
        assert((audit.data ?? []).length >= 3);
        assert(seen.some((p) => p.endsWith("/responses")), "가짜 Google 응답 API 사용"); // 토큰은 함수 인스턴스에 캐시될 수 있음
        // 정리: 이 단계에서 만든 가상 행 삭제
        await svc.from("saeteo_participants").delete().eq("application_ref", ref);
      } finally {
        ac.abort();
        await server.finished;
      }
    });

    await t.step("익명 문의: 접수 토글·접수번호 1회·답변 확인·마감 후 확인", async () => {
      const closed = await call("qna-submit", { category: "기타", question: "가상 질문", captcha_token: CAPTCHA });
      assertEquals(closed.json.ok, false);
      await adminCall(owner.aal2!, "settings.update", { registration_lookup_enabled: true, qna_submission_enabled: true });
      assertEquals((await call("qna-submit", { category: "해킹", question: "x", captcha_token: CAPTCHA })).status, 400);
      const sub = await call("qna-submit", { category: "기타", question: `가상 질문 ${RUN}`, captcha_token: CAPTCHA });
      assertEquals(sub.status, 200);
      const ticket = sub.json.ticket_code as string;
      assert(/^[A-Za-z0-9_-]{22}$/.test(ticket));
      const { data: stored } = await svc.from("saeteo_qna_private").select("ticket_hash");
      assert(!(stored ?? []).some((r) => r.ticket_hash.includes(ticket)), "only hash stored");
      const r1 = await call("qna-result", { ticket_code: ticket, captcha_token: CAPTCHA });
      assertEquals(r1.json.status, "pending");
      const wrong = await call("qna-result", { ticket_code: "B".repeat(22), captcha_token: CAPTCHA });
      assertEquals(wrong.json, { ok: false, error: "확인할 수 없습니다. 접수번호를 확인해 주세요." });
      const list = await adminCall(editor.aal2!, "questions.list", { status: "pending" });
      const q = (list.json.result as { items: { id: string; row_version: number; ticket_hash?: string }[] }).items[0];
      assertEquals(q.ticket_hash, undefined, "admin list excludes ticket hash");
      assertEquals((await adminCall(editor.aal2!, "questions.answer", { id: q.id, expected_row_version: q.row_version, answer: "가상 답변" })).status, 200);
      await adminCall(owner.aal2!, "settings.update", { registration_lookup_enabled: false, qna_submission_enabled: false });
      const r2 = await call("qna-result", { ticket_code: ticket, captcha_token: CAPTCHA });
      assertEquals([r2.json.status, r2.json.answer], ["answered", "가상 답변"]);
      const noCheck = await adminCall(editor.aal2!, "questions.publishPublic", { id: q.id, expected_row_version: q.row_version + 1, public_id: crypto.randomUUID(), question: "공개용 질문", answer: "공개용 답변" });
      assertEquals(noCheck.status, 400, "personal info confirmation required");
      const pub = await adminCall(editor.aal2!, "questions.publishPublic", { id: q.id, expected_row_version: q.row_version + 1, public_id: crypto.randomUUID(), question: "공개용 질문", answer: "공개용 답변", confirmed_no_personal_info: true, publish: false });
      assertEquals(pub.status, 200);
    });

    await t.step("운영진 계정/감사로그", async () => {
      const last = await adminCall(owner.aal2!, "admins.disable", { user_id: aal1Owner.id });
      assertEquals(last.status, 200);
      const self = await adminCall(owner.aal2!, "admins.disable", { user_id: owner.id });
      assertEquals(self.status, 409, "last active owner protected");
      const add = await adminCall(owner.aal2!, "admins.save", { email: stranger.email, display_name: "가상 신규", role: "editor" });
      assertEquals(add.status, 200);
      assertEquals((await adminCall(stranger.aal2!, "dashboard.get")).status, 200, "newly added editor works");
      const list = await adminCall(owner.aal2!, "admins.list");
      assertEquals((list.json.result as { items: unknown[] }).items.length, 5);
      const audit = await adminCall(owner.aal2!, "audit.list");
      // 감사 항목은 코드·ID·건수·시각만 가진다. 무작위 UUID/시각 속에 '0007' 같은 숫자열이 우연히 나올 수 있으므로
      // (CI에서 1회 발생) 그런 값을 지운 뒤 개인정보 문자열을 찾고, 필드 구성도 함께 확인한다.
      const items = (audit.json.result as { items: Record<string, unknown>[] }).items;
      const allowed = new Set(["id", "actor_id", "action", "entity_type", "entity_id", "affected_count", "created_at", "saeteo_admins"]);
      for (const it of items) for (const k of Object.keys(it)) assert(allowed.has(k), `unexpected audit field ${k}`);
      const txt = JSON.stringify(audit.json)
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
        .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:?\d{2})?|Z)?/g, "<ts>");
      for (const secretish of ["가상학생", "가상동명", "0007", "가상 질문", "가상 답변"]) assert(!txt.includes(secretish), `audit excludes PII/text (${secretish})`);
      assert((audit.json.result as { total: number }).total > 10);
    });

    await t.step("조원 명단: 기본 조회는 이름 없음·이메일 6자리 인증·같은 조만·상호 공개·본인 표시·스위치·세션", async () => {
      const MAIL = API.replace(":54321", ":54324");
      const codeFor = async (to: string) => {
        let id = "";
        for (let i = 0; i < 30 && !id; i++) {
          const r = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent("to:" + to)}`)).json();
          id = r.messages?.[0]?.ID ?? "";
          if (!id) await new Promise((res) => setTimeout(res, 300));
        }
        if (!id) return "";
        const msg = await (await fetch(`${MAIL}/api/v1/message/${id}`)).json();
        return /\b(\d{6})\b/.exec(String(msg.Text ?? msg.HTML))?.[1] ?? "";
      };
      const mails = async (to: string) =>
        ((await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent("to:" + to)}`)).json()).messages ?? []).length;
      // 합성 참가자: 같은 조 3명(동의 2, 비동의 1) + 다른 조 1명. 이메일은 서버에서 해시로만 저장
      const em = (n: string) => `roster-${n}-${RUN}@example.invalid`;
      const R = (n: string, last4: string, consent: boolean, email: string) => ({ application_ref: `RS-${RUN}-${n}`, name: `가상조원${n}`,
        phone_last4: last4, department: "가상학과", division: "BSM", application_status: "confirmed", name_public: consent, email });
      const imp = await adminCall(editor.aal2!, "participants.importCommit", { rows: [
        R("1", "0301", true, em("1")), R("2", "0302", true, em("2")), R("3", "0303", false, em("3")), R("4", "0304", true, em("4"))] });
      assertEquals(imp.status, 200);
      const stored = (await svc.from("saeteo_participants").select("application_ref,email_hash,name_public").like("application_ref", `RS-${RUN}-%`).order("application_ref")).data!;
      assert(stored.every((x) => x.email_hash === null || /^[0-9a-f]{64}$/.test(x.email_hash)), "해시만 저장");
      assertEquals(stored.map((x) => x.email_hash !== null), [true, true, false, true]); // 비동의자는 이메일 저장 안 함
      assert(!JSON.stringify(stored).includes("example.invalid"));
      const list = await adminCall(editor.aal2!, "participants.list", { q: `RS-${RUN}-1`, field: "application_ref" });
      const it = (list.json.result as { items: Record<string, unknown>[] }).items[0];
      assertEquals([it.has_email, it.name_public, "email_hash" in it], [true, true, false]);
      // 조 배정 + 발표(테스트용으로 DB 직접 설정)
      const g = (await svc.from("saeteo_groups").insert([{ division_code: "BSM", group_code: `R${RUN}a`, group_name: "가상A조" },
        { division_code: "BSM", group_code: `R${RUN}b`, group_name: "가상B조" }]).select("id,group_code")).data!;
      const gid = (c: string) => g.find((x) => x.group_code === `R${RUN}${c}`)!.id;
      await svc.from("saeteo_participants").update({ group_id: gid("a") }).in("application_ref", [`RS-${RUN}-1`, `RS-${RUN}-2`, `RS-${RUN}-3`]);
      await svc.from("saeteo_participants").update({ group_id: gid("b") }).eq("application_ref", `RS-${RUN}-4`);
      await svc.from("saeteo_settings").update({ group_batch_applied_at: new Date().toISOString(), group_lookup_enabled: true }).eq("id", 1);

      // 기본 이름+뒷자리 조회: 학부·조·조 번호·조원 수만
      const lk = await call("participant-lookup", { mode: "group", name: "가상조원1", phone: "0301", captcha_token: CAPTCHA });
      assertEquals(lk.json, { ok: true, items: [["학부", "바이오시스템의과학부"], ["조", "가상A조"], ["조 번호", `R${RUN}a`], ["조원 수", "3명"]] });

      // 명단 공개 OFF: 인증번호 요청 자체가 닫힘
      const start = (n: string, last4: string, email: string) =>
        call("participant-roster", { action: "start", name: `가상조원${n}`, phone: last4, email, captcha_token: CAPTCHA });
      assertEquals((await start("1", "0301", em("1"))).json.ok, false);
      assertEquals((await adminCall(editor.aal2!, "groups.rosterSet", { enabled: true })).status, 403);
      assertEquals((await adminCall(owner.aal2!, "groups.rosterSet", { enabled: true })).status, 200);
      assertEquals((await adminCall(owner.aal2!, "groups.summary")).json.result && ((await adminCall(owner.aal2!, "groups.summary")).json.result as { settings: { group_roster_enabled: boolean } }).settings.group_roster_enabled, true);

      // 다른 사람 이메일·비동의자: 같은 응답, 메일 발송 없음
      const wrong = await start("1", "0301", em("2"));
      const right = await start("2", "0302", em("2"));
      assertEquals(wrong.json, right.json);
      assertEquals((await start("3", "0303", em("3"))).json, right.json);
      assertEquals(await mails(em("3")), 0);
      assertEquals((await call("participant-roster", { action: "start", name: "가상조원2", phone: "0302", email: "not-an-email", captcha_token: CAPTCHA })).status, 400);
      assertEquals((await call("participant-roster", { action: "start", name: "가상조원2", phone: "0302", email: em("2") })).status, 400); // CAPTCHA 없음
      const code2 = await codeFor(em("2"));
      assertMatch(code2, /^\d{6}$/);
      assertEquals(await mails(em("2")), 1); // 다른 사람 이름으로 요청한 건 발송 안 됨

      // 인증: 틀린 번호 거부 → 맞는 번호로 세션 + 명단
      const bad = await call("participant-roster", { action: "verify", email: em("2"), code: code2 === "000000" ? "111111" : "000000" });
      assertEquals(bad.json.ok, false);
      const ok = await call("participant-roster", { action: "verify", email: em("2"), code: code2 });
      assertEquals(ok.json.ok, true);
      const session = ok.json.session as string;
      assertEquals(ok.json.members, [{ name: "가상조원2", me: true }, { name: "가상조원1", me: false }, { name: null, me: false }]);
      assertEquals([ok.json.division, ok.json.group_name, ok.json.member_count, ok.json.me_public], ["바이오시스템의과학부", "가상A조", 3, true]);
      const txt = JSON.stringify(ok.json);
      for (const s of ["0301", "0302", "RS-", "example.invalid", "가상학과", "가상조원4", "가상B조"]) assert(!txt.includes(s), `명단 응답에 ${s} 없음`);
      // 같은 번호 재사용 불가
      assertEquals((await call("participant-roster", { action: "verify", email: em("2"), code: code2 })).json.ok, false);
      // 참가자 세션으로 관리자 API·DB 직접 접근 불가(명단 함수만 서버를 거쳐 호출)
      assert([401, 403].includes((await adminCall(session, "dashboard.get")).status), "participant session is not admin");
      assert([401, 403].includes((await adminCall(session, "participants.list", {})).status));
      const asP = createClient(API, PUB, { ...opts, global: { headers: { Authorization: `Bearer ${session}` } } });
      assert((await asP.from("saeteo_participants").select("name")).error, "participant JWT cannot read roster table");
      assert((await asP.rpc("saeteo_group_roster", { p_email_hash: "0".repeat(64) })).error, "participant JWT cannot call roster RPC");
      assert((await asP.from("saeteo_settings").update({ group_roster_enabled: true }).eq("id", 1).select()).data?.length !== 1, "no settings write");
      // SQL injection 문자열도 같은 일반 응답
      const injMail = await start("2", "0302", "a'--@example.invalid");
      assert(JSON.stringify(injMail.json) === JSON.stringify(right.json) || (injMail.status === 400 && injMail.json.error === "invalid_input"));

      // 세션: 다시 보기 / 위조·운영진 토큰 거부
      assertEquals((await call("participant-roster", { action: "roster", session })).json.member_count, 3);
      assertEquals((await call("participant-roster", { action: "roster", session: "x".repeat(40) })).status, 401);
      assertEquals((await call("participant-roster", { action: "roster", session: owner.aal2! })).status, 401);
      // 상호 공개: 내가 비공개로 바꾸면 다른 조원 이름도 안 보임
      const off = await call("participant-roster", { action: "consent", session, name_public: false });
      assertEquals(off.json.members, [{ name: "가상조원2", me: true }, { name: null, me: false }, { name: null, me: false }]);
      assertEquals((await call("participant-roster", { action: "consent", session, name_public: true })).json.me_public, true);

      // 발표 취소 → 명단 공개 자동 OFF → 세션이 있어도 불가
      await svc.from("saeteo_settings").update({ group_lookup_enabled: false }).eq("id", 1);
      const closed = await call("participant-roster", { action: "roster", session });
      assertEquals(closed.json.ok, false);
      assertEquals((await svc.from("saeteo_settings").select("group_roster_enabled").eq("id", 1).single()).data!.group_roster_enabled, false);
      // 로그아웃 후 세션 사용 불가
      await call("participant-roster", { action: "logout", session });
      await svc.from("saeteo_settings").update({ group_lookup_enabled: true }).eq("id", 1);
      await svc.from("saeteo_settings").update({ group_roster_enabled: true }).eq("id", 1);
      assertEquals((await call("participant-roster", { action: "roster", session })).status, 401);
      // 정리
      await svc.from("saeteo_settings").update({ group_lookup_enabled: false }).eq("id", 1);
      await svc.from("saeteo_participants").delete().like("application_ref", `RS-${RUN}-%`);
      await svc.from("saeteo_groups").delete().in("id", g.map((x) => x.id));
    });

    await t.step("운영진 초대: owner+AAL2 전용·기본 editor·owner 확인·중복/덮어쓰기 금지·재발송·취소·복구·요청 제한·기록", async () => {
      const MAIL = API.replace(":54321", ":54324");
      const inbox = async (to: string) => {
        const r = await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent("to:" + to)}`);
        return ((await r.json()).messages ?? []) as { ID: string }[];
      };
      const inviteLink = async (to: string) => {
        const [m] = await inbox(to);
        const msg = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
        const href = /href="([^"]+\/auth\/v1\/verify[^"]+)"/.exec(String(msg.HTML))?.[1]?.replaceAll("&amp;", "&") ?? "";
        return new URL(href);
      };
      const invitee = `invitee-${RUN}@example.invalid`;
      const base = { email: invitee, display_name: "가상 초대" };
      // 권한: editor·AAL1·토큰 없음 거부
      assertEquals((await adminCall(editor.aal2!, "admins.invite", base)).status, 403, "editor cannot invite");
      assertEquals((await adminCall(aal1Owner.aal1, "admins.invite", base)).status, 403, "AAL1 cannot invite");
      assertEquals((await call("saeteo-admin", { action: "admins.invite", payload: base })).status, 401);
      assertEquals((await adminCall(editor.aal2!, "admins.inviteCancel", { user_id: owner.id })).status, 403);
      // 입력 검증, owner 지정은 명시 확인 필요
      assertEquals((await adminCall(owner.aal2!, "admins.invite", { ...base, email: "not-an-email" })).status, 400);
      const noConfirm = await adminCall(owner.aal2!, "admins.invite", { ...base, role: "owner" });
      assertEquals(noConfirm.status, 400);
      assertEquals(noConfirm.json.error, "owner_confirm_required");
      // 정상 초대(역할 미지정 → editor), 메일 발송, 링크는 admin.html로 돌아옴
      const ok = await adminCall(owner.aal2!, "admins.invite", base);
      assertEquals(ok.status, 200, JSON.stringify(ok.json));
      const inviteeId = (ok.json.result as { user_id: string }).user_id;
      const row = await svc.from("saeteo_admins").select("role,active").eq("user_id", inviteeId).single();
      assertEquals(row.data, { role: "editor", active: true });
      assertEquals((await inbox(invitee)).length, 1, "invite mail delivered");
      const link = await inviteLink(invitee);
      assertEquals(link.searchParams.get("type"), "invite");
      assertEquals(link.searchParams.get("redirect_to"), `${ORIGIN}/admin.html`);
      // 중복 초대·기존 권한 덮어쓰기 금지
      const dup = await adminCall(owner.aal2!, "admins.invite", base);
      assertEquals([dup.status, dup.json.error], [409, "already_admin"]);
      const overwrite = await adminCall(owner.aal2!, "admins.save", { email: editor.email, display_name: "덮어쓰기", role: "owner", confirm_owner: true });
      assertEquals([overwrite.status, overwrite.json.error], [409, "already_admin"]);
      assertEquals((await svc.from("saeteo_admins").select("role,display_name").eq("user_id", editor.id).single()).data, { role: "editor", display_name: "가상 editor" });
      const other = await makeUser("nonadmin", false);
      const exists = await adminCall(owner.aal2!, "admins.invite", { email: other.email, display_name: "가상" });
      assertEquals([exists.status, exists.json.error], [409, "account_exists"]);
      assertEquals((await svc.from("saeteo_admins").select("user_id").eq("user_id", other.id)).data?.length, 0);
      // 진행 상태
      const list = await adminCall(owner.aal2!, "admins.list");
      const item = (list.json.result as { items: Record<string, unknown>[] }).items.find((i) => i.user_id === inviteeId)!;
      assertEquals([item.status, item.can_resend, item.can_cancel], ["invited", true, true]);
      const ready = (list.json.result as { items: Record<string, unknown>[] }).items.find((i) => i.user_id === owner.id)!;
      assertEquals([ready.status, ready.can_cancel], ["ready", false]);
      // 재발송 → 메일 2통. 같은 이메일 시간당 3회 제한(초대·중복 초대 시도·재발송 모두 포함):
      // 초대(1) + 위 중복 초대(2) + 재발송(3) → 다음 재발송 429.
      // Supabase Auth의 같은 계정 메일 최소 간격(max_frequency: 로컬 1s, 호스팅 기본 60s) 때문에 간격을 둔다.
      await new Promise((r) => setTimeout(r, 1100));
      assertEquals((await adminCall(owner.aal2!, "admins.inviteResend", { user_id: inviteeId })).status, 200);
      assertEquals((await inbox(invitee)).length, 2, "resend delivered");
      const limited = await adminCall(owner.aal2!, "admins.inviteResend", { user_id: inviteeId });
      assertEquals([limited.status, limited.json.error], [429, "rate_limited"]);
      // 수락한 계정은 취소·재발송 불가(비활성화만)
      const acc = await adminCall(owner.aal2!, "admins.inviteCancel", { user_id: editor.id });
      assertEquals([acc.status, acc.json.error], [409, "invite_accepted"]);
      // 초대 취소 → Auth 계정과 권한 행 함께 삭제, 링크 무효
      assertEquals((await adminCall(owner.aal2!, "admins.inviteCancel", { user_id: inviteeId })).status, 200);
      assertEquals((await svc.auth.admin.getUserById(inviteeId)).data.user, null);
      assertEquals((await svc.from("saeteo_admins").select("user_id").eq("user_id", inviteeId)).data?.length, 0);
      const dead = await fetch(link, { redirect: "manual" });
      await dead.body?.cancel();
      assert(!(dead.headers.get("location") ?? "").includes("access_token="), "cancelled invite link no longer signs in");
      // 복구: 초대 메일은 나갔지만 권한 등록이 안 된 계정 → 목록 표시 → 권한 등록 재시도
      const orphanEmail = `orphan-${RUN}@example.invalid`;
      const { data: orphan, error: oe } = await svc.auth.admin.inviteUserByEmail(orphanEmail, { redirectTo: `${ORIGIN}/admin.html` });
      assertEquals(oe, null);
      const l2 = await adminCall(owner.aal2!, "admins.list");
      assert((l2.json.result as { orphans: { user_id: string }[] }).orphans.some((o) => o.user_id === orphan.user!.id), "orphan listed");
      const reinvite = await adminCall(owner.aal2!, "admins.invite", { email: orphanEmail, display_name: "가상 복구" });
      assertEquals([reinvite.status, reinvite.json.error], [409, "invite_unregistered"]);
      assertEquals((await adminCall(owner.aal2!, "admins.inviteRepair", { user_id: orphan.user!.id, display_name: "가상 복구", role: "owner" })).status, 400, "owner repair needs confirm");
      assertEquals((await adminCall(owner.aal2!, "admins.inviteRepair", { user_id: orphan.user!.id, display_name: "가상 복구" })).status, 200);
      assertEquals((await adminCall(owner.aal2!, "admins.inviteRepair", { user_id: orphan.user!.id, display_name: "가상 복구" })).status, 409);
      // 승격은 명시 확인 필요, OTP 미완료 owner만 남게 하는 강등·비활성화 금지
      const promote = await adminCall(owner.aal2!, "admins.save", { user_id: orphan.user!.id, display_name: "가상 복구", role: "owner", active: true });
      assertEquals(promote.json.error, "owner_confirm_required");
      assertEquals((await adminCall(owner.aal2!, "admins.save", { user_id: orphan.user!.id, display_name: "가상 복구", role: "owner", active: true, confirm_owner: true })).status, 200);
      const selfDemote = await adminCall(owner.aal2!, "admins.save", { user_id: owner.id, display_name: "가상 owner", role: "editor", active: true });
      assertEquals(selfDemote.status, 409, "invited owner (no OTP) cannot be the only remaining owner");
      // 기록: 코드·대상 ID만
      const { data: aud } = await svc.from("saeteo_admin_audit").select("action").like("action", "admins.%");
      const acts = new Set((aud ?? []).map((x) => x.action));
      for (const a of ["admins.invite", "admins.inviteResend", "admins.inviteCancel", "admins.inviteRepair", "admins.save"]) assert(acts.has(a), `audit ${a}`);
      // 공개 회원가입은 계속 차단
      const su = await fetch(`${API}/auth/v1/signup`, { method: "POST", headers: { apikey: PUB, "Content-Type": "application/json" }, body: JSON.stringify({ email: `signup-${RUN}@example.invalid`, password: PASSWORD }) });
      await su.body?.cancel();
      assert(su.status >= 400, "public signup disabled");
    });

    // 정리: 합성 사용자 삭제(데이터는 다음 db reset으로 제거)
    for (const u of [owner, editor, stranger, disabled, aal1Owner]) {
      await svc.from("saeteo_admins").delete().eq("user_id", u.id);
    }
  });
}
