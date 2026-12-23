#!/usr/bin/env bash
# 로컬 전용 Edge Function secrets 생성. 값은 출력하지 않는다. 이미 있으면 덮어쓰지 않는다.
set -euo pipefail
cd "$(dirname "$0")/.."
f=supabase/functions/.env
if [ -e "$f" ]; then echo "$f already exists (not overwritten)"; exit 0; fi
umask 077
{
  echo "ALLOWED_ORIGINS=http://127.0.0.1:8080,http://localhost:8080"
  # Cloudflare Turnstile 공식 테스트 secret: 항상 통과. 운영 secret과 분리.
  echo "TURNSTILE_SECRET_KEY=${TURNSTILE_SECRET_KEY_OVERRIDE:-1x0000000000000000000000000000000AA}"
  echo "TURNSTILE_ALLOWED_HOSTNAMES="
  echo "RATE_LIMIT_HMAC_KEY=$(openssl rand -hex 32)"
  echo "QNA_HMAC_KEY=$(openssl rand -hex 32)"
  echo "CLIENT_IP_HEADER="
} > "$f"
echo "created $f"
