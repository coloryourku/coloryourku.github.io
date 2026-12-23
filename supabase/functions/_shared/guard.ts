// 공개 API 방어: Cloudflare Turnstile 서버 검증 + DB 기반 고정 창 요청 제한(saeteo_take_rate_limit).
// 어느 하나라도 실패/장애면 처리하지 않는다(fail closed). 원본 IP·입력값은 저장하지 않고 HMAC만 사용.
import { HttpError } from "./http.ts";
import { secret, serviceClient } from "./env.ts";

const SITEVERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const enc = new TextEncoder();

export async function hmacHex(keyName: "RATE_LIMIT_HMAC_KEY" | "QNA_HMAC_KEY" | "EMAIL_HMAC_KEY", message: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret(keyName)), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(message)));
  return [...sig].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 신뢰할 수 있는 프록시 헤더가 명시된 경우에만 IP 사용. 미설정이면 위조 가능한 헤더를 믿지 않는다. */
export function trustedClientIp(req: Request): string | null {
  const header = (Deno.env.get("CLIENT_IP_HEADER") ?? "").trim().toLowerCase();
  if (!header) return null;
  const v = req.headers.get(header);
  if (!v) return null;
  const first = v.split(",")[0].trim();
  return /^[0-9a-f:.]{3,45}$/i.test(first) ? first : null;
}

export async function verifyCaptcha(token: unknown, expectedAction: string, req: Request): Promise<void> {
  if (typeof token !== "string" || token.length < 10 || token.length > 2048) {
    throw new HttpError(400, "captcha_required", "자동 입력 방지 확인을 완료해 주세요.");
  }
  const form = new FormData();
  form.append("secret", secret("TURNSTILE_SECRET_KEY"));
  form.append("response", token);
  const ip = trustedClientIp(req);
  if (ip) form.append("remoteip", ip);
  let data: { success?: boolean; hostname?: string; action?: string; "error-codes"?: string[] };
  try {
    const r = await fetch(SITEVERIFY, { method: "POST", body: form, signal: AbortSignal.timeout(5000) });
    // Cloudflare는 secret 오류를 HTTP 400 + error-codes로 돌려준다: 본문을 읽어 구분한다.
    data = await r.json();
    if (!r.ok && !Array.isArray(data?.["error-codes"])) throw new Error("siteverify status");
  } catch {
    throw new HttpError(503, "captcha_unavailable", "잠시 후 다시 시도해 주세요.");
  }
  if (data.success !== true) {
    // 서버 secret 설정 오류는 사용자 토큰 실패와 구분한다(여전히 거부 = fail closed).
    // 로그에는 Cloudflare 오류 코드 이름만 남긴다(secret·토큰·IP 없음).
    const codes = Array.isArray(data["error-codes"]) ? data["error-codes"].map(String) : [];
    if (codes.some((c) => c === "invalid-input-secret" || c === "missing-input-secret")) {
      console.error("turnstile secret rejected", codes.filter((c) => /^[a-z-]{1,40}$/.test(c)).join(","));
      throw new HttpError(503, "captcha_misconfigured", "잠시 후 다시 시도해 주세요.");
    }
    throw new HttpError(403, "captcha_failed", "자동 입력 방지 확인에 실패했습니다. 다시 시도해 주세요.");
  }
  const hosts = (Deno.env.get("TURNSTILE_ALLOWED_HOSTNAMES") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (hosts.length && !hosts.includes(data.hostname ?? "")) {
    throw new HttpError(403, "captcha_failed", "자동 입력 방지 확인에 실패했습니다. 다시 시도해 주세요.");
  }
  if (data.action && data.action !== expectedAction) {
    throw new HttpError(403, "captcha_failed", "자동 입력 방지 확인에 실패했습니다. 다시 시도해 주세요.");
  }
}

export type Bucket = { scope: string; key: string; limit: number; windowSeconds: number };

/** 모든 bucket을 소모(실패 요청도 카운트). 하나라도 초과면 429. DB 장애면 503. */
export async function takeRateLimits(buckets: Bucket[]): Promise<void> {
  const db = serviceClient();
  let limited = false;
  for (const b of buckets) {
    const hash = await hmacHex("RATE_LIMIT_HMAC_KEY", `${b.scope}\u0000${b.key}`);
    const { data, error } = await db.rpc("saeteo_take_rate_limit", {
      p_scope: b.scope,
      p_bucket_hash: hash,
      p_limit: b.limit,
      p_window_seconds: b.windowSeconds,
    });
    if (error || typeof data !== "boolean") {
      throw new HttpError(503, "rate_limit_unavailable", "잠시 후 다시 시도해 주세요.");
    }
    if (!data) limited = true;
  }
  if (limited) throw new HttpError(429, "rate_limited", "요청이 많습니다. 잠시 후 다시 시도해 주세요.");
  // 만료 bucket 정리: 약 1% 요청에서 비동기 수행(결과 무시).
  if (crypto.getRandomValues(new Uint8Array(1))[0] < 3) {
    db.rpc("saeteo_purge_rate_limits").then(() => {}, () => {});
  }
}

export function ipBuckets(req: Request, scope: string, limit: number, windowSeconds: number): Bucket[] {
  const ip = trustedClientIp(req);
  return ip ? [{ scope: `${scope}:ip`, key: ip, limit, windowSeconds }] : [];
}
