# ColorYourKU 운영 전환 계획 (테스트 → 정식 운영)

개인정보·비밀값 없음. 실제 값(키·이메일·비밀번호)은 이 문서에 적지 않는다.
각 단계의 **원격 변경·데이터 삭제·main 병합·배포는 실행 전에 담당자 승인**을 받는다.

## 0. 현재 구성 (2026-12-24 기준)
- Supabase 프로젝트 1개(`coloryourku-production`)를 테스트와 운영에 함께 쓴다(별도 staging 없음).
- `docs/config.js`: `localhost` → 이 프로젝트(staging 프로필), `coloryourku.github.io` → **비어 있음**(정식 사이트는 아직 "준비 중").
- Edge Functions 4개 배포됨. 공개 토글 3개 OFF.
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

## 2. 운영용 설정 (오픈 직전, 순서대로)
1. Cloudflare Turnstile 위젯 hostname에서 `localhost` 제거(`coloryourku.github.io`만).
2. Edge Function secrets: `ALLOWED_ORIGINS=https://coloryourku.github.io`, `TURNSTILE_ALLOWED_HOSTNAMES=coloryourku.github.io`. HMAC 키는 유지(바꾸면 기존 문의 접수번호로 답변 확인 불가).
3. Auth URL: Site URL `https://coloryourku.github.io/admin.html`, Redirect URLs에서 `localhost` 제거. 초대·재설정 메일 링크가 운영 주소로 오는지 확인.
4. 메일: Supabase 기본 메일 서버는 시간당 약 2통(초대·재설정 합산), 같은 주소 60초 간격 제한. 운영진을 여러 명 초대하려면 사용자 지정 SMTP가 필요할 수 있음(**외부 서비스 가입은 별도 승인, 유료 가입 금지**).
5. `docs/config.js` production 프로필에 공개값 3개(Project URL, publishable key, Turnstile site key) 입력하는 PR. 같은 PR에서 staging 프로필 값을 비운다(localhost 테스트 종료).
6. `docs/admin.html` CSP의 `http://127.0.0.1:54321`(로컬 개발용)은 남겨도 운영에 영향 없음. 제거하면 로컬 개발 시 관리 페이지가 막히므로 유지하고 기록만 남긴다.
7. GitHub: branch protection(main, 필수 체크 `frontend-preflight`·`local-db-regression`), secret scanning·push protection, Pages `main:/docs`.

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
