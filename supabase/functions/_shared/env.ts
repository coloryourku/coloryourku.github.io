// 서버 환경변수. 값은 절대 로그/응답에 출력하지 않는다.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.121.0";
import { HttpError } from "./http.ts";

function firstJsonKey(name: string): string | undefined {
  const raw = Deno.env.get(name);
  if (!raw) return undefined;
  try {
    const o = JSON.parse(raw) as Record<string, string>;
    return o.default ?? Object.values(o)[0];
  } catch {
    return undefined;
  }
}

export function supabaseUrl(): string {
  const u = Deno.env.get("SUPABASE_URL");
  if (!u) throw new HttpError(503, "not_configured", "서비스 준비 중입니다.");
  return u;
}

/** 서버 전용 secret(service role). 새 키 체계(SUPABASE_SECRET_KEYS) 우선, 레거시 fallback. */
export function serviceKey(): string {
  const k = firstJsonKey("SUPABASE_SECRET_KEYS") ?? Deno.env.get("SUPABASE_SECRET_KEY") ??
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!k) throw new HttpError(503, "not_configured", "서비스 준비 중입니다.");
  return k;
}

export function publishableKey(): string {
  const k = firstJsonKey("SUPABASE_PUBLISHABLE_KEYS") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
    Deno.env.get("SUPABASE_ANON_KEY");
  if (!k) throw new HttpError(503, "not_configured", "서비스 준비 중입니다.");
  return k;
}

let admin: SupabaseClient | null = null;
export function serviceClient(): SupabaseClient {
  admin ??= createClient(supabaseUrl(), serviceKey(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return admin;
}

/** 독립 랜덤 32바이트 이상 비밀값. 미설정/짧으면 fail closed. */
export function secret(name: "RATE_LIMIT_HMAC_KEY" | "QNA_HMAC_KEY" | "EMAIL_HMAC_KEY" | "TURNSTILE_SECRET_KEY"): string {
  const v = Deno.env.get(name) ?? "";
  const min = name === "TURNSTILE_SECRET_KEY" ? 20 : 32;
  if (v.length < min) throw new HttpError(503, "not_configured", "서비스 준비 중입니다.");
  return v;
}
