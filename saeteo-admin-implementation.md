# ColorYourKU 2027 — 배포 및 관리자 페이지 구축·지속 개발·오류 예방 명세 v3
대상 원본: `2027-saeteo-invitation-v3-5.html`  
동반 파일: `saeteo-admin-schema.sql` (v3, 신규 Supabase 프로젝트용)  
목표: 최초 구축 후 Claude를 켜거나 HTML을 고치지 않아도 운영진이 직접 공지·FAQ·Q&A·신청 명단·조 편성을 관리할 수 있게 한다.

## 0. 현재 상태와 반드시 유지할 조건
- 현재 GitHub 저장소/Pages 배포와 Supabase 연결은 아직 하지 않은 상태다. 새내기용 단일 HTML(초대장과 안내 화면)이 존재한다. 원본을 직접 읽고 시작한다.
- 기존 원본 로고, 내장 폰트, Color Your KU 디자인, 초대장 열기/저장, 화면 전환·뒤로 가기, 일정·준비물·체크리스트를 유지한다. React로 다시 만들거나 프레임워크 전환을 강요하지 않는다.
- **참가자의 개별 조회코드는 사용하지 않는다.** 기존 조회 화면의 이름 + 전화번호 뒷자리 4개 입력 구조 유지. 개인 조회코드 생성·입력·배부·재발급 기능 전부 제거.
- **조 편성은 개별 배정이 아니라 확정 참가자 전체 CSV 일괄 반영**이 기본. 검수 → 업로드 → 미리보기 → 전체 저장 → 발표를 분리한다.
- FAQ·공개 Q&A 및 공지는 DB 발행 데이터만 표시. 방문자는 익명 문의 가능. Q&A 비공개 답변 확인에 사용하는 문의 접수번호는 참가자 조회코드와 다른 기능이며, 별도 익명 문의를 식별하기 위해 유지한다.
- 이름+뒷자리 방식은 강한 본인 인증이 아니므로 신청 상태와 조명 이상의 개인 정보를 공개하지 않는다. 실제 운영 전 운영진의 위험 승인, 개인정보 안내 및 필요 최소화 검토, 기관 승인, 보존·파기 계획 필요. 민감한 정보 확인이 필요해지면 더 강한 인증을 별도로 제안한다.
- 지금은 신규 구축 명세/SQL 스키마이지 실제 관리자 UI나 Edge Function을 설치한 결과가 아니다. 개발/테스트 환경에서 먼저 실행한다. 아직 v1/v2 SQL이 미실행이라는 전제다. 이전 SQL이나 다른 테이블을 이미 실행한 프로젝트가 있다면 덮어쓰거나 삭제하지 말고 별도 변경 migration을 작성한다.

## 1. 배포 주소 및 작업 순서

### STEP 1. GitHub 조직·저장소 생성 (사용자가 직접 실행)
권장: 학생회 인수인계를 위해 전용 GitHub 조직명 `coloryourku`를 등록할 수 있는지 확인한다. 조직명이 비어 있다면 생성 후 owner/관리자를 최소 2명으로 지정한다. 정확한 대소문자 표기는 브랜드명 **ColorYourKU**, 실제 DNS와 저장소는 소문자 권장.
- 전용 조직이 가능하면: 조직 `coloryourku`의 저장소 `coloryourku.github.io` → 예상 사이트 주소 `https://coloryourku.github.io/`.
- 전용 조직명이 이미 사용 중이면: 기존 사용자 또는 학생회 조직 계정에 저장소 `coloryourku` → `https://<GitHub계정명>.github.io/coloryourku/`.
- GitHub Free로 Pages를 운영하는 경우 일반적으로 public repository가 필요하다. 실제 개인정보, 참가자 명단, 환경변수, Supabase secret/service role 키, 질문 원문, 로그인 자격증명, 운영용 CSV 등은 절대로 commit하지 않는다.
- 실제 조직 계정명 확보 여부/도메인 등록 가능 여부는 아직 확인되지 않았다. 임의로 가입하거나 구매하지 않는다.

### STEP 2. 원본 HTML을 안전하게 배포
권장 폴더 구조:
```text
coloryourku.github.io/       # 또는 coloryourku/
  docs/                     # GitHub Pages 공개 폴더
    index.html              # 원본 HTML 복사·이름 변경 (디자인 유지)
    admin.html              # STEP 4에서 신규 제작
    public-api.js
    admin.js
    admin.css
    config.js               # 공개 URL과 publishable key만
  supabase/
    migrations/
      <timestamp>_saeteo_admin.sql
    functions/
      _shared/
      participant-lookup/
      qna-submit/
      qna-result/
      saeteo-admin/
    tests/database/saeteo-admin-regression.test.sql
    config.toml
  scripts/coloryourku_preflight.py
  .github/workflows/coloryourku-ci.yml
  CLAUDE.md
  saeteo-admin-implementation.md
  .gitignore
  .env.example              # 비밀 값 없는 변수명만
  README.md
```
지금은 docs/index.html만으로 배포 가능. 원본 2027-saeteo-invitation-v3-5.html은 로컬 백업하고 docs/index.html로 복사. 아직 연결되지 않은 조회 버튼은 준비 중 표시를 유지한다.
1. GitHub → 저장소 New repository(조직/계정 선택) → 이름 지정 → Create.
2. docs/index.html을 업로드하고 commit. docs 아래 index.html이 있어야 한다.
3. Settings → Pages → Build and deployment → Deploy from a branch → main / /docs → Save.
4. 배포 완료 후 Pages 화면에 표시된 실제 주소에 접속. 편지 열기, 각 메뉴, 뒤로가기, 모바일, 이미지 저장 테스트. 비공개 조회 기능은 OFF 유지.
5. 관리자 주소도 프로젝트 루트에 대한 상대경로 `./admin.html`을 사용. 사용자/조직 사이트와 하위 경로 프로젝트 사이트 둘 다 렌더되도록 자산/JS/링크 경로를 상대경로로 작성한다. `/admin.html` 같이 루트 절대경로로 고정하지 않는다.
6. API 및 관리자 URL은 확인된 실제 Pages 주소에 맞춰 설정한다. GitHub Pages는 정적 호스팅이라 서버 코드를 자체 실행하지 않는다. Supabase Edge Functions에 서버 로직을 배포한다.

별도 도메인(선택): `coloryourku.kr`, `coloryourku.com` 등의 보유/구매 가능 여부 확인 및 승인 → GitHub 계정/조직에서 도메인 소유권 검증 → Pages Settings Custom domain added → 등록기관 DNS 설정(공식 문서의 현재 A/AAAA/ALIAS 또는 하위 도메인 CNAME) → HTTPS 확인/Enforce HTTPS. 실제 소유 및 구매 전 CNAME 파일이나 DNS를 만들지 않는다. 무료 GitHub Pages URL로 먼저 운영하고 필요 시 전환 가능. Custom domain 변경 후 Supabase Auth redirect/CORS도 같이 수정한다.

### STEP 3. Supabase 신규 프로젝트 생성 (사용자가 직접 실행)
1. Supabase Dashboard에서 승인된 학교/행사 프로젝트 생성. 실제 데이터 이전에 테스트 프로젝트/환경에서 합성 데이터 테스트 권장.
2. SQL Editor의 전체 초기 SQL 수동 실행 대신 Git migration을 단일 원본으로 사용한다. 아래 STEP 3A로 신규 migration을 만들고 local 테스트 후 승인된 staging/운영 DB에 한 번씩 push한다. 이름 충돌/이력 불일치는 중단하고 원인 확인; drop/reset/기존 파일 수정으로 해결하지 않는다.
3. Auth에서 공개 회원가입 비활성화. 첫 관리자 이메일 초대/생성 → Auth User UUID 확인 → SQL 마지막의 owner 등록 예시에서 실제 UUID/표시명만 대체해 실행.
4. 관리자 MFA(TOTP) 설정 및 로그인 확인. 관리 페이지 데이터는 활성 운영진이고 aal2인 경우에만 서버가 처리.
5. Project URL 및 publishable key만 정적 사이트 config.js에 입력. Supabase secret/service_role key, DB password 및 CAPTCHA 비밀키는 서버 secrets로만 등록. 사용자에게 채팅에 비밀값을 붙여넣도록 요구하지 않는다.
6. Supabase Auth 사이트 URL 및 승인된 redirect URL을 실제 Pages 주소에 맞게 설정한다. 루트/프로젝트 하위 경로 및 관리자 로그인/비밀번호 복구 동작 고려.
7. 배포 초기 토글은 신청조회/조조회/Q&A 제출 모두 OFF.

### STEP 4. 관리자 UI + Edge Functions 구현
Claude가 docs/admin.html, admin.js, admin.css와 함수 4개/공통 코드/RPC 및 테스트를 작성. Supabase CLI 로그인/프로젝트 선택/link 및 배포는 실제 대상 ID 확인·사용자 승인 후 진행한다. 최초 배포할 때 Supabase 공식 문서 및 설치 버전의 명령을 확인하고 현재 연동 설정을 설명한다.
- DB migration은 동반 SQL v3를 기준으로 한다. SQL Editor에서 이전 SQL 실행한 경우 중복 적용 금지. 실제 schema와 timestamp 이력을 비교하고 승인 후 별도 migration/이력 조정. 이미 적용한 migration 파일 덮어쓰기 금지.
- 관리자 action의 모든 쓰기는 DB 트랜잭션/감사로그 구현. 단순히 브라우저 localStorage에 저장하는 데모는 불가.
- 코드 저장/Pages 재배포까지 한 번 구축한 후 데이터 수정에는 GitHub commit이나 Claude 재실행이 필요 없어야 한다.

### STEP 5. 기존 새내기용 HTML 연결
원본의 SAETEO 정적 공지/FAQ와 빈 LOOKUP_API 연결 부분만 실제 DB 데이터/API로 교체한다. 기존 전체 디자인·초대장 동작 유지. 이름과 전화번호 뒷자리 입력칸만 유지하며 참가자용 조회코드 칸을 추가하지 않는다.

### STEP 6. 테스트 → 운영 오픈
테스트 DB의 가상 명단으로 공개/비공개 권한·동명이인·CSV 전량 반영·공지/Q&A·모바일 검수. 테스트 완료 후 실제 승인된 운영 환경만 연결, 계정 설정·개인정보 취급 공지·보존기간·명단 업로드 방법 안내. 처음부터 개인정보를 공개 저장소에 올리지 않는다.
실제 운영 순서: 신청 명단 업로드 → 참가 상태 확정 → 신청 조회 오픈 → 확정자 조 배정 CSV 작성 → 미리보기/전체 반영 → 전체 발표 → 필요 시 Q&A 접수 오픈.
관리자 매뉴얼·복구 절차·인수인계 체크리스트를 README에 남긴다.

## 2. 기존 HTML 연결 지점 (원본 분석 기준)
| 현 구현 | 신규 구현 |
| --- | --- |
| `SAETEO.homeNotices` / `SAETEO.faqNotices` | Supabase 발행 공지·홈 요약 연동 |
| `SAETEO.faq` | Supabase 발행 FAQ 및 공개 Q&A |
| `#home-notices` / `#faq` | 기존 DOM과 색상/폰트를 유지해 실제 데이터 렌더 |
| `.p-lookup form[data-mode="lookup"]` | 기존 name/phone으로 신청 상태 요청 |
| `.p-group form[data-mode="group"]` | 기존 name/phone으로 본인과 일치하는 조명 요청 |
| `LOOKUP_API = ''` | 참가 조회 Edge Function URL과 봇 방지 토큰 처리 |
| JS 9번 섹션 fetch 및 `msg/res` | 기존 결과 `items` 렌더를 유지하고 서버 검증·오류·로딩 연결 |
| JS 7/10 화면전환/초기 해시 처리 | 보존 |
기존 사이트가 `text/plain;charset=utf-8`로 Apps Script를 호출하려던 구조였으므로 새 함수에 맞춰 POST JSON/CORS/보안 헤더로 바꾼다. 이전 placeholder 주소는 더 이상 사용하지 않는다. 공개 데이터 연결 실패 시 오래된 정적 공지를 되살리지 말고 네트워크 오류 및 재시도 표시. API 미구성 개발 미리보기에서는 원본 텍스트를 유지 가능.

## 3. 데이터베이스 (동반 SQL v3)
| 테이블 | 역할 | 공개 접근 |
| --- | --- | --- |
| saeteo_admins | Auth 관리자 ID, owner/editor, 활성 여부 | 없음 |
| saeteo_settings | 신청/조/Q&A 토글, 조 배치 revision·시각 | 읽기 |
| saeteo_notices | 제목·본문·홈 요약·고정·발행 | 발행된 행만 SELECT |
| saeteo_public_qa | FAQ/공개 Q&A, 질문·답변·분류·정렬·발행 | 발행된 행만 SELECT |
| saeteo_groups | 조 코드·조명·선택 안내 | 없음 |
| saeteo_participants | 원본 신청 ID, 이름, 전화번호 끝 4자리, 학부, 신청 상태, 조 ID | 없음 |
| saeteo_qna_private | 익명 문의 원문, 접수번호 해시, 운영진 답변, 상태, 공개글 참조 | 없음 |
| saeteo_admin_audit | 작업 종류·관리자 UUID·대상 UUID·건수·시각 | 없음 |
| saeteo_rate_limits | 해시된 버킷별 조회/접수 카운터 | 없음 |

신청 상태: pending(접수), confirmed(참가 확정), cancelled(취소). 조는 확정자만 배정. 문의: pending/answered/closed.
- auth.users 1:1 saeteo_admins / groups 1:N participants / private_qna 선택적 1:1 public_qa.
- 개인 조회코드 컬럼 없음. 동일 이름+끝 4자리 조합은 유일성 제약을 걸지 않는다(실제 동명이인 존재 가능). 참가자 조회는 DB의 saeteo_lookup_participant 서버 전용 함수가 정확히 한 명이 일치할 때 최소 결과만 반환. 이름은 trim + NFC 규칙을 DB와 서버 양쪽에서 유지한다.
- 관리자 수정 대상 공지/공개 FAQ/신청 명단/비공개 Q&A에 row_version 추가. DB 트리거로 수정마다 증가, 관리자 API가 예상 버전과 일치하는 행만 수정한다.
- SQL에는 기존 정적 HTML의 공지 2개와 FAQ 3개만 seed. 모든 기능 토글 OFF. 실제 사람/조/문의 데이터 없음.
- 조 편성은 revision/최신 반영 시각으로 스냅샷 일관성 관리. roster insert/delete/신청 ID·상태 수정 시 트리거가 조 발표를 자동 닫고 기존 스냅샷을 무효화한다. 실제 이름/뒷자리/학과 단순 교정(상태와 ID는 건드리지 않음)은 재배정 불필요.

## 4. 관리자 화면
브라우저에서 상대주소 ./admin.html로 접속 → 로그인: Supabase Auth 이메일/비밀번호 + TOTP MFA → 관리 화면. 별도 주소라는 이유로 안전하다고 가정하면 안 된다. 서버가 인증·MFA·활성 허용 목록·역할 확인.
- owner: 운영진 계정 활성·권한 변경, 전체 공개 토글, 명단 내보내기 승인, 모든 편집.
- editor: 공지/FAQ/Q&A 편집·발행, 참가자 등록·수정·취소, 조 편성 CSV 검토·일괄 적용. 전체 발표/개인 정보 반출/계정 권한 변경 제한.
- 마지막 활성 owner 비활성화/권한 강등 금지. 실제 Auth 계정은 운영진 직접 초대/생성.
- 대시보드: DB 집계로 신청 접수자·확정자·미배정 확정자·미답변 문의 수.

### 4.1 공지사항 및 FAQ
공지 목록 → 새 작성(제목, 본문, 홈 요약) → 홈 노출·상단 고정 선택 → 초안 저장/발행. 수정·발행 해제·예약 발행, 삭제 확인. FAQ는 질문·답변·분류·순서·발행 상태 관리. 공지 홈에는 show_home=true 및 발행 상태만, 상세는 발행된 전체 공지. 공개 FAQ/Q&A는 kind별 구분. 관리자 저장·발행 후 공개 화면 재조회 시 반영되며 코드 재배포 필요 없음.

### 4.2 Q&A
- FAQ 상세화면에서 '질문하기' 추가. 익명 분류·질문 내용, 입력 길이 제한 및 개인정보 기재 금지 안내, 봇 방지 확인. 무조건 비공개 접수.
- 질문자는 익명 문의 접수번호(랜덤 16바이트 base64url, 원문은 접수 직후 단 한 번 복사 가능)로 자신의 질문/답변만 확인. **이 접수번호는 참가자 조회에 사용되지 않으며 일괄 발급·배부하지 않는다.** 개인정보를 요구하지 않는 익명 문의 답변을 위한 별도 기능. 잃어버리면 확인 불가, 새 문의로 안내.
- 운영진: 미답변 목록 열기 → 답변 작성 → 저장·답변 완료. 종료도 가능. 개인 답변은 공개되지 않음.
- 다른 학생도 볼 만한 질문은 운영진이 별도 공개용 문구로 정리·개인정보 제거 확인 → 공개 Q&A 발행. 접수 원문·내부 담당·접수번호 자동 공개 금지. 
- 문의 접수 마감 이후에도 기존 접수번호 답변 확인은 가능하게 한다.

### 4.3 신청 명단
- 개별 추가: 신청 ID(원본 폼의 안정적인 ID 또는 서버가 manual-UUID 발급), 이름, 전화번호 뒷자리 4개 문자열, 학과, 신청 상태. 전체 전화번호/생년월일/주소는 이 DB에 저장하지 않는다.
- 일괄 추가: 구글 폼/엑셀의 명단을 CSV UTF-8로 만들거나 xlsx를 관리자 브라우저에서 필요한 열만 추출하여 CSV로 정규화. 업로드 → 열 매핑 → 미리보기(유효/오류/중복) → 저장. 실제 파일 원문은 GitHub·로그·저장소에 올리지 않는다.
- 필수 열: application_ref,name,phone_last4,department,application_status. 상태가 없는 경우 pending으로 명시. 확정은 운영진이 결정. 동명이인 이름+뒷자리로 자동 병합 금지. 동일 ID는 미리 차이를 표시·승인한 뒤 수정. 취소·상태 변경은 의도적으로 반영.
- 원본 전체 연락처가 있으면 브라우저에서 마지막 네 자리만 추출/검토하고 서버에는 뒷자리만 전송. 0으로 시작하는 값은 문자열 유지, 숫자 자동 변환을 경고. 누락 0을 추측하지 않는다.
- 검색/필터/페이지네이션, 개별 수정·취소. 취소 또는 미확정 전환은 group_id=null과 상태 변경을 반드시 같은 transaction에서 처리한다. 참가자 ID 및 상태가 변경되거나 추가/삭제되면 기존 조 편성 공개가 자동 종료되고 새 전체 조 편성 업로드 필요. 명단 등록/확정 완료 후 조 배정 작업을 시작.
- CSV 배치 최대 200행/신청 가져오기. DB 단일 transaction, 중복/충돌/오류 시 전체 롤백. 원본 ID 없는 파일에 자동 upsert 하지 않는다.
예시(합성 데이터, 운영 seed 금지):
```csv
application_ref,name,phone_last4,department,application_status
DEMO-001,예시학생,0421,예시학과,confirmed
DEMO-002,예시학생2,1234,예시학과,confirmed
```

### 4.4 조 편성: 전체 일괄 반영 (필수)
개별적으로 학생 하나씩 배정하는 화면을 만들 필요 없음.
1. 명단 상태를 참가 확정(confirmed)으로 검수 완료.
2. 관리자 페이지의 '조 편성 양식 다운로드'는 확정 참가자의 안정적인 application_ref와 사람이 식별할 최소 필요 열(이름, 학과; 필요 시 뒷자리)을 제공. 개인 정보 포함 반출은 owner만 승인 후 가능. CSV에 group_code,group_name 빈 열 추가.
3. 엑셀에서 확정자 **전체**에게 조 코드와 조명(예: G01/1조)을 채운 뒤 CSV UTF-8 저장. 저장 시 제출할 서버 데이터는 application_ref,group_code,group_name 세 열만 보낸다.
4. '조 편성 일괄 업로드' 버튼 → CSV 파싱/미리보기. 현재 확정자 기준 전체 행 수, 누락, 중복 ID, 존재하지 않는 신청 ID, 미확정/취소 신청자 포함, 같은 조 코드에 서로 다른 조명, 빈 조명 검증. 오류가 하나라도 있으면 CSV 수정 전 반영 불가.
5. 미리보기의 group_revision과 최종 서버 검증된 rows를 함께 제출. 사용자가 **이전 전체 조 편성을 교체**하는 작업임을 확인하고 확정.
6. 서버가 `saeteo_apply_group_batch(p_rows,p_actor,p_expected_revision)` 호출. service_role 전용 RPC가 확정 참가자 전원을 정확히 한 번 포함했는지 재검증, 조명 등록/수정, 이전 조 배정 전체 삭제(미배정 상태로 변경) 후 새 배정 전체 반영, audit 저장 및 revision 변경, 전체 조회 OFF. 하나라도 실패하면 이전 배정 그대로 유지. 최대 2,000행을 하나의 transaction으로 처리, 배치 분할 금지.
7. 결과 화면에서 조별 인원 수·전체 확정 인원·미배정 0명 확인. 조회 기능은 자동 공개되지 않음.
8. owner '조 편성 전체 발표' 클릭 → `saeteo_set_group_publication(true,p_actor,p_expected_revision)` 호출. 최신 batch와 전원 배정 여부 재확인 후 한꺼번에 오픈. 발표 취소는 false 호출. 조별 발표 토글은 제거.
9. 수정할 때는 전체 확정자 CSV를 다시 업로드. 이전 발표는 닫히고 검수 뒤 재발표. DB 속 group_id를 개별 direct update 하지 않음.
CSV 예시:
```csv
application_ref,group_code,group_name
DEMO-001,G01,1조
DEMO-002,G02,2조
```
학과/이름만으로 자동 매칭하지 않는다. 운영진이 표시 명단으로 확인하되 ID 열로 연결. 조 정보는 참가자에게 조명만 노출. 다른 참가자 명단, 연락처, 내부 조 배정 자료·안내 메모는 공개 API로 보내지 않는다.
이 기능은 SQL에 실제 RPC 정의와 트리거가 포함되어 있다. UI·CSV 파서·미리보기·auth/HTTP 연결은 Claude가 구현해야 한다.

## 5. 조회 및 관리자 API 계약
모든 개인정보·문의 호출은 POST JSON over HTTPS. 서버에서 body 길이·입력 타입·길이·허용값 검증. 브라우저와 Gateway/Auth 설정의 CORS에 실제 서비스 origin만 허용하고 OPTIONS 처리. CORS는 접근 권한/봇 방지를 대체하지 않는다. 민감 조회의 응답 `Cache-Control: no-store`. 이름·뒷자리·접수번호는 URL, 로그, 분석 서비스, localStorage로 남기지 않는다.

### 5.1 participant-lookup (공개 POST)
```json
{"mode":"lookup","name":"예시학생","phone":"0421","captcha_token":"<서버 검증용 봇 방지 토큰>"}
```
사용자 입력은 이름과 전화번호 뒷자리로만 구성한다. CAPTCHA는 봇 차단 수단이므로 개인 조회코드/회원가입 입력을 추가하는 것이 아님. 보이지 않는 방식이 가능할 때 사용하고 위험 요청 시 챌린지. 
- mode는 lookup/group만 허용. 이름 trim/NFC(등록/조회 양쪽 동일), phone은 정확한 문자열 네 자리. SQL 매개화된 exact match, 자동완성/부분검색 없음. 토글 OFF일 때 DB 개인 조회하지 않고 준비 중 표시.
- CAPTCHA(test/production) 서버 검증, rate limit 적용. Edge가 CAPTCHA 및 요청 제한부터 검증한 뒤 서버 전용 saeteo_lookup_participant(p_mode,p_name,p_phone) RPC 호출. RPC는 이름+phone 정확히 일치하는 행을 최대 2개까지만 확인하고 단일 snapshot으로 공개 상태를 검증한다. 일치 0행 또는 2행 이상이면 동일 응답; 중복자가 있을 때 임의 1명 반환 금지. 운영진 직접 문의 방법 안내. '이름만 맞음', 특정 사용자가 존재함, 여러 명 일치함 등 힌트 금지.
- lookup: 단일 일치 시 신청 상태 1개(접수/참가 확정/취소). 이름, 학과, 연락처, 원본 ID, 결제, 개인 메모 등 반환 금지.
- group: 단일 일치 + confirmed + 전체 발표 ON + 최신 배치 유효 + 소속 조가 있을 때 조명 1개. SQL v3의 saeteo_lookup_participant가 모든 조건을 동일 statement snapshot에서 읽으므로 개별 SELECT 조합으로 교체하지 않는다. 취소/미배정 등은 구체 개인정보 상태를 별도로 누설하지 않음. 
```json
{"ok":true,"items":[["신청 상태","참가 확정"]]}
```
```json
{"ok":true,"items":[["조","1조"]]}
```
```json
{"ok":false,"error":"조회할 수 없습니다. 입력 정보를 확인하거나 운영진에게 문의해 주세요."}
```
동일 input과 비일치/중복은 응답 형태와 상태 코드를 같게 함. Rate limit 및 전체 토글 OFF는 공통 차단/준비 중 메시지. 원본 서버/SQL 오류나 내부 ID, 일치 건수 노출 금지.
**중요:** CAPTCHA/요청 제한으로 추측을 줄이지만 이름+뒷자리 자체의 약한 인증 위험이 없어지지는 않는다. 행사 정보가 민감하거나 운영진 검토에서 부적절하다고 판단되면 이 조회 기능을 켜지 않고 다른 확인 수단을 마련한다.

### 5.2 qna-submit / qna-result (공개 POST)
submit: category, question, captcha_token. 기능 토글, CAPTCHA, rate limit, 길이, 허용 분류 검사 → random 16byte base64url 접수번호 생성 → 서버 secret `QNA_HMAC_KEY`를 이용해 HMAC-SHA256("qna:"+ticket) hex를 저장. 원본은 사용자에게 1회만.
```json
{"ok":true,"ticket_code":"<익명 문의 접수번호>"}
```
result: ticket_code 및 captcha_token으로 검증, rate limit, 해시 단건 lookup. 자신의 question/answer/status/answered_at만 반환. 잘못된 번호는 동일 오류. 이것은 참가자 개인 조회 인증과 별개.
```json
{"ok":true,"status":"answered","question":"질문 내용","answer":"운영진 답변"}
```

### 5.3 saeteo-admin (로그인 운영진 POST)
Supabase Auth access token Authorization: Bearer <user JWT> header, publishable key in apikey header (not Bearer). Public functions with no user JWT need explicit gateway function auth configuration allowing public invocation plus mandatory handler validation; admin endpoint verifies user Auth JWT, not an arbitrary apikey. 서버에서 서명/만료와 사용자 확인, aal2, active 관리자 및 role 검사. 서버가 actor UUID를 결정. 서비스 키는 서버에서만 사용.
| action | 하는 일 | 권한 |
| --- | --- | --- |
| dashboard.get | 집계 | owner/editor |
| notices.list/save/publish/unpublish/delete | 공지 관리 | owner/editor |
| publicQa.list/save/publish/unpublish/delete | FAQ·공개 Q&A | owner/editor |
| questions.list/answer/close/publishPublic | 익명 개인 문의 | owner/editor |
| participants.list/save/cancel | 신청 명단 | owner/editor |
| participants.importPreview/importCommit | 신청 CSV 검토/등록 | owner/editor |
| participants.assignmentTemplate/export | 조 편성용 명단 다운로드/필요 최소 데이터 반출 | owner |
| groups.summary/importPreview | 조 편성 요약/CSV 미리보기 및 revision | owner/editor |
| groups.applyBatch | 전체 CSV 일괄 교체 RPC | owner/editor |
| groups.publishAll/hideAll | 전체 발표 RPC | owner |
| settings.get | 현재 공개상태 조회 | owner/editor |
| settings.update | 신청 조회·질문 접수 ON/OFF만; 직접 group 토글 변경 금지 | owner |
| admins.list/save/disable | 기존 Auth 관리자 지정·변경 | owner |
| audit.list | 작업이력 | owner |

예시 group batch 요청:
```json
{"action":"groups.applyBatch","payload":{"expected_revision":2,"rows":[{"application_ref":"DEMO-001","group_code":"G01","group_name":"1조"}]}}
```
actor UUID는 payload에 넣지 않고 인증된 사용자로 서버가 지정한다. 위는 1명만 확정된 상황의 예시다. 실제 확정자 전원을 전달.
- 사용자 역할, 컬럼과 action allowlist, 최대 body size/pagination, CSV 정합성 재검증. DB 쓰기는 감사로그와 transaction으로 묶는다. SQL에 없는 mutation용 authenticated endpoint는 service_role 전용 RPC 등을 추가 작성. 개인 정보·접수번호 해시·비밀번호·token을 응답이나 audit에 노출하지 않는다.
- 수정 API는 id와 expected_row_version을 조건에 포함. UPDATE/DELETE 0행이면 HTTP 409 및 재조회/비교 요청. row_version을 클라이언트 변경값으로 받지 않는다. 최초 INSERT는 안정적인 ID와 유일성 제약, 중복 클릭 방지. 저장 응답 유실 시 조회 후 상태 확인; blind retry 금지.
- roster 재구축/발표와 동시 변경 시 SQL 잠금 순서(roster → groups → settings) 일관성 유지. 경합·stale_revision 발생하면 재미리보기. 개별 참가자 수정 시 변경된 열만 update하여 불필요한 조 스냅샷 무효화를 피할 것.
- server-only SQL RPC: saeteo_lookup_participant, `saeteo_apply_group_batch`, `saeteo_set_group_publication`, `saeteo_take_rate_limit`. 실제 Edge 함수 호출·권한 테스트. 그 외 관리자 업무의 필요한 비공개 RPC는 추가 migration으로 구현하고 PUBLIC/anon/authenticated 실행권한 회수.

## 6. 보안/공개 범위 필수 사항
- SQL의 모든 9개 테이블 RLS 적용, 공개 3개(saeteo_settings, saeteo_notices, saeteo_public_qa) SELECT만 허용. 일반 로그인 계정도 참가자/조/문의 원문/관리자 테이블 direct read/write 불가.
- 공개용 키(Project URL + publishable key)만 프런트에 노출 가능. service_role/secret key, DB 접속 정보, CAPTCHA secret은 서버에서만. 환경변수 .env 파일/CSV/xlsx/백업을 .gitignore에 넣고 실제 commit 이력까지 점검.
- 관리자 UI와 서버는 별개: 로그인 화면 우회, forged JWT, AAL1, 비관리자, 비활성 관리자는 무조건 서버에서 거부. 관리자 페이지에 표시되는 명단도 브라우저 캐시/로그/시크릿 유출 주의. XSS 방어, textContent 렌더. 사용자 HTML을 innerHTML에 넣지 않는다.
- RATE_LIMIT_HMAC_KEY, QNA_HMAC_KEY(독립 랜덤 32바이트 이상), CAPTCHA_SECRET, ALLOWED_ORIGINS를 Edge secrets로 설정. 참가자 개인 조회코드용 secret은 필요하지 않다.
- 공개 조회: DB-backed `saeteo_take_rate_limit` 활용. 신뢰 가능한 gateway IP 기반 HMAC + 입력 조합 HMAC(name/phone, mode 통합) + 전체 endpoint 제한. 예: IP 5회/분, 입력 조합 5회/10분, 전역 과부하 보호. 실패도 카운트. Q&A 접수/확인에도 별도 제한과 CAPTCHA. 공유 IP/정상 사용자 차단 오탐 테스트. 신뢰 가능한 IP를 판별할 수 없으면 위조 가능한 헤더를 믿지 말고 CAPTCHA/전역/입력 버킷을 강제. CAPTCHA나 제한 DB 장애 시 개인 조회 fail closed. hCaptcha/Turnstile 등 공급자는 사용자가 선택·승인; 실제 secret을 설정하기 전 공개 조회 기능 OFF.
- CSV 수식주입 방지, 입력 필터/정합성, SQL injection 방지. 업로드 크기 제한, 역할 확인, 변경 미리보기, 백업과 보존기간. 브라우저에서 공개되지 않는 운영용 데이터도 개인 정보에 해당하므로 행사 필요 범위만 수집/반출.
- 회피 불가능한 위험: 이름+4자리만으로 제3자가 추측하거나 아는 사람의 정보를 확인할 수 있다. 공개 결과는 신청 상태/조명만, 전체 학생 명단이나 개인 정보 없음. 동명이인 일치 시 조회 거부. 운영진이 결과 공개 범위와 낮은 인증 수준을 승인하지 않으면 조회 OFF 유지. 특히 건강/결제/연락처/주소 등은 이 방식으로 절대 조회 제공하지 않음.
- 참가자 정보·질문 원문은 수집 목적 및 보존 기한 완료 시 삭제, 백업/로그 보존도 확인. 법적 적합성/보안 인증을 보장하지 않음.

## 7. 홈페이지 관리자 변경 반영
공개 홈페이지는 로딩/오류/빈 상태 처리, 화면 진입·탭 복귀·새로고침 시 공개 콘텐츠 재조회. 화면이 활성화된 경우 30~60초 자동 갱신(또는 필요 시 Realtime 추가), 게시/삭제/발행 해제 즉시 API 쿼리에서 반영되며 새로 데이터 불러오는 시점에 화면도 갱신. 실시간 푸시를 구축하지 않았다면 보장하지 않는다. 
조회 결과는 화면 이탈/새 요청에 초기화. 브라우저 포커스·읽기 순서/ARIA status 유지. 실제 폼에 코드 입력 없는 것 확인. 기존 글꼴/로고/색상을 유지하고 관리자 UI는 단순 작업용 목록, 필터, 편집 폼, CSV 미리보기/저장 버튼 중심으로 디자인.

## 8. 정식 공개 전 테스트 체크리스트
- [ ] GitHub Pages: 실제 주소 루트/하위 경로에서 index.html 및 상대경로의 admin.html 접속. 원본 편지/뒤로 가기/이미지 저장/준비물 UI 정상.
- [ ] RLS: anon/일반 authenticated 계정으로 private tables SELECT 및 전체 DML/RPC 직접 실행 모두 거부. 발행된 공지/FAQ/Q&A만 보임. 삭제 및 발행 해제 반영.
- [ ] Auth: 비로그인/비관리자/비활성/만료·위조 JWT/AAL1 차단. owner/editor 권한 차이 확인.
- [ ] 신청 조회: 정확한 입력·잘못된 입력·동명이인 같은 뒷자리(동일 generic 오류)·선행 0·취소·준비 중·CAPTCHA 실패·요청 제한 테스트. 신청 상태만 응답.
- [ ] 조 편성: 미확정/취소자 포함·확정자 누락·중복 ID·없는 ID·조명 불일치·행 길이·stale_revision이면 전체 롤백. 정상 CSV는 전체 배정 교체. 이전 배정이 남지 않음. 직접 그룹 공개 토글 우회 금지.
- [ ] 조 공개: 업로드 후 자동 OFF. 전체 검수 후 owner 일괄 발표. 명단/신청 상태 변경 시 자동 OFF·새 배치 생성. 개인 조명만 응답.
- [ ] Q&A: 공개 여부와 비공개 접수 원문 분리. 접수번호 한 번 노출, 답변 단건 확인, 공개용 문구 별도 작성, 접수 마감 후 답변 확인 가능.
- [ ] 관리자: 미리보기에서 행 수/오류·저장 성공 정확. 익명 및 권한 부족 계정이 수정할 수 없음. audit에 원문·키 없음.
- [ ] 개인정보: GitHub commit, public 폴더, 네트워크 응답, 브라우저 저장소, URL, 로그/분석에 참가자 명단·문의 원문·키 미노출(관리자 권한 API의 필요한 데이터 및 해당 문의 확인 응답만 예외). 조회 cache-control no-store.
- [ ] 행사 종료 후 인수인계/계정 비활성/보존·파기 계획 및 테스트 완료/미완료 항목 기록.

## 9. Claude에게 요구할 산출물
1. 기존 HTML 기반 docs/index.html과 관리자 UI(admin.html/admin.js/admin.css) 및 연결 JS.
2. SQL v3와 필요한 추가 migrations 및 실제 4개 Edge Functions, secrets/환경변수 설정 예시.
3. GitHub Pages + Supabase 배포 절차, 상대경로 및 domain 설정, 관리자 계정 설정 과정.
4. 운영진이 바로 사용할 신청 명단 CSV 양식 및 조 편성 CSV 양식 다운로드 기능.
5. 공지/FAQ/Q&A/명단/조 편성 테스트 결과 및 실제 미검증 항목.
실제 서버 연결 없이 localStorage 데모만 만든 뒤 완료라 말하지 말 것. 실제 GitHub 조직·도메인 가용성, 실제 승인된 Supabase 프로젝트, 비밀키, 운영진 계정은 사용자에게 확인/설정을 요청한다. 참가자 명단과 조회 결과의 보안을 위해 보호되지 않은 개발 공개 사이트에 실제 자료를 올리지 않는다.

### 공식 참고
- GitHub Pages 시작 및 저장소: https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site
- Pages Quickstart: https://docs.github.com/en/pages/quickstart
- Custom domain: https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site
- Supabase 데이터 보안: https://supabase.com/docs/guides/database/secure-data
- Supabase RLS: https://supabase.com/docs/guides/database/postgres/row-level-security
- API keys: https://supabase.com/docs/guides/getting-started/api-keys
- Edge Functions: https://supabase.com/docs/guides/functions/auth

---

## v3 추가 A. 전달 파일과 검증 상태
| 파일 | 저장소의 배치 위치 |
| --- | --- |
| 원본 HTML | docs/index.html (기존 원본 보관) |
| saeteo-admin-schema.sql | supabase/migrations/<생성 timestamp>_saeteo_admin.sql (최초 1회) |
| saeteo-admin-implementation.md | 저장소 루트 |
| CLAUDE.md | 저장소 루트 (기존 파일 있으면 규칙 병합) |
| saeteo-admin-regression.test.sql | supabase/tests/database/saeteo-admin-regression.test.sql |
| coloryourku_preflight.py | scripts/coloryourku_preflight.py |
| coloryourku-ci.yml | .github/workflows/coloryourku-ci.yml (전체 구현 및 CLI 버전 등록 후) |

원본 HTML 1개와 인라인 JS 4개를 정적 검사했다. 중복 ID, 로컬 경로 누락, 대표 비밀키 패턴, JS 구문 오류는 발견되지 않았다. 정적 검사 범위일 뿐이며, 실제 PostgreSQL·Supabase·GitHub CI·브라우저/API 연동은 아직 검증되지 않았다. 아래에서 실제 테스트를 실행한 뒤 운영 오픈해야 한다.

## v3 추가 B. STEP 2A — Claude Code ↔ GitHub 연결 (macOS, 첫 1회)
아래 예시는 사용자 본인 맥 터미널에서 실행한다. GitHub 계정·조직·저장소를 먼저 확인한다. 조직명/저장소가 확보되지 않았다면 예시 주소는 실제 주소로 대체한다.
1. Homebrew가 설치되어 있는지 확인. 없는 경우 공식 Homebrew 안내로 설치한 뒤 PATH 확인. 
~~~bash
brew install git gh
brew install --cask claude-code
git --version
gh --version
claude --version
gh auth login
gh auth setup-git
gh auth status
~~~
GitHub.com → HTTPS → 브라우저 인증 선택, 키체인 등 자격증명 저장소 이용. 토큰을 채팅/명령 기록에 붙여넣지 않는다. Claude Code 계정과 GitHub 계정은 별도 로그인이다. 설치·인증 실패 시 공식 문서와 실제 오류 확인.
2. 실제 생성된 저장소 clone(이미 clone했다면 기존 repo 폴더 사용).
~~~bash
gh repo clone coloryourku/coloryourku.github.io
cd coloryourku.github.io
git status
git remote -v
git branch --show-current
~~~
3. 처음 로컬 저장소부터 파일 배치표대로 CLAUDE.md, 기존 HTML, 명세서 및 테스트를 놓고 .gitignore 설정. 최초 원본 HTML만 배포할 때 preflight.py --root . --bootstrap 으로 admin 미구축 상태 검사 후 승인된 초기 commit. 기존 파일/규칙이 있다면 병합. 
4. 이후 기능 개발은 main 직접 수정 대신 최신 clean branch에서 시작. 로컬 변경 남으면 git pull/stash/reset을 무작정 실행하지 않는다.
~~~bash
git switch main
git pull --ff-only
git switch -c feature/admin-supabase
claude
~~~
5. Claude Code 일반 권한 모드에서 실행. 승인 건너뛰기 플래그 금지. 첫 프롬프트: "CLAUDE.md와 명세 v3, SQL 및 테스트를 읽고 repo와 원본 HTML을 확인해. 먼저 작업 계획과 변경 파일, 미확정 사항을 설명하고 feature branch에서 구현해. 실제 검증 결과를 보고하고 원격 push/운영 DB 배포/PR merge는 승인받아 진행해." 
6. Claude Code가 repo 파일을 읽고 수정하고 이후 같은 위치에서 다시 실행하면 CLAUDE.md 규칙을 읽는다. CLI/웹 코딩 툴 혼용 시 branch와 로컬 변경 충돌 확인.
7. 변경 파일 및 실제 검증 결과를 사용자에게 보고한 뒤 명시 파일만 stage/commit/push. 예시는 실제 수정 파일에 맞춰 변경한다:
~~~bash
git status --short
git diff
git add docs/index.html docs/admin.html
git diff --cached
git commit -m "feat: connect saeteo admin"
git push -u origin feature/admin-supabase
gh pr create --base main --head feature/admin-supabase
~~~
추가 server/migration/test 파일은 내용·경로 확인 후 각각 stage. git add . 금지(실제 명단/secret 유출 방지).
8. PR에서 checks/변경 비교 확인 후 사용자 merge. main:/docs 변경은 Pages에 자동 배포. backend/DB 변경은 아래 별도 순서. GitHub branch protection: main PR 요구, frontend-preflight + local-db-regression 두 check, force push·삭제 차단, 가능 시 동료 운영진 승인 1명. 사용자 혼자일 경우 자기 승인 불가로 영구 차단되지 않게 다른 owner 확보 후 승인 제한 적용. 최초 CI가 실행되어 표시될 때 required check 지정. 조직 권한/plan에 따라 UI 확인.

## v3 추가 C. STEP 3A — Supabase CLI/migration 및 개발·운영 분리
1. 공식 Supabase CLI와 Docker 호환 런타임을 설치하고 실제 버전 고정. Mac은 Homebrew Supabase 공식 tap 사용 여부 공식 문서를 확인. 설치한 CLI 버전의 help 및 target 표시 우선. 
~~~bash
supabase --version
supabase init
supabase migration new saeteo_admin
# 생성한 supabase/migrations/<timestamp>_saeteo_admin.sql에 SQL v3 복사
supabase start
# 원격 link 전, 폐기 가능한 local DB에서만 실행
supabase db reset
supabase test db
~~~
db reset은 local 테스트 데이터도 삭제하므로 대상 확인. --linked/--remote/--db-url을 붙인 reset 명령 및 hosted db 테스트 금지. 회귀 SQL은 local empty DB 전용(실제 참가자/관리자가 없는 DB)이며 합성 데이터와 rollback 사용. 
2. staging 프로젝트 승인 후 Supabase Dashboard로 생성. Supabase CLI 로그인은 사용자 직접. ref 확인 후 link/이력 검사/dry-run.
~~~bash
supabase login
supabase link --project-ref <STAGING_PROJECT_REF>
supabase migration list
supabase db push --dry-run
# 대상과 migration 및 결과 확인 후 사용자 승인 시에만
supabase db push
~~~
꺾쇠는 실제 값으로 교체. 운영 ref로 재연결은 별도 승인. CLI 버전별 플래그와 대상 표시를 검토. --yes 자동 승인 금지. 이전 SQL Editor에서 수동 실행했으면 중복 적용하지 말고 실제 schema·이력 비교 후 forward migration 작성. migration repair는 스키마 일치 확인 및 사용자 승인 후 이력 조정에만 사용.
3. staging Edge Functions 먼저 배포/실제 HTTP·Auth·MFA·CAPTCHA·RLS·429·CSV 테스트. staging URL/key와 운영 URL/key 분리. 실제 개인정보 반입 금지.
4. 신규 운영 프로젝트는 승인된 대상에서 동일 migration/호환 API 배포 후 frontend PR merge. CI에는 production DB 암호, publish secret, remote link token, 실제 자료를 주지 않는다. 
5. 기능 변경 release 순서: staging에서 테스트 → 운영 DB 백업/복구 영향 확인 → 승인된 additive migration → 호환 Edge API → UI merge/Pages 배포 → smoke test. Breaking migration은 expand-migrate-contract 별도 계획. 기존 migration 파일을 수정하거나 기존 schema를 초기화하지 않는다.

## v3 추가 D. 발견한 오류·사전 예방 및 복구 표
| 실패 위험 | 예방/자동 점검 | 오류 시 |
| --- | --- | --- |
| Claude가 직접 main을 수정/배포 | CLAUDE.md, feature branch, PR, main 보호/CI | 승인 전 merge·배포 금지 |
| 계정 또는 remote 불일치 | gh auth status, remote, 승인 repo | 인증/URL 확인, token 채팅 금지 |
| 로컬 변경 덮어쓰기/non-fast-forward | clean status, pull --ff-only | 충돌 보고, force push/reset 금지 |
| 404/하위 경로 CSS·JS 누락 | main:/docs, index.html, 상대 경로, preflight | Pages source/commit 확인, 경로 수정 |
| 오래된 페이지/정적 캐시 | 실제 Pages commit, 공개 데이터 재조회 | revision/네트워크 확인, asset versioning 검토 |
| 조직명 중복/DNS/HTTPS 실패 | 주소 확보·소유권 검증 후 설정 | 기본 Pages 주소 유지, 임의 CNAME 금지 |
| service_role/개인정보 Git 유출 | .gitignore, secret scanning/push protection, preflight, staged diff | 차단, 노출 키 폐기/교체, Git 이력 조사 |
| Supabase 프로젝트 ref 혼동 | staging/prod 분리, dry-run | 중단, 다른 환경 덮어쓰기 금지 |
| relation already exists/이력 불일치 | 초기 migration 1회, migration list | schema 비교 및 별도 migration; drop/reset/무조건 repair 금지 |
| DB 데이터 손실/롤백 오인 | 새 migration·백업·복구 계획 | 소스 revert와 DB 복구 분리, 승인된 forward fix |
| 401/403, auth 헤더 오류 | publishable key는 apikey, 관리자 JWT는 Authorization Bearer, 서버 AAL2/role | 실제 auth 검증, RLS/MFA 우회 금지 |
| CORS preflight/API URL 오류 | origin의 scheme/host/port, OPTIONS 및 헤더 허용, 정확한 함수명 | 실제 Network 확인, wildcard로 보안 우회 금지 |
| 동명이인, 0007 선행 0 | text, NFC+trim, SQL single-match RPC | 동일 오류/운영진 문의, 임의 한 명 반환 금지 |
| 반복 대입 | CAPTCHA 서버 검증, DB 고정 창 limiter, 입력/전체/IP 버킷 | 429, fail closed, 약한 인증 수준 운영 재검토 |
| 조 배정 누락/중복/잘못된 조명 | ID 유효성 + atomic full-batch RPC | 오류 행 표시, 전체 rollback, 파일 수정 |
| 동시에 조 업로드/이전 revision | revision 및 roster→groups→settings 잠금 | 409 재미리보기; 이전 결과 강제 덮어쓰기 금지 |
| 취소했는데 조 잔존/발표 stale | 미확정/취소 group_id constraint, 명단 트리거, 최신 batch 제약 | 취소+조 해제 동일 transaction, 재배정 |
| 오래된 관리자 화면 덮어쓰기 | row_version 조건부 수정 | 409 최신 자료 비교 및 사용자 승인 |
| 저장 중 네트워크 끊김/중복 클릭 | pending disable, 안정적 mutation ID, transaction, retry 전 조회 | 상태 재조회, 같은 POST blind retry 금지 |
| Q&A 원문 유출/XSS | 별도 비공개 테이블, textContent, 공개 문구 검수 | 공개 취소, 범위 확인, raw HTML 렌더 차단 |
| CSV 수식 주입/엑셀 자동 숫자화 | 안전 파서, 문자열 phone, 내보내기 접두사 탈출, 크기 제한 | 오류 행 구분, 원본 복원 |
| 편지/모바일 등 기존 UI 회귀 | 브라우저 smoke/mobile, 기존 화면 검수 | PR 병합 중단, 기존 기능 유지 |
| 소스/DB/API 호환성 깨짐 | staging 구버전·신버전 검증, additive-first 배포 | merge 중단, 이전 UI 유지/revert, DB forward fix |

## v3 추가 E. 자동 테스트·CI 및 저장소 보호
coloryourku-ci.yml을 .github/workflows/coloryourku-ci.yml에 둔다. 관리자 구현, migration, Supabase config, 테스트 파일 준비 후 적용.
- Settings → Secrets and variables → Actions → Variables에 SUPABASE_CLI_VERSION을 실제 local 통과한 정확한 CLI 버전(major.minor.patch)으로 설정. 버전 미설정 시 CI 실패. 설치하지 않거나 존재하지 않는 버전 쓰지 않는다.
- 예시 workflow는 actions/checkout 및 setup-node와 Supabase setup-cli의 알려진 major tag 사용. 실제 repo 시 공식 저장소에서 검증된 action commit SHA로 pin하고 팀에서 업그레이드 검토. Node 22 및 CLI 버전 README 기록.
- frontend-preflight: HTML/중복 ID/상대 경로/JS 구문/대표 secret 패턴 및 tracked 민감 파일 탐지. 최초 bootstrap 단계에는 admin 미구축을 허용하지만 완성 단계는 admin 필수.
- local-db-regression: 새 disposable runner에 local Supabase 실행 → 회귀 pgTAP. 원격 인증/운영 secret 없음. 실제 CLI/pgTAP 버전 차이로 테스트 구문이 실패하면 수정 후 재실행, 실패 숨기지 않는다.
- workflow는 PR/Push에 검증만 수행, production DB deploy/PR merge 없음. required status checks에 두 job 이름 설정.
- **추가 필수 검증:** 실제 HTTP API/MFA/CAPTCHA/CORS/403/429/네트워크 error/동시 저장/모바일/캔버스/SPA 뒤로 가기 테스트를 앱 구현 중에 추가. 현재는 실제 서버/UI가 없어서 구현 이후에 테스트해야 한다. CI가 녹색이어도 실제 운영 오픈 전 checklist를 완료.
- GitHub secret scanning 및 push protection을 저장소 설정에서 활성화 가능한 경우 이용한다. preflight는 전체 보안 스캐너를 대체하지 않는다.
~~~gitignore
.env
.env.*
!.env.example
*.csv
!docs/templates/*.csv
*.xlsx
*.xls
*.ods
*.dump
*.backup
*.sqlite
*.db
*.pem
*.key
*.pfx
supabase/.temp/
supabase/.branches/
.claude/settings.local.json
.DS_Store
node_modules/
~~~
CSV 예외는 header-only 공개 템플릿만. 실제 운영진 자료는 Git working tree 밖의 승인된 안전한 저장소. .gitignore는 이전 commit에서 이미 유출된 정보에는 효과가 없다. 모든 diff와 Git 이력, secret scanning을 점검.

## v3 추가 F. 배포 후 변경/복구 운영 SOP
- 일반 운영: 관리자 UI 이용. 공개 화면은 다음 재조회에 반영, Git 수정/배포 불필요.
- 사이트 개선: Claude Code feature branch → local/test → push/PR → CI/승인 → merge/Pages 배포 확인. DB/Edge 변경은 staging 및 승인된 호환 migration/API 먼저.
- 장애 발생: owner가 조회/Q&A 토글을 닫아 민감 기능 중단할 수 있음. 마지막 정상 frontend commit/tag 기록. git revert로 되돌리는 PR을 생성하고 검증 후 merge. Git revert는 PostgreSQL 데이터/스키마를 되돌리지 않는다. force push/운영 reset 금지. 기존 migration 기록 유지 후 forward fix 또는 별도 승인된 복구.
- 운영 사전 백업: 실제 Supabase 프로젝트의 백업/복구 가능 범위·비용 및 복원 목표 시간 확인, 합성 staging 복구 검토. 실제 파일/명단/백업은 GitHub 공용 저장소에 올리지 않는다.
- 운영진 인계: 학생회 전용 계정/조직, GitHub/Supabase 권한 교체, TOTP/MFA, 기존 운영자 비활성, 필요 시 키 rotate, 문서/PR history 인계. 개인 비밀번호 공유 금지.

### 추가 공식 참고
- Claude Code setup: https://code.claude.com/docs/en/setup
- Claude Code project instructions: https://code.claude.com/docs/en/memory
- GitHub CLI auth: https://cli.github.com/manual/gh_auth_login
- GitHub Pages source: https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site
- Branch protection: https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches
- Supabase migrations: https://supabase.com/docs/guides/deployment/database-migrations
- Supabase database test: https://supabase.com/docs/guides/database/testing
- Supabase Edge auth headers: https://supabase.com/docs/guides/functions/auth-headers
