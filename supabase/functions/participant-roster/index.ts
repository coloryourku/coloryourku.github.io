// 공개 POST: 같은 조 구성원 보기(이메일 6자리 인증번호, Supabase Auth). 사용자 승인 기준(2026-12-24):
// - start: 이름+뒷자리+이메일 → (Turnstile·요청 제한) → 참가 확정·조 배정·이메일 해시 일치일 때만 인증번호 메일 발송.
//   일치 여부와 관계없이 같은 응답(누가 신청했는지 알 수 없게).
// - verify: 이메일+6자리 → Supabase Auth 세션(1시간) → 같은 조 명단. 세션 토큰은 브라우저 메모리에만 둔다.
// - roster / consent / logout: 세션으로 명단 다시 보기, 본인 이름 공개 동의 변경, 세션 종료.
// 이메일·이름·뒷자리·인증번호는 로그/URL/저장소에 남기지 않는다. DB에는 이메일 HMAC만 있다.
// 참가자 세션은 app_metadata.saeteo_participant=true인 계정만 인정(운영진 계정과 섞이지 않음).
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { HttpError, json, serveJson } from "../_shared/http.ts";
import { publishableKey, serviceClient, supabaseUrl } from "../_shared/env.ts";
import { ipBuckets, takeRateLimits, verifyCaptcha } from "../_shared/guard.ts";
import { emailHash, normEmail } from "../_shared/email.ts";

const NOT_OPEN = "현재 조원 명단을 볼 수 없습니다.";
const SENT = "입력한 정보가 신청 명단과 일치하면 인증번호 6자리를 이메일로 보냈습니다. 10분 안에 입력해 주세요. 메일이 오지 않으면 스팸함을 확인하거나 1분 뒤 다시 요청해 주세요.";
const BAD_CODE = "인증번호가 맞지 않거나 만료되었습니다. 다시 요청해 주세요.";
const SESSION = "인증이 만료되었습니다. 다시 인증해 주세요.";

function anon() {
  return createClient(supabaseUrl(), publishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}
async function open(): Promise<boolean> {
  const { data, error } = await serviceClient().from("saeteo_settings")
    .select("group_lookup_enabled,group_roster_enabled").eq("id", 1).single();
  if (error || !data) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  return data.group_lookup_enabled && data.group_roster_enabled;
}
async function rpc(fn: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const { data, error } = await serviceClient().rpc(fn, args);
  if (error || data === null || data === undefined) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  return data as Record<string, unknown>;
}
/** 세션 토큰 → 참가자 이메일 해시. 참가자 계정이 아니거나 만료면 401. */
async function viewer(v: unknown): Promise<{ hash: string; userId: string }> {
  if (typeof v !== "string" || v.length < 20 || v.length > 4096) throw new HttpError(401, "session", SESSION);
  const { data, error } = await serviceClient().auth.getUser(v);
  const u = data?.user;
  const email = normEmail(u?.email);
  if (error || !u || !email || u.app_metadata?.saeteo_participant !== true) throw new HttpError(401, "session", SESSION);
  return { hash: await emailHash(email), userId: u.id };
}
const minimal = (r: Record<string, unknown>) => r.ok === true
  ? { ok: true, division: r.division, group_name: r.group_name, group_code: r.group_code, member_count: r.member_count, me_public: r.me_public, members: r.members }
  : { ok: false, error: typeof r.error === "string" ? r.error : NOT_OPEN };

Deno.serve(serveJson({ maxBytes: 8192 }, async (body, req, origin) => {
  const action = body.action;
  if (action === "start") {
    const name = typeof body.name === "string" ? body.name.trim().normalize("NFC") : "";
    const phone = typeof body.phone === "string" ? body.phone : "";
    const email = normEmail(body.email);
    if ([...name].length < 1 || [...name].length > 40 || !/^[0-9]{4}$/.test(phone) || !email) {
      throw new HttpError(400, "invalid_input", "이름, 전화번호 뒷자리 4개, 이메일을 확인해 주세요.");
    }
    if (!(await open())) return json(origin, 200, { ok: false, error: NOT_OPEN });
    await verifyCaptcha(body.captcha_token, "roster", req);
    await takeRateLimits([
      { scope: "roster:global", key: "all", limit: 200, windowSeconds: 60 },
      { scope: "roster:input", key: `${name}\u0000${phone}`, limit: 5, windowSeconds: 600 },
      { scope: "roster:email", key: email, limit: 3, windowSeconds: 3600 },
      ...ipBuckets(req, "roster", 5, 60),
    ]);
    const hash = await emailHash(email);
    const ok = await rpc("saeteo_roster_candidate", { p_name: name, p_phone: phone, p_email_hash: hash }) as unknown as boolean;
    if (ok === true) {
      // 인증용 계정(비밀번호 없음, 참가자 표시). 이미 있으면 그대로 사용. 공개 가입은 계속 꺼 둔다.
      const { error: ce } = await serviceClient().auth.admin.createUser({
        email, email_confirm: true, app_metadata: { saeteo_participant: true },
      });
      if (ce && !/already|exists|registered/i.test(ce.message ?? "") && ce.code !== "email_exists") {
        throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
      }
      const { error: oe } = await anon().auth.signInWithOtp({ email, options: { shouldCreateUser: false } });
      if (oe) console.error("roster otp send failed", oe.status ?? "unknown"); // 같은 응답 유지(대상 여부 노출 방지)
    }
    return json(origin, 200, { ok: true, message: SENT });
  }

  if (action === "verify") {
    const email = normEmail(body.email);
    const code = typeof body.code === "string" ? body.code.trim() : "";
    if (!email || !/^[0-9]{6}$/.test(code)) throw new HttpError(400, "invalid_input", BAD_CODE);
    await takeRateLimits([
      { scope: "roster-verify:email", key: email, limit: 5, windowSeconds: 600 },
      ...ipBuckets(req, "roster-verify", 10, 60),
    ]);
    if (!(await open())) return json(origin, 200, { ok: false, error: NOT_OPEN });
    const { data, error } = await anon().auth.verifyOtp({ email, token: code, type: "email" });
    const s = data?.session;
    if (error || !s || data.user?.app_metadata?.saeteo_participant !== true) {
      if (s) await serviceClient().auth.admin.signOut(s.access_token).catch(() => {});
      return json(origin, 200, { ok: false, error: BAD_CODE });
    }
    const r = minimal(await rpc("saeteo_group_roster", { p_email_hash: await emailHash(email) }));
    if (!r.ok) {
      await serviceClient().auth.admin.signOut(s.access_token).catch(() => {});
      return json(origin, 200, r);
    }
    return json(origin, 200, { ...r, session: s.access_token, expires_in: s.expires_in });
  }

  if (action === "roster" || action === "consent") {
    const v = await viewer(body.session);
    await takeRateLimits([{ scope: "roster:session", key: v.userId, limit: 60, windowSeconds: 600 }]);
    if (action === "roster") return json(origin, 200, minimal(await rpc("saeteo_group_roster", { p_email_hash: v.hash })));
    if (typeof body.name_public !== "boolean") throw new HttpError(400, "invalid_input", "값이 올바르지 않습니다.");
    return json(origin, 200, minimal(await rpc("saeteo_set_name_public", { p_email_hash: v.hash, p_value: body.name_public })));
  }

  if (action === "logout") {
    if (typeof body.session === "string" && body.session.length <= 4096) {
      await serviceClient().auth.admin.signOut(body.session).catch(() => {});
    }
    return json(origin, 200, { ok: true });
  }
  throw new HttpError(400, "invalid_input", "알 수 없는 요청입니다.");
}));
