#!/usr/bin/env bash
# 내 서버 확인 — start.sh 로 띄우고 이메일 가입·채팅까지 한다. 모델은 연습용(stub)이다. 가짜 가게의 로그인 칸 채우기·주문·결제, 송신 차단, fetcher 의 갇힘(check-automations.sh),
# 자율 수준·내 PC(가짜)·예약·알림(start_features.mjs), 프록시의 막은 길, keys-check, 다시 돌려도 값이 그대로인지 본다. START_BRIDGE=1 이면 모델 값(구독 토큰)만 넣고 다리(가짜 `claude`)를 거친다.
# START_PART=media 이면 띄우고 가입한 뒤 직접 조작·통화·연습 전화만 본다(Node·pnpm 이 있는 기계, sudo). 그 밖의 확인은 비워 두거나 features 로 돌린다.
# START_PART=empty 이면 빈 .env 로 띄운다(모두 스텁, localhost): 가입·채팅과 가짜 화면을 이 컴퓨터에만 여는지 본다.
# CI 는 두 쪽을 잡 둘로 함께 돌린다. 새 확인은 직접 조작·통화에 기대지 않으면 아래 features 쪽(start_features.mjs)에 더한다.
# 연습용 모델이면 결과 문서까지 가는 일(start_computer.mjs), 가짜 Google 연결과 아침 브리핑(start_briefing.mjs), 작업 컴퓨터를 끈 서버도 본다.
# 이 컴퓨터의 방화벽을 바꾸고 폴더에 환경 파일을 만든다(빈 검사 기계용). 인증서는 공인 기관이 아니라 프록시 안의 것이다.
#   bash scripts/ci/start_smoke.sh
set -euo pipefail
cd "$(dirname "$0")/../.."

[ ! -e .env ] || { echo ".env 가 있는 폴더에서는 돌리지 않는다" >&2; exit 1; }
export PICKLE_PROJECT="${PICKLE_PROJECT:-pickle-start-smoke}"
export PICKLE_COMPOSE_EXTRA=scripts/ci/start_ci.yaml
tmp="$(mktemp -d)"
domain=pickle.test
https=28443

part="${START_PART:-features}"
case "$part" in features | media | empty) ;; *) echo "START_PART 는 features·media·empty 가운데 하나다" >&2; exit 1 ;; esac
compose() { ./start.sh compose "$@"; }
cleanup() {
  status=$?
  [ "$status" = 0 ] || compose logs --no-color --tail=40 || true
  compose run --rm --no-deps egress-guard remove >/dev/null 2>&1 || true
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  [ -z "${ipv6_was:-}" ] || sudo bash scripts/ci/quiet_net.sh "$ipv6_was" >/dev/null
  rm -rf "$tmp" .env .env.stub .env.minio .env.vault-node .env.vault-gate .env.vault-api .env.vault-worker .env.claude-bridge
  exit "$status"
}
app() { compose run --rm --no-deps -T -v "$PWD/scripts:/app/scripts:ro" api node "/app/scripts/ci/$1" "${@:2}" </dev/null; }

if [ "$part" = empty ]; then
  unset PICKLE_COMPOSE_EXTRA
  : >.env
  trap cleanup EXIT
  # 포트는 다른 확인과 겹치지 않게 셸에서만 바꾼다. .env 는 빈 채다.
  export API_BIND_PORT=28520 LIVE_BIND_PORT=28521 STUB_GOOGLE_PORT=28594
  ./start.sh | tee "$tmp/out"
  invite="$(sed -n 's/.*초대 코드 *//p' "$tmp/out")"
  [ -n "$invite" ] || { echo "start.sh 가 초대 코드를 찍지 않았다" >&2; exit 1; }
  for k in 메일 모델 Google 네이버 문자; do grep -qE "^  $k +스텁" "$tmp/out" || { echo "표의 $k 가 스텁이 아니다" >&2; exit 1; }; done
  ! grep -qE '^(MAIL_|ANTHROPIC_|GOOGLE_|NAVER_|SMS_|PUBLIC_BASE_URL)' .env || { echo "스텁 값이 .env 에 남았다" >&2; exit 1; }
  session="$(app start_smoke.mjs signup http://api:8080 "$invite" | tail -1)"
  app start_smoke.mjs chat http://api:8080 "$session" "(시험용)"
  curl -sf http://127.0.0.1:28520/healthz >/dev/null || { echo "localhost 의 api 가 답하지 않는다" >&2; exit 1; }
  curl -sf "http://127.0.0.1:28594/o/oauth2/v2/auth" | grep -q '시험용' || { echo "가짜 Google 화면이 없다" >&2; exit 1; }
  # 가짜 화면과 메일함은 127.0.0.1 에만 연다.
  [ "$(compose port dev-google 8094)" = 127.0.0.1:28594 ] && [ "$(compose port mailpit 8025)" = 127.0.0.1:8025 ] || { echo "가짜 화면이 밖에 열렸다" >&2; exit 1; }
  [ -n "$(compose ps -q dev-imap)" ] || { echo "가짜 네이버 메일이 없다" >&2; exit 1; }
  echo "✓ 확인 통과"
  exit
fi

cat >.env <<ENV
PICKLE_DOMAIN=$domain
MAIL_PRESET=custom
MAIL_HOST=mailpit
MAIL_PORT=1025
MAIL_TLS=none
MAIL_FROM=pickle@pickle.test
PICKLE_CADDY_GLOBAL=local_certs
PROXY_HTTP_PORT=28480
PROXY_HTTPS_PORT=$https
API_BIND_PORT=28420
ENV
# 직접 조작·통화의 값은 start.sh 가 만든다. 러너의 브라우저가 여는 live 주소만 검사용 포트를 붙여 적는다.
[ "$part" != media ] || echo "LIVE_PUBLIC_URL=https://live.$domain:$https" >>.env
# 넘겨받기 검사는 조작하면 남은 시간이 늘어나는지 본다. 값이 없으면 처음부터 컨테이너 최대 나이까지라 늘 것이 없다.
[ "$part" != media ] || printf 'TAKEOVER_HOLD_SECONDS=180\nTAKEOVER_DRIVE_SECONDS=180\n' >>.env
expect=""
# 메일을 받아 볼 메일함은 compose 의 profile mail 이다.
profiles=mail
if [ "${START_BRIDGE:-}" = 1 ]; then
  expect="다리를 거친 답"
  echo CLAUDE_CODE_OAUTH_TOKEN=fake-oauth-token >.env.claude-bridge
else
  # 셸에 구독 토큰이 있어도 다리를 켜지 않았으면 연습용 모델이 답해야 한다.
  export CLAUDE_CODE_OAUTH_TOKEN=fake-shell-token
  profiles=mail,stub
  printf '%s\n' ANTHROPIC_BASE_URL=http://stub-llm:8092/v1 ANTHROPIC_API_KEY=fake-dev-llm-key DEV_LLM_ALLOW=1 >>.env
  # 가짜 가게는 start.sh 가 띄운다(docker-compose.stub.yml). 러너의 브라우저도 같은 주소로 연다.
  shop="http://$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'):8091"
  export PICKLE_COMPOSE_EXTRA="$PICKLE_COMPOSE_EXTRA scripts/ci/start_vault.yaml scripts/ci/start_google.yaml"
fi
echo "COMPOSE_PROFILES=$profiles" >>.env

trap cleanup EXIT

if [ "$part" = media ]; then
  # 러너의 브라우저는 서버와 같은 기계에 있다. live 를 작업 네트워크에 붙일 때 생기는 veth 가 페이지 열기를 끊지 않게 한다.
  ipv6_was="$(sudo bash scripts/ci/quiet_net.sh)"
  # 러너 쪽 클라이언트(start_media.mjs)의 준비는 이미지를 빌드하는 동안 함께 한다(node_modules·dist 는 빌드에 들어가지 않는다).
  { pnpm install --frozen-lockfile && pnpm build && pnpm --filter @pickle/api exec playwright-core install --with-deps chromium; } >"$tmp/prepare" 2>&1 &
  prepare=$!
fi

[ "${START_PREWARM:-}" != 1 ] || bash scripts/ci/start_prewarm.sh

./start.sh | tee "$tmp/out"
invite="$(sed -n 's/.*초대 코드 *//p' "$tmp/out")"
[ -n "$invite" ] || { echo "start.sh 가 초대 코드를 찍지 않았다" >&2; exit 1; }
# Docker 가 만든 인터페이스도 위의 값을 따랐는지 본다.
[ "$part" != media ] || [ -z "$(ip -6 -o addr show | awk '$2 ~ /^(veth|br-)/')" ] || { echo "컨테이너 인터페이스에 IPv6 주소가 있다" >&2; exit 1; }
session="$(app start_smoke.mjs signup http://api:8080 "$invite" | tail -1)"

if [ "$part" = media ]; then
  wait "$prepare" || { tail -50 "$tmp/prepare" >&2; echo "러너 쪽 준비에 실패했다" >&2; exit 1; }
  turn_ip="$(sed -n 's/^LIVE_TURN_IP=//p' .env)"
  echo "$turn_ip live.$domain" | sudo tee -a /etc/hosts >/dev/null
  STAGING_LIVEKIT_URL=ws://127.0.0.1:7880 node scripts/ci/start_media.mjs http://127.0.0.1:28420 "$session" "$shop" "https://live.$domain:$https"
  echo "✓ 확인 통과"
  exit
fi

# 다시 돌려도 만든 값은 그대로다.
env_files() { cat .env.minio .env.vault-* .env.claude-bridge .env; }
before="$(env_files | sha256sum)"
./start.sh
[ "$before" = "$(env_files | sha256sum)" ] || { echo "다시 돌렸더니 환경 파일의 값이 바뀌었다" >&2; exit 1; }
grep -qx "LIVEKIT_PUBLIC_URL=wss://livekit.$domain" .env || { echo "통화 주소가 만들어지지 않았다" >&2; exit 1; }
# 송신 차단 지킴이가 직접 조작의 규칙까지 걸었다.
fw="$(compose exec -T egress-guard bash /egress.sh status </dev/null)"
grep -q PICKLE-OUT <<<"$fw" || { echo "직접 조작의 방화벽 규칙이 없다" >&2; exit 1; }
app start_smoke.mjs chat http://api:8080 "$session" "$expect"

# 프록시: 인증서, 열린 길과 막은 길.
compose cp proxy:/data/caddy/pki/authorities/local/root.crt "$tmp/root.crt"
status() { # status <하위 도메인> <경로>
  curl -s -o /dev/null -w '%{http_code}' --retry 10 --retry-delay 1 --retry-all-errors --cacert "$tmp/root.crt" \
    --resolve "$1.$domain:$https:127.0.0.1" "https://$1.$domain:$https$2"
}
[ "$(status api /healthz)" = 200 ] || { echo "프록시를 거친 api 가 답하지 않는다" >&2; exit 1; }
[ "$(status live /healthz)" = 200 ] && [ "$(status livekit /)" = 200 ] || { echo "프록시를 거친 live·livekit 이 답하지 않는다" >&2; exit 1; }
[ "$(status api /internal/x)" = 404 ] && [ "$(status livekit /twirp/x)" = 404 ] || { echo "막아야 할 길이 열려 있다" >&2; exit 1; }

# 넣은 모델 값 확인(docs/keys.md). 값은 찍지 않는다.
keys="$(compose run --rm --no-deps -T worker keys-check </dev/null)"
echo "$keys"
grep -q '^됨' <<<"$keys" || { echo "keys-check 가 됨을 내지 않았다" >&2; exit 1; }
! grep -q 'fake-' <<<"$keys" || { echo "keys-check 가 값을 찍었다" >&2; exit 1; }

if [ "${START_BRIDGE:-}" != 1 ]; then
  [ -z "$(compose exec -T worker printenv MODEL_BRIDGE_URL </dev/null || true)" ] || { echo "다리를 켜지 않았는데 다리 주소가 있다" >&2; exit 1; }
  # fetcher 는 서버 자신·사설망에 닿지 않고 공인 주소에는 닿는다. 규칙을 걷으면 같은 확인이 떨어진다.
  bash deploy/check-automations.sh
  compose stop egress-guard
  compose run --rm --no-deps egress-guard remove </dev/null
  ! bash deploy/check-automations.sh || { echo "송신 차단이 없는데 fetcher 확인이 통과했다" >&2; exit 1; }
  compose up -d --wait egress-guard
  app start_vault.mjs http://api:8080 "$session" "$shop"
  app start_features.mjs http://api:8080 "$session"
  app start_computer.mjs report http://api:8080 "$session"
  app start_briefing.mjs http://api:8080 "$session"
  # 컴퓨터를 둘 띄워 사설·메타데이터·호스트 주소로 못 나가고 공인 인터넷은 되는지 본다.
  # 떠 있는 worker 는 작업에 딸리지 않은 컴퓨터를 1분마다 지우므로, 스모크가 띄운 것이 지워지지 않게 그동안 멈춘다.
  compose stop worker
  compose run --rm --no-deps -T worker smoke --egress </dev/null
  compose up -d --no-deps --no-recreate --wait worker
fi

if [ "${START_BRIDGE:-}" != 1 ]; then
  # 작업 컴퓨터를 끄고 다시 띄운다: start.sh 는 값을 되돌리지 않고, 컴퓨터가 필요한 부탁에는 못 한다고 답한다.
  sed -i 's/^COMPUTER_ENABLED=1$/COMPUTER_ENABLED=0/' .env
  ./start.sh
  grep -qx COMPUTER_ENABLED=0 .env || { echo "start.sh 가 꺼 둔 작업 컴퓨터를 켰다" >&2; exit 1; }
  app start_computer.mjs off http://api:8080 "$session"
fi
echo "✓ 확인 통과"
