# coloryourku.github.io
2027 고려대학교 보건과학대학 새내기새로배움터 — Color Your KU 안내 사이트와 운영진 관리 페이지.

- 참가자 화면: `docs/index.html` (GitHub Pages `main:/docs`, https://coloryourku.github.io/)
- 운영진 관리: `docs/admin.html` (상대 주소 `./admin.html`)
- 서버: Supabase (Postgres + RLS + Edge Functions), 봇 방지: Cloudflare Turnstile
- 기능 명세: `saeteo-admin-implementation.md` (v3) · 작업 규칙: `CLAUDE.md`

> 실제 참가자 명단·CSV·엑셀·문의 원문·비밀키·DB 백업은 **절대 이 저장소에 올리지 않습니다.** (`.gitignore` + preflight로 차단)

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
- `http://127.0.0.1:8080/` → local 프로필(로컬 Supabase), `http://localhost:8080/` → staging 프로필, `coloryourku.github.io` → production 프로필 (`docs/config.js`).
- `db reset`은 로컬 테스트 데이터를 지웁니다. `--linked`/`--db-url`과 함께 쓰지 않습니다.

## 운영진 사용법 (관리 페이지)
1. `https://coloryourku.github.io/admin.html` 접속 → 이메일/비밀번호 → OTP(처음 한 번 QR 등록).
2. **공지**: 새 공지 → 제목·본문(·홈 요약) → 초안/발행/예약 발행. 참가자 화면은 1분 안에 자동 반영(코드 수정·재배포 불필요).
3. **FAQ·공개 Q&A**: 질문·답변·분류·순서·발행.
4. **문의 답변**: 미답변 목록 → 답변 저장(질문자만 접수번호로 확인). 공유할 만한 질문은 "공개 Q&A로 정리"에서 **개인정보를 뺀 공개용 문구를 새로 작성**.
5. **신청 명단**: 개별 추가·수정·취소, CSV 일괄 가져오기(최대 200행/회, 미리보기 → 오류 0 → 저장). 엑셀은 "CSV UTF-8"로 저장해서 올립니다. 필수 열: `application_ref,name,phone_last4,department,application_status`, 학부 열 `division`(바이오의공학부·보건정책관리학부·바이오시스템의과학부·보건환경융합과학부). 학부 열이 없으면 학과 글자가 학부 이름일 때 그 학부로 봅니다. **참가 확정자는 학부가 꼭 필요**합니다.
6. **조 편성**(학부별 일괄 방식): 명단 확정 → 학부 선택 → owner가 그 학부 양식 다운로드 → 그 학부 확정자 **전원**에게 `group_code`(조 번호)·`group_name` 입력 → 업로드·미리보기 → 체크 후 그 학부 반영 → 4개 학부 반복 → "최종 검수"가 모두 ✓인지 확인 → owner "조 편성 전체 발표". 학부마다 같은 조 번호(1, 2, 3…)를 써도 됩니다. 한 학부를 다시 반영해도 다른 학부 배정은 지워지지 않습니다. 다른 학부·취소/접수 상태·중복·누락 행이 있으면 반영할 수 없습니다. 명단의 상태·학부·ID 변경/추가/삭제 시 그 학부 반영과 전체 발표가 자동으로 닫히므로 그 학부만 다시 반영합니다. 4개 학부를 CSV 하나로 한 번에 반영하는 기존 방식도 "최종 검수" 아래에 남아 있습니다.
7. **공개 설정(owner)**: 신청 조회·질문 접수 ON/OFF. 사고 의심 시 즉시 OFF.
8. **운영진(owner)**: 이메일·이름·역할(기본 editor)로 "초대 메일 보내기". owner로 지정하려면 확인란에 한 번 더 체크합니다. 받은 사람은 메일 링크 → 비밀번호 설정 → 첫 로그인 때 OTP 등록 후 사용합니다. 상태(초대 메일 발송됨 / OTP 미등록 / 사용 가능 / 비활성)를 보고, 수락 전이면 재발송·초대 취소, 수락 후면 비활성화합니다. 이미 운영진이거나 이미 가입된 계정은 덮어쓰지 않습니다(기존 계정은 "이미 가입된 계정에 권한 지정"을 따로 사용). 같은 이메일은 시간당 3회, owner 1명당 시간당 10회까지 보낼 수 있고, Supabase 기본 메일 서버는 프로젝트 전체 시간당 약 2통·같은 주소 60초 간격 제한이 있습니다. "권한 등록이 끝나지 않은 초대"가 보이면 "권한 등록 재시도" 또는 "초대 취소"로 정리합니다. OTP까지 마친 활성 owner가 최소 1명 남아야 강등·비활성화할 수 있습니다.
9. 다른 운영진이 먼저 수정하면 "다른 운영진이 먼저 수정했습니다"(409)가 나옵니다. 최신 내용을 보고 다시 저장하세요. 저장 결과가 불확실하면 같은 버튼을 반복하지 말고 목록을 새로 불러와 확인합니다.

권한: owner = 전체 + 공개 설정·전체 발표·명단 내보내기·운영진 관리·작업 이력 / editor = 공지·FAQ·문의·명단·조 편성 업로드·반영.

## 배포 (사용자 승인 후, 순서 엄수)
상세 단계는 `saeteo-admin-implementation.md` STEP 3·3A·4와 아래 "외부 서비스 설정"을 따릅니다.
1. Supabase **staging** 프로젝트 생성 → `supabase link --project-ref <staging>` → `supabase migration list` → `supabase db push --dry-run` → 승인 후 `supabase db push`.
2. staging Edge Function secrets 등록(대시보드) → `supabase functions deploy participant-lookup qna-submit qna-result saeteo-admin`.
   공개 함수 3개는 대시보드에서도 "Verify JWT" OFF, `saeteo-admin`은 ON 확인.
3. staging에서 실제 HTTP·MFA·CAPTCHA·CORS·429 테스트(가상 데이터) → 운영 프로젝트에 같은 절차 → `docs/config.js` production 값 입력 PR → 리뷰·CI 후 merge → Pages 반영 → smoke test.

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
