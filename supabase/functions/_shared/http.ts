// 공통 HTTP: CORS 허용 출처 고정, OPTIONS, JSON 본문 크기 제한, no-store 응답.
// CORS는 접근 권한/봇 방지를 대체하지 않는다. 허용되지 않은 Origin은 처리하지 않는다(fail closed).

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

function allowedOrigins(): Set<string> {
  const raw = Deno.env.get("ALLOWED_ORIGINS") ?? "";
  return new Set(raw.split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean));
}

const BASE_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function corsHeaders(origin: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

export function json(origin: string | null, status: number, body: unknown): Response {
  const headers = { ...BASE_HEADERS, ...(origin ? corsHeaders(origin) : { Vary: "Origin" }) };
  return new Response(JSON.stringify(body), { status, headers });
}

/** 본문을 읽지 않고 거절할 때 남은 요청 본문을 정리한다(최대 cap 바이트·timeoutMs까지 읽고 취소).
 *  호스팅 Edge Runtime에서 읽지 않은 본문을 남긴 채 응답하면 간헐적으로 응답이 전달되지 않고
 *  wall-clock 한도까지 묶여 게이트웨이 503이 되는 현상을 재현했다(2026-12-23). */
export async function discardBody(req: Request, cap = 65536, timeoutMs = 2000): Promise<void> {
  const stream = req.body;
  if (!stream || req.bodyUsed) return;
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    reader = stream.getReader();
  } catch {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  let read = 0;
  try {
    while (read < cap) {
      const left = deadline - Date.now();
      if (left <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((r) => (timer = setTimeout(() => r(null), left))),
      ]);
      clearTimeout(timer);
      if (chunk === null || chunk.done) {
        if (chunk?.done) return;
        break;
      }
      read += chunk.value?.byteLength ?? 0;
    }
    await reader.cancel();
  } catch {
    // 정리 실패는 응답에 영향을 주지 않는다.
  }
}

/** Origin 검사 + OPTIONS 처리 + POST JSON 본문 파싱을 묶은 핸들러 래퍼. */
export function serveJson(
  opts: { maxBytes: number },
  handler: (body: Record<string, unknown>, req: Request, origin: string) => Promise<Response>,
) {
  const inner = innerServe(opts, handler);
  return async (req: Request): Promise<Response> => {
    const res = await inner(req);
    await discardBody(req);
    return res;
  };
}

function innerServe(
  opts: { maxBytes: number },
  handler: (body: Record<string, unknown>, req: Request, origin: string) => Promise<Response>,
) {
  return async (req: Request): Promise<Response> => {
    const origin = (req.headers.get("origin") ?? "").replace(/\/$/, "");
    const allowed = allowedOrigins();
    if (!origin || !allowed.has(origin)) {
      return json(null, 403, { ok: false, error: "origin_not_allowed", message: "허용되지 않은 접근입니다." });
    }
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: { ...corsHeaders(origin), "Cache-Control": "no-store" } });
    }
    if (req.method !== "POST") {
      return json(origin, 405, { ok: false, error: "method_not_allowed", message: "POST만 허용됩니다." });
    }
    const ctype = (req.headers.get("content-type") ?? "").toLowerCase();
    if (!ctype.startsWith("application/json")) {
      return json(origin, 415, { ok: false, error: "unsupported_media_type", message: "JSON으로 요청해 주세요." });
    }
    const declared = Number(req.headers.get("content-length") ?? "0");
    if (declared > opts.maxBytes) {
      return json(origin, 413, { ok: false, error: "payload_too_large", message: "요청이 너무 큽니다." });
    }
    let body: Record<string, unknown>;
    try {
      const buf = new Uint8Array(await req.arrayBuffer());
      if (buf.byteLength > opts.maxBytes) {
        return json(origin, 413, { ok: false, error: "payload_too_large", message: "요청이 너무 큽니다." });
      }
      const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not object");
      body = parsed as Record<string, unknown>;
    } catch {
      return json(origin, 400, { ok: false, error: "bad_json", message: "요청 형식이 올바르지 않습니다." });
    }
    try {
      return await handler(body, req, origin);
    } catch (e) {
      if (e instanceof HttpError) {
        return json(origin, e.status, { ok: false, error: e.code, message: e.message });
      }
      // 내부 오류 세부 내용(SQL, 입력값)은 응답·로그에 남기지 않는다.
      console.error("unhandled", e instanceof Error ? e.name : "unknown");
      return json(origin, 500, { ok: false, error: "server_error", message: "잠시 후 다시 시도해 주세요." });
    }
  };
}

export function str(v: unknown, field: string, min: number, max: number): string {
  if (typeof v !== "string") throw new HttpError(400, "invalid_input", `${field} 형식이 올바르지 않습니다.`);
  const len = [...v].length;
  if (len < min || len > max) throw new HttpError(400, "invalid_input", `${field} 길이가 올바르지 않습니다.`);
  return v;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
