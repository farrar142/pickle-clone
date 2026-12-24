#!/usr/bin/env bash
# 내 도메인으로 여는 서버(SELF_ADDRESS=domain)가 뜨는지: 80·443, 접속 코드 로그인과 /internal 이 닫혀 있다.
# 공인 인증서는 받지 않는다(Caddy 의 자체 발급). 80·443 이 빈 컴퓨터에서 돈다.
#   bash scripts/ci/self_domain.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

project="${SELF_PROJECT:-pickle-self-domain}"
domain=pickle.test
tmp="$(mktemp -d)"
printf '%s\n' COMPOSE_PROFILES=stub ANTHROPIC_BASE_URL=http://dev-llm:8092/v1 ANTHROPIC_API_KEY=fake-dev-llm-key DEV_LLM_ALLOW=1 \
  SELF_COMPUTER=off SELF_ADDRESS=domain "SELF_DOMAIN=$domain" SELF_CADDY_GLOBAL=local_certs \
  MAIL_PRESET=custom MAIL_HOST=mail.invalid MAIL_PORT=587 MAIL_TLS=starttls "MAIL_FROM=pickle@$domain" >"$tmp/env"
unset SELF_COMPUTER SELF_ADDRESS
compose() { docker compose -p "$project" --env-file "$tmp/env" -f compose.self.yaml "$@"; }

cleanup() {
  status=$?
  [ "$status" = 0 ] || compose logs --no-color --tail=40 || true
  [ "${KEEP:-}" = 1 ] || compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT

compose up -d --build --wait
# 인증서는 Caddy 가 방금 만든다. 받을 때까지만 다시 건다.
get() { curl -sk --retry 10 --retry-all-errors --retry-delay 1 --resolve "$domain:443:127.0.0.1" "$@"; }
expect() {  # 기대 상태, curl 인자…
  local want="$1" got
  shift
  got="$(get -o /dev/null -w '%{http_code}' "$@")"
  [ "$got" = "$want" ] || { echo "✗ $* → $got (기대 $want)" >&2; exit 1; }
}
methods="$(get -f "https://$domain/v1/auth/methods")"
echo "$methods"
grep -q password <<<"$methods" && ! grep -q '"code"' <<<"$methods" || { echo "✗ 메일 가입만 열려 있어야 한다" >&2; exit 1; }
expect 404 -X POST -H 'content-type: application/json' -d '{}' "https://$domain/v1/auth/self"
expect 404 "https://$domain/internal/vault"
expect 308 --resolve "$domain:80:127.0.0.1" "http://$domain/healthz"
echo "✓ 도메인 구성"
