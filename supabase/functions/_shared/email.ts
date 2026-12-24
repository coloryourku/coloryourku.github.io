// 참가자 이메일: 원문은 저장·로그·응답하지 않고, 서버 비밀키(EMAIL_HMAC_KEY) HMAC만 DB에 저장한다.
// 같은 키로만 다시 계산할 수 있으므로 키를 바꾸면 기존 이메일 인증이 모두 무효가 된다(운영 중 교체 금지).
import { hmacHex } from "./guard.ts";

const EMAIL_RE = /^[^@\s"'<>()\[\],;:\\]{1,64}@[A-Za-z0-9.-]{1,185}\.[A-Za-z]{2,24}$/;

export function normEmail(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const e = v.trim().toLowerCase();
  return e.length <= 254 && EMAIL_RE.test(e) ? e : null;
}

export async function emailHash(email: string): Promise<string> {
  return await hmacHex("EMAIL_HMAC_KEY", `participant-email\u0000${email}`);
}

/** 개인정보 활용 동의 응답: 명시적 거부(비동의·동의하지 않음·아니오)만 비공개, 그 외(동의·빈 칸)는 공개. */
export function consentAnswer(v: unknown): boolean {
  const s = String(v ?? "").replace(/\s+/g, "");
  return !/(비동의|미동의|동의하지않|동의안|거부|아니오|아니요|^no$|^n$|false)/i.test(s);
}

/**
 * 명단 행의 동의·이메일 처리(Excel·CSV·Forms·개별 저장 공통).
 * - name_public 키가 없으면 동의 정보를 건드리지 않고 이메일도 쓰지 않는다.
 * - name_public=true면 이메일이 있을 때 해시로 바꿔 보낸다(형식 오류면 "invalid" → DB가 행 오류로 표시).
 * - name_public=false면 이메일은 보내지 않는다(DB가 기존 해시를 지운다).
 */
export async function consentFields(r: Record<string, unknown>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  if (!("name_public" in r)) return out;
  out.name_public = r.name_public;
  if (r.name_public === true && typeof r.email === "string" && r.email.trim()) {
    const e = normEmail(r.email);
    out.email_hash = e ? await emailHash(e) : "invalid";
  }
  return out;
}
