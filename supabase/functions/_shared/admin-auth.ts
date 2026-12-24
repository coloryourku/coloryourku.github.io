// 관리자 인증: Authorization: Bearer <사용자 JWT> (publishable key는 apikey 헤더).
// 1) 서명·만료 검증(getClaims: JWKS 또는 Auth 서버) 2) Auth 서버에서 사용자/세션 재확인(getUser)
// 3) aal2 필수 4) 활성 owner/editor 허용 목록(DB). actor는 검증된 토큰의 sub로만 결정한다.
import { createClient } from "npm:@supabase/supabase-js@2.121.0";
import { HttpError, UUID_RE } from "./http.ts";
import { publishableKey, serviceClient, supabaseUrl } from "./env.ts";

export type Admin = { userId: string; role: "owner" | "editor" };

const DENY = () => new HttpError(401, "unauthorized", "다시 로그인해 주세요.");

export async function requireAdmin(req: Request): Promise<Admin> {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^Bearer ([A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+)$/.exec(auth);
  if (!m) throw DENY();
  const token = m[1];

  const verifier = createClient(supabaseUrl(), publishableKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data: cd, error: ce } = await verifier.auth.getClaims(token);
  const claims = cd?.claims as Record<string, unknown> | undefined;
  if (ce || !claims) throw DENY();
  const sub = claims.sub;
  const exp = Number(claims.exp ?? 0);
  if (typeof sub !== "string" || !UUID_RE.test(sub) || claims.role !== "authenticated" || claims.is_anonymous === true) {
    throw DENY();
  }
  if (!(exp > Date.now() / 1000)) throw DENY();

  // 세션 폐기/사용자 삭제·차단을 Auth 서버에서 재확인.
  const { data: ud, error: ue } = await serviceClient().auth.getUser(token);
  const user = ud?.user;
  if (ue || !user || user.id !== sub) throw DENY();
  const banned = (user as { banned_until?: string | null }).banned_until;
  if (banned && Date.parse(banned) > Date.now()) throw DENY();

  if (claims.aal !== "aal2") throw new HttpError(403, "mfa_required", "OTP 2단계 인증을 완료해 주세요.");

  const { data: role, error: re } = await serviceClient().rpc("saeteo_require_admin", { p_actor: sub, p_owner_only: false });
  if (re || (role !== "owner" && role !== "editor")) {
    throw new HttpError(403, "forbidden", "운영진 권한이 없습니다.");
  }
  return { userId: sub, role };
}
