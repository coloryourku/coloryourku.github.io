// 공개 POST: 익명 문의 접수번호로 본인 질문/답변/상태만 확인. 접수 마감 후에도 확인 가능.
import { HttpError, json, serveJson } from "../_shared/http.ts";
import { serviceClient } from "../_shared/env.ts";
import { hmacHex, ipBuckets, takeRateLimits, verifyCaptcha } from "../_shared/guard.ts";

const INVALID = "확인할 수 없습니다. 접수번호를 확인해 주세요.";

Deno.serve(serveJson({ maxBytes: 4096 }, async (body, req, origin) => {
  const ticket = body.ticket_code;
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(ticket.trim())) {
    throw new HttpError(400, "invalid_input", INVALID);
  }
  const code = ticket.trim();
  await verifyCaptcha(body.captcha_token, "qna_result", req);
  await takeRateLimits([
    { scope: "qna-result:global", key: "all", limit: 120, windowSeconds: 60 },
    { scope: "qna-result:ticket", key: code, limit: 10, windowSeconds: 600 },
    ...ipBuckets(req, "qna-result", 10, 600),
  ]);
  const hash = await hmacHex("QNA_HMAC_KEY", `qna:${code}`);
  const { data, error } = await serviceClient().rpc("saeteo_question_result", { p_ticket_hash: hash });
  if (error || !data) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  const d = data as Record<string, unknown>;
  if (!d.ok) return json(origin, 200, { ok: false, error: INVALID });
  return json(origin, 200, {
    ok: true,
    status: d.status,
    category: d.category,
    question: d.question,
    answer: d.answer ?? null,
    answered_at: d.answered_at ?? null,
  });
}));
