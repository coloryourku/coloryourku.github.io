/* ColorYourKU 공개 설정 — 공개해도 되는 값만 넣는다.
   허용: Supabase Project URL, publishable key(sb_publishable_...), Turnstile site key(공개용).
   금지: secret/service_role 키, DB 비밀번호, Turnstile secret, 참가자 정보. (Git에 올라감)

   환경은 접속 주소로만 결정한다(URL 파라미터로 바꿀 수 없음).
   - coloryourku.github.io → production
   - localhost              → staging (로컬 화면으로 staging Supabase를 시험할 때)
   - 127.0.0.1              → local (supabase start 로컬 스택, Turnstile 테스트 키)
   값이 비어 있는 환경은 API 미구성으로 간주해 조회·문의가 '준비 중'으로 표시된다. */
(function () {
  var PROFILES = {
    production: {
      supabaseUrl: 'https://hgcmzryqsjkjkiidfaie.supabase.co',
      publishableKey: 'sb_publishable_YI_9qv4RTUY-NIBYtZeffQ_mawKV5w0',
      turnstileSiteKey: '0x4AAAAAAG-JWvGBcl02AIZk',
      // 같은 조 조원 명단(참가자 이메일 6자리 인증): SMTP 설정 전까지 보류. 켜려면 SMTP 설정·검증 후 true.
      memberRoster: false,
    },
    staging: {
      // 정식 오픈(2026-12-24)으로 localhost 시험 종료: 운영 서버는 localhost 요청을 거부(CORS)한다.
      supabaseUrl: '',
      publishableKey: '',
      turnstileSiteKey: '',
      memberRoster: false,
    },
    local: {
      supabaseUrl: 'http://127.0.0.1:54321',
      // Supabase CLI 로컬 스택의 공개 기본 publishable key(모든 로컬 설치에서 동일, 비밀 아님)
      publishableKey: 'sb_publishable_ACJWlzQHlZjBrEguHvfOxg_3BJgxAaH',
      // Cloudflare 공식 테스트 site key: 항상 통과(보이는 위젯). 운영 키와 분리.
      turnstileSiteKey: '1x00000000000000000000AA',
      memberRoster: true, // 로컬 Mailpit으로 회귀 시험만
    },
  };
  var HOSTS = { 'coloryourku.github.io': 'production', 'localhost': 'staging', '127.0.0.1': 'local' };
  var name = HOSTS[location.hostname] || 'production';
  var p = PROFILES[name];
  window.SAETEO_CONFIG = Object.freeze({
    env: name,
    supabaseUrl: p.supabaseUrl.replace(/\/$/, ''),
    publishableKey: p.publishableKey,
    turnstileSiteKey: p.turnstileSiteKey,
    configured: !!(p.supabaseUrl && p.publishableKey && p.turnstileSiteKey),
    memberRoster: p.memberRoster === true,
  });
})();
