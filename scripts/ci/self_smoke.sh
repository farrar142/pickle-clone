#!/usr/bin/env bash
# 셀프 서버 확인 — 명령 하나로 띄우고, TLS 프록시를 거쳐 접속 코드로 로그인해 채팅까지 한다(명세 08 §16).
# 모델은 연습용(dev-llm)이다. SELF_COMPUTER=1 이면 작업 컴퓨터를 켜고 송신 차단까지 본다(이 컴퓨터의 방화벽을 바꾼다).
# SELF_BRIDGE=1 이면 모델 다리(claude-bridge, 가짜 `claude`)를 거친다.
#   bash scripts/ci/self_smoke.sh
# SELF_PROJECT(compose 프로젝트 이름)·SELF_PORT 로 겹치지 않게 한다. 끝나면 자기 것만 내린다(KEEP=1 이면 남긴다).
set -euo pipefail
cd "$(dirname "$0")/../.."

project="${SELF_PROJECT:-pickle-self-smoke}"
port="${SELF_PORT:-28443}"
tmp="$(mktemp -d)"

files=(-f compose.self.yaml)
expect=""
if [ "${SELF_BRIDGE:-}" = 1 ]; then
  files+=(-f scripts/ci/self_bridge.yaml)
  expect="다리를 거친 답"
  printf '%s\n' COMPOSE_PROFILES=claude-bridge CLAUDE_CODE_OAUTH_TOKEN=fake-oauth-token >"$tmp/env"
else
  printf '%s\n' COMPOSE_PROFILES=stub ANTHROPIC_BASE_URL=http://dev-llm:8092/v1 \
    ANTHROPIC_API_KEY=fake-dev-llm-key DEV_LLM_ALLOW=1 >"$tmp/env"
fi
if [ "${SELF_COMPUTER:-}" = 1 ]; then
  sed -i 's/^COMPOSE_PROFILES=.*/&,computer/' "$tmp/env"
  echo "LAUNCHER_URL=http://launcher:8090" >>"$tmp/env"
fi
echo "SELF_PORT=$port" >>"$tmp/env"
compose() { docker compose -p "$project" --env-file "$tmp/env" "${files[@]}" "$@"; }

cleanup() {
  status=$?
  [ "$status" = 0 ] || compose logs --no-color --tail=40 || true
  [ "${KEEP:-}" = 1 ] || [ "${SELF_COMPUTER:-}" != 1 ] || compose run --rm --no-deps egress-guard remove >/dev/null 2>&1 || true
  [ "${KEEP:-}" = 1 ] || compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$status"
}
trap cleanup EXIT

compose up -d --build
compose cp proxy:/self/cert.pem "$tmp/cert.pem"
code="$(compose logs --no-log-prefix setup | sed -n 's/.*접속 코드 *//p' | tail -1)"
print="$(compose logs --no-log-prefix setup | sed -n 's/.*인증서 지문 *//p' | tail -1 | tr -d ' ')"
[ -n "$code" ] && [ -n "$print" ] || { echo "setup 이 접속 코드·지문을 찍지 않았다" >&2; exit 1; }
# 화면에 찍은 지문이 프록시가 내는 인증서의 것인지.
served="$(openssl s_client -connect "127.0.0.1:$port" -servername localhost </dev/null 2>/dev/null \
  | openssl x509 -noout -fingerprint -sha256 | sed 's/.*=//' | tr -d ':' | cut -c1-16)"
[ "$served" = "$print" ] || { echo "지문이 다르다: 화면 $print, 프록시 $served" >&2; exit 1; }

NODE_EXTRA_CA_CERTS="$tmp/cert.pem" node scripts/ci/self_smoke.mjs "https://localhost:$port" "$code" "$expect"

if [ "${SELF_COMPUTER:-}" = 1 ]; then
  # 컴퓨터를 둘 띄워 사설·메타데이터·호스트 주소로 못 나가고 공인 인터넷은 되는지 본다.
  compose run --rm --no-deps -e LAUNCHER_URL=http://launcher:8090 worker smoke --egress
fi
