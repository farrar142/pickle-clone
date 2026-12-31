#!/usr/bin/env bash
# localhost 서버에 붙는 앱을 위해 폰·에뮬레이터의 포트를 이 컴퓨터로 잇는다. 인자는 adb 에 그대로 간다(예: -s <기기>).
set -euo pipefail
cd "$(dirname "$0")/.."

# 셸의 값, .env 의 값, 기본값 순(start.sh 와 같다).
port() {
  local value="${!1:-}"
  [ -n "$value" ] || value="$(sed -n "s/^$1=//p" .env 2>/dev/null | tail -1 | tr -d "\r\"'")"
  printf '%s' "${value:-$2}"
}

for p in "$(port API_BIND_PORT 18420)" "$(port LIVE_BIND_PORT 18421)" "$(port LIVEKIT_BIND_PORT 7880)" \
  "$(port LIVEKIT_TCP_PORT 7881)" "$(port STUB_GOOGLE_PORT 18494)" "$(port DEV_MCP_BIND_PORT 55409)" 3478; do
  adb "$@" reverse "tcp:$p" "tcp:$p" >/dev/null
  echo "이었다: $p"
done
