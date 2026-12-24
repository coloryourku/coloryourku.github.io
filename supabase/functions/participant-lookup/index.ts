// 공개 POST: 이름 + 전화번호 뒷자리 4개 → 신청 상태 또는 발표된 조명만.
// 순서: Origin/JSON → 입력 검증 → 토글 확인 → Turnstile → 요청 제한 → 서버 전용 RPC(단일 snapshot).
// 0건/동명이인/미배정은 같은 응답. 이름·뒷자리는 로그/URL/저장소에 남기지 않는다.
import { HttpError, json, serveJson } from "../_shared/http.ts";
import { serviceClient } from "../_shared/env.ts";
import { ipBuckets, takeRateLimits, verifyCaptcha } from "../_shared/guard.ts";

const GENERIC = "조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요.";
const NOT_OPEN = "현재 조회 준비 중입니다.";

Deno.serve(serveJson({ maxBytes: 4096 }, async (body, req, origin) => {
  const mode = body.mode;
  if (mode !== "lookup" && mode !== "group") throw new HttpError(400, "invalid_input", GENERIC);
  if (typeof body.name !== "string" || typeof body.phone !== "string") throw new HttpError(400, "invalid_input", GENERIC);
  const name = body.name.trim().normalize("NFC");
  const phone = body.phone;
  if ([...name].length < 1 || [...name].length > 40 || !/^[0-9]{4}$/.test(phone)) {
    throw new HttpError(400, "invalid_input", GENERIC);
  }

  const db = serviceClient();
  const { data: s, error: se } = await db.from("saeteo_settings")
    .select("registration_lookup_enabled,group_lookup_enabled").eq("id", 1).single();
  if (se || !s) throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  const open = mode === "lookup" ? s.registration_lookup_enabled : s.group_lookup_enabled;
  if (!open) return json(origin, 200, { ok: false, error: NOT_OPEN });

  await verifyCaptcha(body.captcha_token, mode === "lookup" ? "lookup" : "group", req);
  await takeRateLimits([
    { scope: "lookup:global", key: "all", limit: 300, windowSeconds: 60 },
    // 입력 조합 bucket은 mode 통합(lookup/group 번갈아 시도해도 같은 제한).
    { scope: "lookup:input", key: `${name}\u0000${phone}`, limit: 5, windowSeconds: 600 },
    ...ipBuckets(req, "lookup", 5, 60),
  ]);

  const { data, error } = await db.rpc("saeteo_lookup_participant", { p_mode: mode, p_name: name, p_phone: phone });
  if (error || !data || typeof data !== "object") throw new HttpError(503, "unavailable", "잠시 후 다시 시도해 주세요.");
  const d = data as { ok: boolean; items?: unknown; error?: string };
  // 응답 최소화: ok + items 또는 ok + error 만 전달.
  return json(origin, 200, d.ok ? { ok: true, items: d.items } : { ok: false, error: d.error ?? GENERIC });
}));
