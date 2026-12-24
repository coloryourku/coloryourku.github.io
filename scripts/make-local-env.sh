#!/usr/bin/env bash
# 로컬 전용 Edge Function secrets 생성. 값은 출력하지 않는다. 이미 있으면 덮어쓰지 않는다.
set -euo pipefail
cd "$(dirname "$0")/.."
f=supabase/functions/.env
umask 077
# 로컬 전용 가짜 Google 서비스 계정(테스트 키는 매번 새로 생성, 실제 Google 계정 아님)과 가짜 Google API 주소.
# 운영 함수에서는 SAETEO_GOOGLE_TEST_BASE가 무시된다(SUPABASE_URL이 로컬일 때만 사용).
add_google_test() {
  grep -q '^SAETEO_GOOGLE_TEST_BASE=' "$f" 2>/dev/null && return 0
  key=$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null | awk '{printf "%s\\n", $0}')
  echo "SAETEO_GOOGLE_TEST_BASE=http://host.docker.internal:54399" >> "$f"
  echo "GOOGLE_SERVICE_ACCOUNT_JSON={\"client_email\":\"local-test@example.invalid\",\"private_key\":\"$key\"}" >> "$f"
}
add_email_key() { grep -q '^EMAIL_HMAC_KEY=' "$f" 2>/dev/null || echo "EMAIL_HMAC_KEY=$(openssl rand -hex 32)" >> "$f"; }
if [ -e "$f" ]; then add_google_test; add_email_key; echo "$f already exists (not overwritten; local Google test entries ensured)"; exit 0; fi
{
  echo "ALLOWED_ORIGINS=http://127.0.0.1:8080,http://localhost:8080"
  # Cloudflare Turnstile 공식 테스트 secret: 항상 통과. 운영 secret과 분리.
  echo "TURNSTILE_SECRET_KEY=${TURNSTILE_SECRET_KEY_OVERRIDE:-1x0000000000000000000000000000000AA}"
  echo "TURNSTILE_ALLOWED_HOSTNAMES="
  echo "RATE_LIMIT_HMAC_KEY=$(openssl rand -hex 32)"
  echo "QNA_HMAC_KEY=$(openssl rand -hex 32)"
  echo "EMAIL_HMAC_KEY=$(openssl rand -hex 32)"
  echo "CLIENT_IP_HEADER="
} > "$f"
add_google_test
echo "created $f"
