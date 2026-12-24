# coloryourku.github.io
2027 고려대학교 보건과학대학 새내기새로배움터 — Color Your KU 안내 사이트와 운영진 관리 페이지.

- 참가자 화면: `docs/index.html` (GitHub Pages `main:/docs`, https://coloryourku.github.io/)
- 운영진 관리: `docs/admin.html` (상대 주소 `./admin.html`)
- 서버: Supabase (Postgres + RLS + Edge Functions), 봇 방지: Cloudflare Turnstile
- 기능 명세: `saeteo-admin-implementation.md` (v3) · 작업 규칙: `CLAUDE.md`

> 실제 참가자 명단·CSV·엑셀·문의 원문·비밀키·DB 백업은 **절대 이 저장소에 올리지 않습니다.** (`.gitignore` + preflight로 차단)

## 현재 운영 상태 (2026-12-24 정식 오픈)
- 참가자 사이트·관리 페이지 모두 운영 Supabase(`coloryourku-production`, 단일 프로젝트)에 연결. 공개 스위치(신청 조회·조 편성 조회·질문 접수·조원 명단)는 owner가 관리 페이지에서 직접 켭니다.
- 사용 중: 신청 정보 조회, 본인 조 편성 조회, 익명 Q&A(접수번호), 공지·FAQ, 관리자(이메일+비밀번호+Google Authenticator OTP), 신청 명단 Excel/CSV 업로드, 학부별 조 편성.
- **보류(코드·DB는 유지, 꺼져 있음):**
  - **신청자 이메일은 수집하지 않음**(2026-12-24 결정): 관리 화면·Excel/CSV 양식·Google Forms 매핑에 이메일·개인정보 동의 항목이 없고, 예전 파일의 해당 열은 무시. 같은 조 조원 명단(이메일 인증)은 사용하지 않으며 `docs/config.js` `memberRoster: false`로 숨김. 서버 함수·DB 칸(`participant-roster`, `email_hash`, `name_public`)은 남아 있지만 쓰이지 않음(저장된 이메일 0건).
  - SMTP(메일 발송) 미설정 → 운영진 초대·비밀번호 재설정 메일은 제한될 수 있음(ADMIN-MANUAL 1.1).
  - Google Forms 직접 연동 → 서비스 계정 키를 등록하지 않음. 명단은 Excel/CSV 업로드로 등록.
- 관련 문서: 운영진용 `ADMIN-MANUAL.md`, 전환·정리 기록 `CUTOVER-PLAN.md`, 작업 규칙 `CLAUDE.md`.

## 구조
```text
docs/                 GitHub Pages 공개 폴더
  index.html          원본 초대장/안내 페이지 (디자인·애니메이션 유지, 공지/FAQ/조회/질문만 연결)
  config.js           환경별 공개값(Project URL, publishable key, Turnstile site key)만
  public-api.js       참가자 화면 ↔ Supabase 연결, Turnstile 위젯
  public.css          질문하기 폼 추가 스타일
  admin.html/js/css   운영진 관리 화면, admin-csv.js(CSV 파서·수식 주입 방지)
supabase/
  config.jsonc        로컬 스택 설정(공개 가입 OFF, TOTP MFA ON, 공개 함수 3개만 verify_jwt=false)
  migrations/         20261223000000_saeteo_admin.sql (SQL v3 원문, 최초 1회)
                      20261223000100_saeteo_admin_rpcs.sql (관리자 RPC, 추가 migration)
  functions/          participant-lookup, qna-submit, qna-result, saeteo-admin, _shared
  tests/database/     pgTAP 회귀 테스트(로컬 전용)
tests/api/            실제 HTTP API 테스트(Deno, 로컬 전용)
tests/e2e/            브라우저 테스트(Playwright, 로컬 전용)
tests/unit/           CSV 유틸 단위 테스트(node --test)
scripts/              coloryourku_preflight.py, make-local-env.sh
.github/workflows/    PR 검증 CI(배포 없음)
```

## 도구 버전 (로컬에서 검증한 버전)
Supabase CLI 3.8.0 · Docker 29.10.2 · Node 22.24.0 · Deno 2.9.10 · Playwright 1.66.1 · supabase-js 2.121.0 · Edge Runtime 1.83.0 · Postgres 17

## 로컬 개발·테스트 (가상 데이터만, 원격 DB 사용 안 함)
```bash
# 1회: brew install node@22 deno supabase/tap/supabase  (+ Docker Desktop 실행)
scripts/make-local-env.sh                 # supabase/functions/.env 생성(무작위 HMAC 키 + Turnstile 테스트 키, gitignored)
supabase start                            # 로컬 스택 + migration 적용
supabase test db                          # pgTAP 109개
supabase functions serve --env-file supabase/functions/.env   # 별도 터미널
supabase db reset --local && deno test -A tests/api/api.test.ts          # HTTP API 통합 테스트
python3 -m http.server 8080 --bind 127.0.0.1 --directory docs           # 별도 터미널
(cd tests/e2e && npm ci && npx playwright install chromium webkit)
supabase db reset --local && (cd tests/e2e && npx playwright test)       # 브라우저 테스트
node --test tests/unit/*.test.mjs
python3 scripts/coloryourku_preflight.py --root .
```
- `http://127.0.0.1:8080/` → local 프로필(로컬 Supabase), `coloryourku.github.io` → production 프로필 (`docs/config.js`). `localhost` staging 프로필은 정식 오픈 후 비워 두었고 운영 서버도 localhost 요청을 거부합니다(CORS).
- `db reset`은 로컬 테스트 데이터를 지웁니다. `--linked`/`--db-url`과 함께 쓰지 않습니다.

## 운영진 사용법 (관리 페이지)
1. `https://coloryourku.github.io/admin.html` 접속 → 이메일/비밀번호 → OTP(처음 한 번 QR 등록).
2. **공지**: 새 공지 → 제목·본문(·홈 요약) → 초안/발행/예약 발행. 참가자 화면은 1분 안에 자동 반영(코드 수정·재배포 불필요).
3. **FAQ·공개 Q&A**: 질문·답변·분류·순서·발행.
4. **문의 답변**: 미답변 목록 → 답변 저장(질문자만 접수번호로 확인). 공유할 만한 질문은 "공개 Q&A로 정리"에서 **개인정보를 뺀 공개용 문구를 새로 작성**.
5. **신청 명단**: 위쪽 표에서 학부 × 상태(접수·참가 확정·취소) 인원을 보고, 숫자를 누르면 그 조건으로 목록이 걸러집니다. 검색, 개별 추가·수정, 취소 처리(조 배정도 함께 해제)를 할 수 있습니다. **참가 확정자는 학부가 꼭 필요**합니다.
   - **Excel·CSV 가져오기**: `.xlsx`(Excel, Google 스프레드시트 "파일 → 다운로드 → Microsoft Excel") 또는 CSV UTF-8, 한 번에 최대 1,000행. "Excel 양식 다운로드"로 받은 양식(신청 ID·소속 학부·이름·전화번호 뒷자리·신청 상태·이메일·개인정보 활용 동의, 소속 학부·상태·동의는 선택 목록, 모든 칸 텍스트 서식)을 쓰면 열이 자동으로 맞춰집니다. 열 매핑 → 미리보기(신규·수정·변경 없음·중복 의심·오류, 행별 오류 메시지) → 선택한 행만 저장. 오류가 한 행이라도 있으면 아무것도 저장되지 않습니다.
   - **소속 학부 하나로 통합**: 학부·학과를 따로 받지 않습니다. 예전 파일의 "학부"·"학과"·"소속"·"소속 학부" 열은 모두 소속 학부로 읽고, 학부와 학과가 둘 다 있는데 다르면 덮어쓰지 않고 오류로 표시합니다. DB는 기존 학부 코드(`division_code`)를 그대로 쓰고, 기존 `department` 칸에도 같은 학부 이름을 저장합니다(migration 없음).
   - 전화번호 뒷자리가 Excel 숫자 칸이라 `0007`이 `7`이 된 경우 추측하지 않고 오류로 표시합니다(열 서식을 "텍스트"로 바꿔 다시 입력). 전체 전화번호 열을 고르면 브라우저에서 끝 4자리만 추출하고 원본 번호는 보내지 않습니다.
   - 신청 ID가 없으면 파일을 읽을 때 새 ID(`XL-…`)를 만듭니다. 같은 이름+뒷자리가 이미 있거나 파일 안에 두 번 있으면 "중복 의심"으로 기본 제외됩니다(동명이인이면 "그래도 추가").
   - **이미 참가 확정인 사람의 상태·소속 학부는 파일이나 폼으로 자동으로 바뀌지 않습니다.** 그런 행은 기본 제외되고, 맞을 때만 "확정자 변경 승인"을 체크합니다(학부·상태가 바뀌면 조 배정 해제).
   - **Google Forms 응답 가져오기**: owner가 폼을 한 번 연결하고(아래 "Google Forms 연동 설정") 이름·전화번호·소속 학부 질문(예전 폼의 학과 질문은 선택, 학부와 다르면 오류)을 매핑하면, 운영진 누구나 "응답 가져오기(미리보기)" → 선택 저장으로 동기화합니다. 신청 ID는 `GF-<응답 ID>`라 같은 응답은 다시 등록되지 않고, 응답자가 답을 고치면 "수정"과 바뀐 항목이 보입니다. 새 응답은 "접수" 상태로 들어오고, 폼은 기존 신청 상태를 바꾸지 않습니다. 오류 응답(전화번호 형식 등)은 그 행만 빼고 저장할 수 있습니다.
6. **조 편성**(학부별 일괄 방식): 명단 확정 → 학부 선택 → owner가 그 학부 양식 다운로드 → 그 학부 확정자 **전원**에게 `group_code`(조 번호)·`group_name` 입력 → 업로드·미리보기 → 체크 후 그 학부 반영 → 4개 학부 반복 → "최종 검수"가 모두 ✓인지 확인 → owner "조 편성 전체 발표". 학부마다 같은 조 번호(1, 2, 3…)를 써도 됩니다. 한 학부를 다시 반영해도 다른 학부 배정은 지워지지 않습니다. 다른 학부·취소/접수 상태·중복·누락 행이 있으면 반영할 수 없습니다. 명단의 상태·학부·ID 변경/추가/삭제 시 그 학부 반영과 전체 발표가 자동으로 닫히므로 그 학부만 다시 반영합니다. 4개 학부를 CSV 하나로 한 번에 반영하는 기존 방식도 "최종 검수" 아래에 남아 있습니다.
7. **공개 설정(owner)**: 신청 조회·질문 접수 ON/OFF. 사고 의심 시 즉시 OFF.
8. **운영진(owner)**: 이메일·이름·역할(기본 editor)로 "초대 메일 보내기". owner로 지정하려면 확인란에 한 번 더 체크합니다. 받은 사람은 메일 링크 → 비밀번호 설정 → 첫 로그인 때 OTP 등록 후 사용합니다. 상태(초대 메일 발송됨 / OTP 미등록 / 사용 가능 / 비활성)를 보고, 수락 전이면 재발송·초대 취소, 수락 후면 비활성화합니다. 이미 운영진이거나 이미 가입된 계정은 덮어쓰지 않습니다(기존 계정은 "이미 가입된 계정에 권한 지정"을 따로 사용). 같은 이메일은 시간당 3회, owner 1명당 시간당 10회까지 보낼 수 있고, Supabase 기본 메일 서버는 프로젝트 전체 시간당 약 2통·같은 주소 60초 간격 제한이 있습니다. "권한 등록이 끝나지 않은 초대"가 보이면 "권한 등록 재시도" 또는 "초대 취소"로 정리합니다. OTP까지 마친 활성 owner가 최소 1명 남아야 강등·비활성화할 수 있습니다.
9. 다른 운영진이 먼저 수정하면 "다른 운영진이 먼저 수정했습니다"(409)가 나옵니다. 최신 내용을 보고 다시 저장하세요. 저장 결과가 불확실하면 같은 버튼을 반복하지 말고 목록을 새로 불러와 확인합니다.

권한: owner = 전체 + 공개 설정·전체 발표·명단 내보내기·운영진 관리·작업 이력 / editor = 공지·FAQ·문의·명단·조 편성 업로드·반영.

## 향후 수정·배포 방법 (main = 운영)
main에 병합되면 GitHub Pages가 곧바로 운영 사이트에 반영됩니다. main 직접 커밋·force push 금지, 필수 검사 `frontend-preflight`·`local-db-regression` 통과 후 병합.

**화면·문구 수정(`docs/`만 바뀌는 경우)**
1. `git checkout main && git pull --ff-only` → `git checkout -b fix/<내용>`
2. 수정 후 로컬 확인: `python3 -m http.server 8080 --bind 127.0.0.1 --directory docs` → `http://127.0.0.1:8080/` (휴대폰 폭 320·390px도 확인)
3. 위 "로컬 개발·테스트" 명령 실행(preflight·unit·필요 시 e2e) → 커밋 → push → PR → CI 통과 → 리뷰 후 병합
4. 병합 후 Actions의 "pages build and deployment" 성공과 실제 주소(새로고침 후) 확인. 되돌릴 때는 `git revert` PR.

**공지·FAQ·명단·조 편성·공개 스위치** — 코드 수정 없이 관리 페이지에서 처리(ADMIN-MANUAL).

**DB 구조 변경** — 기존 migration 수정 금지. `supabase/migrations/`에 날짜가 붙은 새 파일 → 로컬 `supabase db reset --local && supabase test db` → PR·CI → 운영 DB 백업 → `supabase db push --dry-run` → 승인 후 `supabase db push`. 운영 DB `reset` 금지. 프런트가 새 구조에 의존하면 DB 적용을 **먼저**, 프런트 병합을 나중에.

**Edge Function 수정** — 로컬 API 테스트(`deno test -A tests/api/api.test.ts`) → PR·CI → 병합 → 승인 후 `supabase functions deploy <이름>`. `saeteo-admin`만 Verify JWT ON, 나머지 4개(participant-lookup, participant-roster, qna-submit, qna-result)는 OFF 유지. 비밀값은 대시보드 Edge Functions → Secrets에서만(저장소·채팅 금지).

**운영 서버 점검** — 관리 페이지 로그인·OTP, 공개 스위치 상태, 실제 주소에서 조회(Turnstile) 동작. 외부 요청 허용 주소(`ALLOWED_ORIGINS`)는 `https://coloryourku.github.io`만.

**보류 기능 재개**
- 조원 명단: 신청자 이메일 수집을 다시 결정해야 하므로 관리 화면·양식의 이메일·동의 입력을 되살리는 PR이 먼저 필요합니다(이번 제거 PR revert). 그 뒤 SMTP 설정 → 실제 메일 수신 시험 → `memberRoster: true`.
- Google Forms: 아래 "Google Forms 연동 설정"의 서비스 계정 키를 Supabase secret으로 등록(무료) → 관리 페이지에서 폼 연결·질문 매핑 → 가상 응답으로 미리보기 확인 후 사용.

## Google Forms 연동 설정 (owner, 1회)
> **2026-12-24 현재 보류.** 키를 등록하지 않았으므로 관리 페이지의 Google Forms 가져오기는 "연동 키가 설정되지 않았습니다"라고 표시되고 다른 기능에는 영향이 없습니다. 명단은 Excel/CSV로 등록합니다. 재개 시 아래 순서를 따릅니다.

Supabase가 최종 명단의 기준이고, Google Forms는 응답을 읽어 오는 곳일 뿐입니다. 폼·응답 시트를 "링크가 있는 모든 사용자"로 공개하지 않습니다. 비용이 드는 설정은 없습니다(Forms API는 무료, 결제 계정 연결 불필요).
1. https://console.cloud.google.com 에서 새 프로젝트를 만듭니다(예: `coloryourku-forms`). 학교·회사 Google Workspace 계정은 조직 정책으로 서비스 계정 키 만들기가 막혀 있을 수 있으니 행사용 개인 Google 계정을 권장합니다.
2. "API 및 서비스 → 라이브러리"에서 **Google Forms API**를 찾아 "사용"을 누릅니다.
3. "IAM 및 관리자 → 서비스 계정 → 서비스 계정 만들기": 이름만 입력하고 역할(권한)은 주지 않습니다.
4. 만든 서비스 계정 → "키" 탭 → "키 추가 → 새 키 만들기 → JSON". JSON 파일이 내려받아집니다. **이 파일은 비밀키입니다**: GitHub·메신저·채팅·이메일에 올리지 말고, 저장소 폴더 밖에 두세요.
5. 신청 폼의 **편집 화면** → 오른쪽 위 ⋮ → "공동작업자 추가" → 서비스 계정 이메일(`…@….iam.gserviceaccount.com`)을 추가합니다. 서버는 읽기 전용 범위(`forms.body.readonly`, `forms.responses.readonly`)만 요청합니다.
6. Supabase 대시보드 → Edge Functions → Secrets에 이름 `GOOGLE_SERVICE_ACCOUNT_JSON`, 값으로 JSON 파일 **내용 전체**를 붙여 넣습니다(또는 터미널에서 `supabase secrets set GOOGLE_SERVICE_ACCOUNT_JSON="$(cat <키파일 경로>)" --project-ref <ref>`, 값은 화면에 출력되지 않음). 등록 후 내려받은 키 파일은 삭제하거나 비밀번호 관리자에만 보관합니다. `SAETEO_GOOGLE_TEST_BASE`는 운영에 넣지 않습니다(로컬 테스트 전용이며 운영에서는 무시됨).
7. 승인 후 `saeteo-admin` 함수를 다시 배포합니다.
8. 관리 페이지 → 신청 명단 → "Google Forms 응답 가져오기"에 서비스 계정 이메일이 보이면 설정 완료입니다. owner가 폼 **편집 화면 주소**(`…/forms/d/<ID>/edit`, 응답용 `/d/e/…` 주소가 아님)를 넣고 "질문 불러오기" → 이름·전화번호·학부 질문 지정 → "이 폼 연결 저장".
9. 행사가 끝나면 Cloud 콘솔에서 서비스 계정 키를 삭제하고, 폼 공동작업자에서 서비스 계정을 빼고, Supabase secret을 지웁니다. 키가 유출됐다고 의심되면 바로 키를 삭제(폐기)하고 새 키로 교체합니다.

## 같은 조 조원 보기 (이메일 인증) — 사용하지 않음(참고용 기록)
> **사용하지 않음(2026-12-24 결정).** 신청자 이메일을 수집하지 않으므로 이 기능은 쓰지 않습니다. 관리 화면·양식에서 이메일·동의 입력을 제거했고(아래 "동의·이메일 등록" 설명은 과거 설계 기록), 참가자 버튼은 `memberRoster: false`로 숨겨져 있습니다. 서버 함수·DB 칸은 남아 있지만 쓰이지 않습니다. 조원 명단은 운영진이 별도로 안내합니다.

- 이름+뒷자리 조 편성 조회는 **소속 학부·조·조 번호·조원 수**만 보여 줍니다(이름 없음).
- owner가 조 편성 메뉴의 "조원 명단 공개 켜기"를 누르면, 참가자가 조회 결과 아래 "같은 조 조원 보기" → 신청할 때 적은 이메일 → 메일로 받은 6자리 인증번호(10분, 1회용) → 같은 조 참가 확정자 명단을 봅니다. 본인은 "나"로 표시됩니다.
- 이름은 **개인정보 활용에 동의한 조원끼리만** 서로 보입니다(상호 공개). 동의하지 않은 조원은 "비공개 조원"으로 표시됩니다. 참가자는 화면에서 자기 이름 공개를 끄고 켤 수 있습니다. 연락처·이메일·신청 ID는 보여 주지 않습니다.
- 동의·이메일 등록: Excel/CSV의 "개인정보 활용 동의" 열이나 Google Forms 동의 질문을 연결하면, **거부(비동의·동의하지 않음·아니오)라고 답한 사람을 뺀 모두**가 조원에게 이름 공개 + 이메일 인증 대상이 됩니다. 동의 열이 없는 파일은 기존 동의 정보를 바꾸지 않습니다. 이메일은 서버 비밀키로 만든 해시만 저장되고 화면에 다시 보이지 않습니다. 비동의로 바뀌면 이메일 해시도 지워집니다.
- 조 편성 발표를 닫거나 명단이 바뀌어 발표가 자동으로 닫히면 조원 명단 공개도 자동으로 꺼집니다.

운영 설정(owner, 1회, 무료):
1. **Gmail SMTP**: 행사용 Gmail 계정 → Google 계정 보안 → 2단계 인증 사용 → "앱 비밀번호" 생성(16자리). Supabase 대시보드 → Authentication → Emails(SMTP Settings) → Enable custom SMTP: Host `smtp.gmail.com`, Port `465`, Username = 그 Gmail 주소, Password = 앱 비밀번호, Sender = 그 Gmail 주소·이름 "Color your KU". 앱 비밀번호는 대시보드에만 입력하고 채팅·GitHub에 올리지 않습니다. 개인 Gmail은 하루 약 500통까지 보낼 수 있습니다. 같은 SMTP로 운영진 초대 메일도 나갑니다.
2. Authentication → Rate Limits에서 "Rate limit for sending emails"를 행사 규모에 맞게 올립니다(예: 시간당 100). Authentication → Providers → Email에서 Email OTP Expiration을 `600`초, OTP 길이 6자리로 둡니다. 공개 가입(Allow new users to sign up)은 **꺼 둔 채로** 둡니다(인증 계정은 서버가 신청 명단과 맞는 사람에게만 만듭니다).
3. Authentication → Email Templates → **Magic Link** 템플릿을 `supabase/templates/participant_otp.html` 내용으로 바꿉니다(링크 없이 `{{ .Token }}` 6자리만, 카카오톡 인앱 브라우저에서도 입력 가능).
4. Edge Function secret `EMAIL_HMAC_KEY`(무작위 32바이트 이상, 예: `openssl rand -hex 32`)를 대시보드에 등록합니다. **운영 중에 바꾸면 저장된 이메일 인증이 모두 무효**가 되므로 바꾸지 않습니다.
5. 승인 후 migration 적용 → `saeteo-admin`, `participant-lookup`, `participant-roster` 배포(`participant-roster`는 Verify JWT OFF, 함수가 직접 세션을 검증).

## 장애 대응·복구
- 개인정보 노출/오작동 의심: owner가 공개 설정에서 조회·질문 접수 OFF, 조 편성 "발표 취소".
- 키 노출: Supabase/Cloudflare에서 즉시 폐기·재발급, secrets 교체. Git 이력 조사.
- 프론트 되돌리기: `git revert` PR → CI → merge. **revert는 DB 데이터를 되돌리지 않습니다.** DB는 새 migration으로 forward fix, 복원은 별도 승인.
- 기존 migration 파일은 수정하지 않습니다. 운영 DB `reset` 금지.

## 인수인계 체크리스트
- [ ] GitHub 조직 owner 2명 이상, main 보호(PR 필수, `frontend-preflight`·`local-db-regression` required)
- [ ] Supabase/Cloudflare 계정 owner 이전, 이전 운영진 계정 비활성화, 필요 시 키 rotate
- [ ] 운영진 TOTP 재등록, 비밀번호 공유 금지
- [ ] 행사 종료 후 참가자·문의 데이터 파기 기한과 백업 보존 정책 확인 후 삭제
- [ ] 테스트 완료/미완료 항목 기록 유지
