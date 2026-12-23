// 공개 POST: 익명 비공개 문의 접수. 개인정보를 요구하지 않음.
// 접수번호(랜덤 16바이트 base64url)는 응답으로 1회만 전달, DB에는 HMAC-SHA256("qna:"+ticket) hex만 저장.
// 이 접수번호는 참가자 조회와 무관하다.
import { HttpError, json, serveJson } from "../_shared/http.ts";
import { serviceClient } from "../_shared/env.ts";
import { hmacHex, ipBuckets, takeRateLimits, verifyCaptcha } from "../_shared/guard.ts";

export const CATEGORIES = ["일정", "준비물", "신청", "조 편성", "기타"];

function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

Deno.serve(serveJson({ maxBytes: 16384 }, async (body, req, origin) => {
  const category = body.category;
  if (typeof category !== "string" || !CATEGORIES.includes(category)) {
    throw new HttpError(400, "invalid_input", "분류를 선택해 주세요.");
  }
  if (typeof body.question !== "string") throw new HttpError(400, "invalid_input", "질문 내용을 입력해 주세요.");
  const question = body.question.trim();
  const len = [...question].length;
  if (len < 1 || len > 3000) throw new HttpError(400, "invalid_input", "질문은 1~3000자로 입력해 주세요.");

  const db = serviceClient();
  const { data: s, error: se } = await db.from("saeteo_settings").select("qna_submission_enabled").eq("id", 1).single();
  if (se || !s) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  if (!s.qna_submission_enabled) return json(origin, 200, { ok: false, error: "현재 질문 접수 기간이 아닙니다." });

  await verifyCaptcha(body.captcha_token, "qna_submit", req);
  await takeRateLimits([
    { scope: "qna-submit:global", key: "all", limit: 30, windowSeconds: 60 },
    ...ipBuckets(req, "qna-submit", 3, 600),
  ]);

  const ticket = base64url(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hmacHex("QNA_HMAC_KEY", `qna:${ticket}`);
  const { data, error } = await db.rpc("saeteo_submit_question", {
    p_ticket_hash: hash,
    p_category: category,
    p_question: question,
  });
  if (error) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  if (data !== true) return json(origin, 200, { ok: false, error: "현재 질문 접수 기간이 아닙니다." });
  return json(origin, 200, { ok: true, ticket_code: ticket });
}));
