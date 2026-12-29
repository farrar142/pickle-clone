#!/usr/bin/env bash
# 8kHz 인식 측정(명세 14 §18.3). mac 게이트웨이의 모델과 설정을 쓰되 별도 프로세스로 돈다. Docker 와 pnpm install 이 필요하다. CI 에 넣지 않는다.
#   scripts/phone8k/run.sh [작업 폴더]
# VOICE_ENV_FILE(게이트웨이 env), VOICE_PYTHON(게이트웨이 venv 의 python)으로 바꿀 수 있다.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=${1:-$(mktemp -d)}
mkdir -p "$work/audio"
work=$(cd "$work" && pwd)

env_file="${VOICE_ENV_FILE:-$HOME/.config/pickle-voice/env}"
set -a
[ -f "$env_file" ] && . "$env_file"
set +a
python="${VOICE_PYTHON:-$root/voice-gateway/.venv/bin/python}"
measure=(env PYTHONPATH="$root/voice-gateway" "$python" "$here/measure.py")

enough_memory() {
  local free
  free=$(memory_pressure | tail -1 | grep -oE '[0-9]+%' | tr -d %)
  [ "$free" -ge 40 ] || { echo "메모리 여유 ${free}% — 모델을 올리지 않는다" >&2; exit 1; }
}

enough_memory
"${measure[@]}" samples "$work"

export COMPOSE_PROJECT_NAME=phone8k SIP_E2E_NET=${SIP_E2E_NET:-172.30.68}
export PHONE8K_PORT=${PHONE8K_PORT:-17880} PHONE8K_TCP_PORT=${PHONE8K_TCP_PORT:-17881} PHONE8K_UDP_PORT=${PHONE8K_UDP_PORT:-17882}
export PHONE8K_AUDIO=$work/audio SIP_E2E_CERTS=$work/certs
export LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=devsecretdevsecretdevsecretdevsecret
export PHONE_SIP_LIVEKIT_API_KEY=sipkey PHONE_SIP_LIVEKIT_API_SECRET=sipsecretsipsecretsipsecretsipsecret
export PHONE_LINE=sip PHONE_SIP_PUBLIC_IP=$SIP_E2E_NET.11 PHONE_SIP_RTP_PORTS=10000-10020
export LIVEKIT_NODE_IP=127.0.0.1 LIVEKIT_TCP_PORT=$PHONE8K_TCP_PORT LIVEKIT_UDP_PORT=$PHONE8K_UDP_PORT
compose=(docker compose -f "$root/deploy/fake-carrier/compose.yml" -f "$here/compose.yml" --profile sip)
cleanup() { "${compose[@]}" down -v >/dev/null 2>&1 || true; }
trap cleanup EXIT

mkdir -p "$SIP_E2E_CERTS"
(
  cd "$SIP_E2E_CERTS"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=fake-ca -keyout ca.key -out ca.crt 2>/dev/null
  openssl req -newkey rsa:2048 -nodes -subj /CN=fake-carrier -keyout server.key -out server.csr 2>/dev/null
  echo subjectAltName=DNS:fake-carrier > ext
  openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 1 -extfile ext -out server.crt 2>/dev/null
  chmod 644 ./*
)
chmod 755 "$work" "$SIP_E2E_CERTS" "$PHONE8K_AUDIO"

"${compose[@]}" up -d --build --wait --wait-timeout 180
(cd "$root" && sh scripts/build-deps.sh '@pickle/*' && pnpm --filter @pickle/voice-agent build)
PHONE8K_WORK="$work" node "$here/capture.mjs"
"${compose[@]}" logs --no-log-prefix --no-color fake-carrier | grep 'FAKE measure' || true
cleanup

enough_memory
"${measure[@]}" score "$work"
echo "작업 폴더: $work"
