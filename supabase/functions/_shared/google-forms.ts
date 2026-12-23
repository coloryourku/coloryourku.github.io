// Google Forms API(공식 REST v1) 읽기 전용 클라이언트. 서버(Edge Function)에서만 사용.
// 인증: Google Cloud 서비스 계정 키(JSON)를 Edge Function 비밀값 GOOGLE_SERVICE_ACCOUNT_JSON에 둔다.
//   - 키 내용(private_key)은 절대 응답·로그에 출력하지 않는다. client_email(공유 대상 주소)만 화면에 보여 준다.
//   - 폼은 그 서비스 계정 이메일에 "공동작업자(편집자)"로 공유해야 읽을 수 있다. 폼·시트를 전체 공개하지 않는다.
// 범위(scope): forms.body.readonly(질문 목록), forms.responses.readonly(응답). 쓰기 권한은 요청하지 않는다.
// 로컬 테스트 전용: SAETEO_GOOGLE_TEST_BASE는 SUPABASE_URL이 로컬일 때만 쓰인다(운영에서는 무시).
import { HttpError } from "./http.ts";
import { consentAnswer } from "./email.ts";

const SCOPES = "https://www.googleapis.com/auth/forms.body.readonly https://www.googleapis.com/auth/forms.responses.readonly";
const MAX_RESPONSES = 5000;

type ServiceAccount = { client_email: string; private_key: string };
export type FormQuestion = { questionId: string; title: string; kind: string };
export type FormResponse = { responseId: string; lastSubmittedTime: string; respondentEmail?: string; answers: Record<string, string> };

function isLocal(): boolean {
  try {
    const h = new URL(Deno.env.get("SUPABASE_URL") ?? "").hostname;
    return ["kong", "127.0.0.1", "localhost", "host.docker.internal"].includes(h);
  } catch {
    return false;
  }
}
function endpoints(): { token: string; forms: string } {
  const test = Deno.env.get("SAETEO_GOOGLE_TEST_BASE");
  if (test && isLocal()) return { token: `${test}/token`, forms: `${test}/v1` };
  return { token: "https://oauth2.googleapis.com/token", forms: "https://forms.googleapis.com/v1" };
}

function account(): ServiceAccount | null {
  const raw = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
  if (!raw) return null;
  try {
    const o = JSON.parse(raw);
    if (typeof o.client_email === "string" && typeof o.private_key === "string" && o.private_key.includes("PRIVATE KEY")) {
      return { client_email: o.client_email, private_key: o.private_key };
    }
  } catch { /* 형식 오류는 미설정과 같게 처리(값을 출력하지 않음) */ }
  return null;
}

/** 화면 표시용: 설정 여부와 공유할 서비스 계정 이메일(비밀 아님). */
export function googleStatus(): { configured: boolean; service_account_email: string | null } {
  const a = account();
  return { configured: !!a, service_account_email: a ? a.client_email : null };
}

const b64url = (b: Uint8Array | string) =>
  btoa(typeof b === "string" ? unescape(encodeURIComponent(b)) : String.fromCharCode(...b))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

let cached: { token: string; exp: number } | null = null;
async function accessToken(): Promise<string> {
  if (cached && cached.exp - 60 > Date.now() / 1000) return cached.token;
  const a = account();
  if (!a) throw new HttpError(503, "google_not_configured", "Google Forms 연동 키가 설정되지 않았습니다. 관리자 안내서의 Google Cloud 설정을 먼저 완료해 주세요.");
  const pem = a.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  let key: CryptoKey;
  try {
    const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
    key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  } catch {
    throw new HttpError(503, "google_not_configured", "Google 서비스 계정 키 형식이 올바르지 않습니다.");
  }
  const now = Math.floor(Date.now() / 1000);
  const ep = endpoints();
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: a.client_email, scope: SCOPES, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`)));
  const res = await fetch(ep.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claim}.${b64url(sig)}` }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res || !res.ok) {
    await res?.body?.cancel();
    throw new HttpError(502, "google_auth_failed", "Google 인증에 실패했습니다. 서비스 계정 키와 Forms API 사용 설정을 확인해 주세요.");
  }
  const j = await res.json();
  if (typeof j.access_token !== "string") throw new HttpError(502, "google_auth_failed", "Google 인증에 실패했습니다.");
  cached = { token: j.access_token, exp: now + (Number(j.expires_in) || 3000) };
  return cached.token;
}

async function get(path: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${endpoints().forms}${path}`, {
    headers: { authorization: `Bearer ${await accessToken()}` },
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res) throw new HttpError(502, "google_unavailable", "Google Forms에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.");
  if (res.status === 403 || res.status === 404) {
    await res.body?.cancel();
    throw new HttpError(502, "google_forbidden",
      "폼을 읽을 수 없습니다. 폼 ID가 맞는지, 폼을 서비스 계정 이메일에 공동작업자로 공유했는지 확인해 주세요.");
  }
  if (res.status === 429) { await res.body?.cancel(); throw new HttpError(429, "google_rate_limited", "Google API 한도에 걸렸습니다. 잠시 후 다시 시도해 주세요."); }
  if (!res.ok) { await res.body?.cancel(); throw new HttpError(502, "google_unavailable", "Google Forms 응답을 받지 못했습니다."); }
  return await res.json();
}

export const FORM_ID_RE = /^[A-Za-z0-9_-]{10,200}$/;

/** 폼 제목과 질문 목록(질문 ID·제목·종류). 응답 내용은 포함하지 않는다. */
export async function getFormQuestions(formId: string): Promise<{ title: string; questions: FormQuestion[] }> {
  const f = await get(`/forms/${encodeURIComponent(formId)}`);
  const info = (f.info ?? {}) as Record<string, string>;
  const questions: FormQuestion[] = [];
  for (const item of (f.items ?? []) as Record<string, any>[]) {
    const q = item.questionItem?.question;
    if (!q?.questionId) continue;
    const kind = q.textQuestion ? "text" : q.choiceQuestion ? "choice" : Object.keys(q).find((k) => k.endsWith("Question")) ?? "other";
    questions.push({ questionId: String(q.questionId), title: String(item.title ?? "").slice(0, 300), kind });
  }
  return { title: String(info.title ?? info.documentTitle ?? "").slice(0, 300), questions };
}

/** 전체 응답(최대 5000). 답은 질문 ID → 문자열(여러 개면 ", "로 연결). */
export async function listResponses(formId: string): Promise<FormResponse[]> {
  const out: FormResponse[] = [];
  let pageToken = "";
  for (let i = 0; i < 10; i++) {
    const qs = new URLSearchParams({ pageSize: "5000" });
    if (pageToken) qs.set("pageToken", pageToken);
    const r = await get(`/forms/${encodeURIComponent(formId)}/responses?${qs}`);
    for (const resp of (r.responses ?? []) as Record<string, any>[]) {
      const answers: Record<string, string> = {};
      for (const [qid, ans] of Object.entries((resp.answers ?? {}) as Record<string, any>)) {
        const vals = (ans?.textAnswers?.answers ?? []).map((x: { value?: string }) => String(x.value ?? ""));
        answers[qid] = vals.join(", ");
      }
      out.push({
        responseId: String(resp.responseId ?? ""), lastSubmittedTime: String(resp.lastSubmittedTime ?? ""), answers,
        // 폼이 "이메일 주소 수집"을 켠 경우 응답자 이메일(인증용으로만, 서버에서 해시로 바꾼다)
        ...(typeof resp.respondentEmail === "string" ? { respondentEmail: resp.respondentEmail } : {}),
      });
      if (out.length > MAX_RESPONSES) throw new HttpError(400, "too_many", "응답이 5000개를 넘습니다. 관리자에게 문의해 주세요.");
    }
    pageToken = typeof r.nextPageToken === "string" ? r.nextPageToken : "";
    if (!pageToken) break;
  }
  return out;
}

/** 소속 학부(고정 4개, DB saeteo_divisions와 같음). 학부·학과를 따로 받지 않고 하나로 통합한다. */
const DIVISIONS = [["BME", "바이오의공학부"], ["HPM", "보건정책관리학부"], ["BSM", "바이오시스템의과학부"], ["HES", "보건환경융합과학부"]] as const;
const divisionCode = (v: string) => {
  const s = v.normalize("NFC").replace(/\s/g, "");
  return s ? (DIVISIONS.find(([c, n]) => c === s.toUpperCase() || n === s)?.[0] ?? null) : null;
};
/** 학부 답과 학과 답(이전 폼 호환)을 소속 학부 하나로. 둘 다 있고 가리키는 학부가 다르면 덮어쓰지 않고 오류. */
export function unifyDivision(divisionText: string, departmentText: string): { name: string; error: string | null } {
  const dv = divisionText.trim().normalize("NFC"), dp = departmentText.trim().normalize("NFC");
  if (dv && dp && divisionCode(dv) !== divisionCode(dp)) return { name: "", error: `학부(${dv})와 학과(${dp}) 값이 다릅니다 — 소속 학부 하나로 맞춰 주세요` };
  const v = dv || dp;
  if (!v) return { name: "", error: "소속 학부 없음" };
  const code = divisionCode(v);
  if (!code) return { name: v, error: `소속 학부는 ${DIVISIONS.map(([, n]) => n).join("·")} 중 하나여야 합니다(입력: ${v})` };
  return { name: DIVISIONS.find(([c]) => c === code)![1], error: null };
}

export type FormMapping = { name?: string; phone?: string; division?: string; department?: string; email?: string; consent?: string };

/**
 * 응답 → 신청 명단 행. 신청 ID = "GF-" + responseId(응답을 수정해도 바뀌지 않음 → 같은 사람 중복 등록 방지).
 * 신청 상태는 응답에서 받지 않는다: 새 응답은 접수(pending), 기존 행은 DB의 현재 상태를 그대로 쓴다(호출자가 채움).
 * 개인정보 활용 동의 질문을 연결하면: 명시적 거부가 아닌 응답은 모두 "조원에게 이름 공개 + 이메일 인증 사용"(name_public=true).
 * 이메일: 폼이 수집한 응답자 이메일 우선, 없으면 연결한 이메일 질문의 답. 호출자가 해시로 바꾼다.
 */
export function responseToRow(r: FormResponse, m: FormMapping, phoneMode: "full" | "last4"):
  { row: Record<string, string | boolean>; issues: string[] } {
  const issues: string[] = [];
  const a = (k?: string) => (k ? (r.answers[k] ?? "") : "").trim();
  if (!/^[A-Za-z0-9_-]{1,150}$/.test(r.responseId)) issues.push("응답 ID 형식 오류");
  const phoneRaw = a(m.phone);
  let last4 = "";
  if (phoneMode === "full") {
    const d = phoneRaw.replace(/[^0-9]/g, "");
    if (d.length >= 8) last4 = d.slice(-4); else issues.push("전화번호: 전체 번호가 아닙니다");
  } else if (/^[0-9]{4}$/.test(phoneRaw)) last4 = phoneRaw;
  else issues.push("전화번호: 숫자 4자리가 아닙니다");
  // 소속 학부 하나로 통합: 학과 칸에도 같은 학부 이름을 저장한다(기존 DB 구조 그대로).
  const u = unifyDivision(a(m.division), a(m.department));
  if (u.error) issues.push(u.error);
  const division = u.name, department = u.name;
  return {
    row: {
      application_ref: `GF-${r.responseId}`,
      name: a(m.name).normalize("NFC"),
      phone_last4: last4,
      department,
      division,
      application_status: "pending",
      ...(m.consent ? { name_public: consentAnswer(a(m.consent)), email: (r.respondentEmail ?? "").trim() || a(m.email) } : {}),
    },
    issues,
  };
}
