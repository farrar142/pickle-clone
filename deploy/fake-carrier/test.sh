#!/usr/bin/env bash
# SIP e2e: LiveKit·livekit-sip·가짜 상대를 띄워 발신 시험을 돌리고 내린다. Postgres·Redis(TEST_DATABASE_URL·TEST_REDIS_URL)가 있어야 한다.
#   deploy/fake-carrier/test.sh
# 컨테이너 주소로 붙으므로 Linux 에서만 돈다.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-$(basename "$root")-sip}
export SIP_E2E_NET=${SIP_E2E_NET:-172.30.61}

tmp=$(mktemp -d)
export SIP_E2E_CERTS=$tmp
export LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=devsecretdevsecretdevsecretdevsecret
export PHONE_SIP_LIVEKIT_API_KEY=sipkey PHONE_SIP_LIVEKIT_API_SECRET=sipsecretsipsecretsipsecretsipsecret
export PHONE_LINE=sip PHONE_SIP_PUBLIC_IP=$SIP_E2E_NET.11 PHONE_SIP_RTP_PORTS=10000-10020 LIVEKIT_NODE_IP=$SIP_E2E_NET.10

compose=(docker compose -f "$here/compose.yml" --profile sip)
cleanup() {
  status=$?
  # livekit-sip 은 거르개를 지난 줄(번호는 지웠다)뿐이라 자르지 않는다. 잘리면 거절·놓친 응답의 까닭이 안 보인다.
  [ "$status" -eq 0 ] || { "${compose[@]}" logs --tail 80 livekit livekit-redis fake-carrier; "${compose[@]}" logs livekit-sip; } || true
  "${compose[@]}" down -v >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# 인증서는 돌릴 때마다 만든다.
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=fake-ca -keyout "$tmp/ca.key" -out "$tmp/ca.crt" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -subj /CN=fake-carrier -keyout "$tmp/server.key" -out "$tmp/server.csr" 2>/dev/null
openssl x509 -req -in "$tmp/server.csr" -CA "$tmp/ca.crt" -CAkey "$tmp/ca.key" -CAcreateserial -days 1 \
  -extfile <(echo subjectAltName=DNS:fake-carrier) -out "$tmp/server.crt" 2>/dev/null
chmod 755 "$tmp"
chmod 644 "$tmp"/*

# livekit-sip 이미지가 아직 올라가지 않았으면(입력을 바꾼 PR) 여기서 짓는다. 원본 시험도 그 빌드에서 돈다.
sip_image=$(bash "$root/scripts/ci/sip_image.sh")
docker image inspect "$sip_image" >/dev/null 2>&1 || docker pull -q "$sip_image" 2>/dev/null || docker build -t "$sip_image" "$root/deploy/livekit-sip"

"${compose[@]}" up -d --build --wait --wait-timeout 120

cd "$root"
export SIP_E2E_LIVEKIT_URL=ws://$SIP_E2E_NET.10:7880
export SIP_E2E_LOGS="${compose[*]} logs --no-log-prefix --no-color"
pnpm test:sip-e2e
