#!/usr/bin/env bash
# 셀프 서버 확인 — 명령 하나로 띄우고, TLS 프록시를 거쳐 접속 코드로 로그인해 채팅까지 한다(명세 08 §16).
# 모델은 연습용(dev-llm)이다. SELF_COMPUTER=on 이면 작업 컴퓨터를 켜고 문서 일 하나와 송신 차단까지 본다(이 컴퓨터의 방화벽을 바꾼다). 여기서는 기본이 off 다.
# SELF_VAULT=1(SELF_COMPUTER=on 과 함께)이면 비밀번호 보관의 저장 → 채우기 → 기록을 본다.
# SELF_CONNECT=1 이면 가짜 Google·네이버 연결과 예약·브리핑을 본다.
# SELF_BRIDGE=1 이면 모델 다리(claude-bridge, 가짜 `claude`)를 거친다.
#   bash scripts/ci/self_smoke.sh
# SELF_PROJECT(compose 프로젝트 이름)·SELF_PORT 로 겹치지 않게 한다. 끝나면 자기 것만 내린다(KEEP=1 이면 남긴다).
set -euo pipefail
cd "$(dirname "$0")/../.."

project="${SELF_PROJECT:-pickle-self-smoke}"
port="${SELF_PORT:-28443}"
tmp="$(mktemp -d)"

export SELF_COMPUTER="${SELF_COMPUTER:-off}"
export SELF_GOOGLE=real
files=(-f compose.self.yaml)
expect=""
if [ "${SELF_BRIDGE:-}" = 1 ]; then
  files+=(-f scripts/ci/self_bridge.yaml)
  expect="다리를 거친 답"
  printf '%s\n' COMPOSE_PROFILES=claude-bridge CLAUDE_CODE_OAUTH_TOKEN=fake-oauth-token >"$tmp/env"
else
  # 셸에 구독 토큰이 있어도 다리를 켜지 않았으면 연습용 모델이 답해야 한다.
  export CLAUDE_CODE_OAUTH_TOKEN=fake-shell-token
  printf '%s\n' COMPOSE_PROFILES=stub ANTHROPIC_BASE_URL=http://dev-llm:8092/v1 \
    ANTHROPIC_API_KEY=fake-dev-llm-key DEV_LLM_ALLOW=1 >"$tmp/env"
fi
echo "SELF_PORT=$port" >>"$tmp/env"
if [ "${SELF_CONNECT:-}" = 1 ]; then
  export SELF_GOOGLE=fake
  # 가짜 Google 의 동의 화면을 api 컨테이너 안의 시험 스크립트가 연다.
  echo "PUBLIC_BASE_URL=https://proxy:8443" >>"$tmp/env"
  files+=(-f scripts/ci/self_connect.yaml)
fi
if [ "${SELF_VAULT:-}" = 1 ]; then
  [ "$SELF_COMPUTER" = on ] || { echo "SELF_VAULT=1 은 SELF_COMPUTER=on 이 필요하다" >&2; exit 1; }
  SELF_CI_HOST="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')"
  export SELF_CI_HOST SELF_CI_SHOP="shop.${SELF_CI_HOST//./-}.nip.io"
  files+=(-f scripts/ci/self_vault.yaml)
fi
compose() { docker compose -p "$project" --env-file "$tmp/env" "${files[@]}" "$@"; }

cleanup() {
  status=$?
  [ "$status" = 0 ] || compose logs --no-color --tail=40 || true
  [ "${KEEP:-}" = 1 ] || [ "$SELF_COMPUTER" != on ] || compose run --rm --no-deps egress-guard remove >/dev/null 2>&1 || true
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

task=""
[ "$SELF_COMPUTER" != on ] || [ "${SELF_VAULT:-}" = 1 ] || task="가게 정보 조사해 줘"
NODE_EXTRA_CA_CERTS="$tmp/cert.pem" node scripts/ci/self_smoke.mjs "https://localhost:$port" "$code" "$expect" "$task"

if [ "${SELF_CONNECT:-}" = 1 ]; then
  compose run --rm --no-deps -T -e NODE_EXTRA_CA_CERTS=/self/cert.pem -v "$PWD/scripts:/app/scripts:ro" api node /app/scripts/ci/self_connect.mjs http://api:8080 "$code"
fi

if [ "${SELF_VAULT:-}" = 1 ]; then
  compose run --rm --no-deps -T -v "$PWD/scripts:/app/scripts:ro" api node /app/scripts/ci/self_vault.mjs http://api:8080 "$code"
elif [ "$SELF_COMPUTER" = on ]; then
  # 컴퓨터를 둘 띄워 사설·메타데이터·호스트 주소로 못 나가고 공인 인터넷은 되는지 본다.
  compose run --rm --no-deps worker smoke --egress
fi
