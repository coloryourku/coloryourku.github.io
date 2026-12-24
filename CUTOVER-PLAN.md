# ColorYourKU 운영 전환 계획 (테스트 → 정식 운영)

개인정보·비밀값 없음. 실제 값(키·이메일·비밀번호)은 이 문서에 적지 않는다.
각 단계의 **원격 변경·데이터 삭제·main 병합·배포는 실행 전에 담당자 승인**을 받는다.

## 0. 현재 구성 (2026-12-24 기준)
- Supabase 프로젝트 1개(`coloryourku-production`)를 테스트와 운영에 함께 쓴다(별도 staging 없음).
- `docs/config.js`: `localhost` → 이 프로젝트(staging 프로필), `coloryourku.github.io` → **비어 있음**(정식 사이트는 아직 "준비 중").
- Edge Functions 4개 배포됨. 공개 토글 3개 OFF.
- 2026-12-24 추가(**운영 적용 완료**: migration 3개 2026-12-24 적용, 함수 `participant-lookup`·`participant-roster` 배포(501a421), `saeteo-admin` v6 재배포(c98cac9, 소속 학부 통합)): migration `20261224000000`(학부별 조 편성), `20261224000100`(명단 보호·Google Forms), `20261224000200`(조원 명단·이메일 인증) + 함수 `participant-roster` 신규, `saeteo-admin`·`participant-lookup` 갱신.
  - 운영 DB와 같은 기본 권한(테이블 자동 권한 없음)을 로컬에서 재현해 기존 데이터가 있는 상태에서 3개 migration 업그레이드·API·pgTAP 검증 완료(2026-12-24).
  - 운영 DB 스키마와 로컬(000100 시점) 스키마 비교: 차이는 플랫폼 기본 권한뿐(drift 없음).
- 테스트 기간 설정: Auth Site URL `http://localhost:8080/admin.html`, CORS·Turnstile에 `localhost` 포함.

## 1. 테스트 데이터·계정 정리
| 대상 | 현재(읽기 전용 확인) | 정리 방법 | 비고 |
|---|---|---|---|
| 가상 참가자·조·문의 | 0 (1단계 검증 후 생김) | 관리 페이지에서 확인 후, 승인받아 SQL Editor에서 `TEST-` 신청 ID만 한 트랜잭션으로 삭제 → 조 편성 revision 확인 | 참가자 삭제 시 조 발표 자동 종료 |
| 가상 공지·공개 Q&A | 기본 공지 2·FAQ 3(원본 문구, 유지) | 테스트로 만든 항목만 관리 페이지에서 삭제 | 기본 항목은 지우지 않음 |
| 테스트 editor 계정 | 1 | 검증 끝나면 관리 페이지 "비활성화"(삭제 아님) | 필요 시 나중에 Auth 계정 삭제는 별도 승인 |
| owner 계정 | 1 (OTP 등록) | 유지. 가능하면 두 번째 owner를 정식 운영진으로 초대·OTP 완료 | 한 명뿐이면 분실 시 복구 어려움 |
| 요청 제한 기록 | 해시값만 | 만료 후 자동 무효. 정리 함수 `saeteo_purge_rate_limits()` | 개인정보 없음 |
| 작업 이력(감사) | 코드·대상 ID·시각만 | **유지 권장**(개인정보 없음, 테스트 기간 기록으로 남김). 지우려면 DB 소유자 권한·별도 승인 | 서버(service_role)는 지울 수 없게 설계 |

정리 직후 확인: 참가자·조·문의 0건(또는 실제 데이터만), 토글 OFF, 테스트 계정 비활성.

### 1-1. 추가 migration 적용 절차 (각 단계 승인 후)
1. 백업: `supabase db dump --linked --schema public -f <저장소 밖 폴더>/schema-YYYYMMDD.sql` + `--data-only` 덤프(저장소 밖, 암호화 저장소, 적용 확인 후 삭제). Git·채팅에 올리지 않는다.
2. `supabase migration list --linked`로 대상(`coloryourku-production`)과 미적용 3개 확인 → `supabase db push --linked`(reset 금지).
3. 함수 배포: `saeteo-admin`, `participant-lookup`, `participant-roster`(Verify JWT OFF). secret `EMAIL_HMAC_KEY` 먼저 등록.
4. 확인: 관리 페이지 대시보드·학부별 현황, 공개 토글 OFF 유지, 작업 이력.
5. 문제 시: 공개 토글 OFF → 프론트는 `git revert`, DB는 forward fix migration(새 칸은 추가만 했으므로 이전 프론트와도 호환).

### 1-2. 테스트 데이터 정리 계획 (운영 DB, 2026-12-24 기준 현황 — 읽기 전용 확인)
| 대상 | 현재 | 정리 방법 |
|---|---|---|
| 가상 참가자 | 8명: 초기 테스트 6(`TEST-`·"가상" 이름, 소속 학부 미지정) + 운영 점검 2(`PRODCHECK-01`·`-02`, 보건환경융합과학부, 점검1조) | 승인 후 SQL Editor에서 **이 8개 신청 ID만** 한 트랜잭션으로 삭제(실제 참가자 등록 전). 삭제 전 `select count(*)`로 대상 수 확인, 삭제 후 0 확인 |
| 가상 조 | 3개(학부 없는 이전 조 2 + 점검1조 1) | 참가자 삭제 후 같은 트랜잭션에서 삭제 |
| 학부별 조 편성 상태 | 보건환경융합과학부 revision 3, 반영됨 | 참가자·조 삭제 후 그 학부는 "확정자 없음"이 됨. 행은 학부당 1개라 유지 |
| 가상 문의·답변 | 비공개 1건 | 관리 페이지에서 확인 후 승인받아 삭제 |
| 공지 3·공개 Q&A 4 | 기본 문구 + 테스트 항목 | 테스트로 만든 것만 관리 페이지에서 삭제 |
| 작업 이력 | 12건(코드·대상 ID·건수만, 개인정보 없음 확인) | 유지 권장 |
| 요청 제한 기록 | 해시만 | 자동 만료 |
| 조원 인증 Auth 계정 | 0개 | 해당 없음 |
| 운영진 계정 | owner 1·editor 1(OTP 등록) | 유지. 테스트 editor였다면 비활성화 |
| 백업 | `~/coloryourku-backups/20261224-*`(저장소 밖) | 정식 오픈 후 보관 기간을 정해 안전하게 삭제 |

**정리 실행 결과(2026-12-24, 승인 범위만):** 가상 참가자 8명(TEST-001~006, PRODCHECK-01·02), 가상 조 3개, 테스트 비공개 문의 1건을 식별자 확인 후 한 트랜잭션으로 삭제(개수 불일치 시 전체 취소하도록 작성). 직전 백업 `~/coloryourku-backups/20261224-pre-cleanup/`(전체 데이터 + 삭제 대상 행 별도, SHA256). 결과: 참가자·조·비공개 문의 0, 운영진 2(OTP 유지)·작업 이력 12·공지 3·공개 Q&A 4·학부 4 보존, 공개 스위치 모두 OFF. 이 정리는 SQL로 실행해 작업 이력(앱 감사 로그)에는 남지 않으므로 이 문서에 기록한다.
- **남은 확인 대상(승인 전 미삭제):** 테스트 시간대에 만든 것으로 보이는 공지 1건(`81eaf32d-…`, 2026-12-23 16:16 UTC, 게시 상태), 공개 Q&A 1건(`f75cb536-…`, 16:18 UTC, 게시 상태). 기본 공지 2·기본 FAQ 3은 migration이 넣은 원본 문구로 유지. editor 계정 1(테스트 기간 생성, OTP 등록)은 실제 운영진인지 확인 필요.
- **추가 정리(2026-12-24, 승인):** 테스트 공지 1건(`81eaf32d-…`, 제목 "가상공지") 삭제, 테스트용 editor 계정(`a7674a98-…`, 12-23 권한 검증용으로 초대한 본인의 다른 주소) **비활성화**(계정 삭제 아님, OTP 기록 유지). 공개 Q&A `f75cb536-…`("케리어 가져가도 되나요?")은 운영진이 2026-12-24 관리 페이지에서 직접 발행 해제·삭제(작업 이력 기록됨). 결과: 운영진 활성 owner 1(editor 비활성 1), 공지 2·공개 Q&A 3(모두 기본 문구), 참가자·조·비공개 문의 0, 작업 이력 15, 공개 스위치 OFF. main 병합 직전 운영 DB 점검에서 추가 테스트 데이터 없음 확인. 대상 행은 같은 백업 폴더에 따로 저장.
- **복구 주의:** migration 20261224000000이 넣은 NOT VALID 제약 2개(학부 없는 이전 조, 학부 없는 참가 확정자 금지) 때문에, 이전 데이터를 다시 넣을 때는 백업의 schema 덤프로 구조를 만들고 데이터 적재 동안 이 2개 제약을 잠시 내렸다가 `NOT VALID`로 다시 거는 순서가 필요하다(로컬에서 복구 시험 완료: 모든 행 수 일치).

### 1-2-1. 추가 기능 테스트 데이터 정리(세부)
| 대상 | 정리 방법 |
|---|---|
| 학부별 조 편성 상태(`saeteo_division_group_state`) | 테스트 참가자·조 삭제 후 각 학부 "유효한 조 편성 없음" 확인(행 자체는 학부당 1개라 유지) |
| Google Forms 연결(`saeteo_google_form_config`) | 테스트 폼이었다면 관리 페이지 "연결 해제" 후 실제 폼으로 다시 연결 |
| 조원 인증용 Auth 계정(`app_metadata.saeteo_participant=true`) | 테스트 이메일 계정만 대시보드 Authentication에서 확인 후 **별도 승인** 받아 삭제(운영진 계정 건드리지 않음) |
| 이메일 해시·동의 값 | 테스트 참가자 삭제 시 함께 삭제됨 |
| 조원 명단 공개 스위치 | OFF 확인 |

## 2. 운영용 설정 (오픈 직전, 순서대로)
1. Cloudflare Turnstile 위젯 hostname에서 `localhost` 제거(`coloryourku.github.io`만).
2. Edge Function secrets: `ALLOWED_ORIGINS=https://coloryourku.github.io`, `TURNSTILE_ALLOWED_HOSTNAMES=coloryourku.github.io`. HMAC 키는 유지(바꾸면 기존 문의 접수번호로 답변 확인 불가).
3. Auth URL: Site URL `https://coloryourku.github.io/admin.html`, Redirect URLs에서 `localhost` 제거. 초대·재설정 메일 링크가 운영 주소로 오는지 확인.
4. 메일: **2026-12-24 정식 오픈에서는 보류**(SMTP 미설정, 조원 명단 기능 `memberRoster: false`로 숨김, 초대·재설정 메일 제한은 ADMIN-MANUAL 1.1). 나중에 진행 시 — Gmail SMTP 사용 승인됨(무료, 2026-12-24). 행사용 Gmail 앱 비밀번호를 대시보드 SMTP에만 입력(README "같은 조 조원 보기" 절). 메일 발송 한도 상향, OTP 600초·6자리, Magic Link 템플릿을 `supabase/templates/participant_otp.html`로. 공개 가입은 OFF 유지. **유료 서비스 가입 금지.**
5. `docs/config.js` production 프로필에 공개값 3개(Project URL, publishable key, Turnstile site key) 입력하는 PR. 같은 PR에서 staging 프로필 값을 비운다(localhost 테스트 종료).
6. `docs/admin.html` CSP의 `http://127.0.0.1:54321`(로컬 개발용)은 남겨도 운영에 영향 없음. 제거하면 로컬 개발 시 관리 페이지가 막히므로 유지하고 기록만 남긴다.
7. GitHub: branch protection(main, 필수 체크 `frontend-preflight`·`local-db-regression`), secret scanning·push protection, Pages `main:/docs`. (2026-12-24 확인: main **보호 미설정** — 병합 전에 설정 권장)
8. 운영진 사용법: `ADMIN-MANUAL.md`.

## 3. 오픈 순서와 확인
1. 위 2번 설정 → PR #1(+ config PR) 리뷰·CI 통과 → **승인 후** main 병합 → Pages 반영.
2. `https://coloryourku.github.io/`·`/admin.html` 접속, 공지·FAQ 표시, owner 로그인+OTP.
3. 실제 명단 CSV 등록(관리 페이지) → 신청 조회 토글 ON → 본인 정보로 1회 조회 확인.
4. 문제 시: 공개 설정에서 토글 즉시 OFF. 프론트 롤백은 `git revert`(데이터는 되돌아가지 않음, DB는 forward fix).

## 4. localhost 테스트 설정 제거 체크리스트
- [ ] Turnstile 위젯 hostname `localhost` 제거
- [ ] `ALLOWED_ORIGINS`, `TURNSTILE_ALLOWED_HOSTNAMES`에서 localhost 제거
- [ ] Auth Site URL·Redirect URLs에서 localhost 제거
- [ ] `docs/config.js` staging 프로필 값 비우기(PR)
- [ ] 로컬 개발은 계속 `127.0.0.1`(로컬 Supabase + Turnstile 테스트 키)로만
