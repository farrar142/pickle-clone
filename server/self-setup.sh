#!/bin/sh
# 셀프 서버(compose.self.yaml)의 첫 준비: 비밀값·접속 코드·자체 서명 인증서를 만들고 마이그레이션을 돌린다.
# 만든 것은 /self 볼륨에 남아 다시 띄워도 그대로다. 접속 코드와 인증서 지문은 `logs setup` 으로 본다.
set -eu
dir="${SELF_DIR:-/self}"
umask 077

if [ ! -s "$dir/env" ]; then
  # 헷갈리는 글자(I·O·0·1)를 뺀 32글자에서 16자.
  code="$(LC_ALL=C tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' </dev/urandom | head -c 16)"
  printf 'SESSION_JWT_SECRET=%s\nSELF_ACCESS_CODE=%s\n' "$(openssl rand -hex 32)" "$code" >"$dir/env.tmp"
  mv "$dir/env.tmp" "$dir/env"
fi

if [ ! -s "$dir/cert.pem" ] || [ ! -s "$dir/key.pem" ]; then
  # 컨테이너는 호스트의 LAN 주소를 모른다. 앱·PC 프로그램은 주소 이름 대신 지문만 본다.
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
    -subj /CN=pickle-self -addext subjectAltName=DNS:localhost,DNS:proxy \
    -keyout "$dir/key.pem" -out "$dir/cert.pem" 2>/dev/null
fi

# api·worker 는 node(1000) 사용자로 읽는다. 열쇠는 root 인 프록시만 읽는다.
chmod 755 "$dir"
chmod 644 "$dir/cert.pem"
chown 1000:1000 "$dir/env"
chmod 400 "$dir/env"

# 비밀번호 보관: 저장소 암호 열쇠와 문지기 토큰. 쓰는 컨테이너마다 볼륨을 나눠, 그 컨테이너가 쓰는 것만 둔다.
kms="${SELF_KMS_DIR:-/self-kms}"
gate="${SELF_GATE_DIR:-/self-gate}"
api="${SELF_API_DIR:-/self-api}"
worker="${SELF_WORKER_DIR:-/self-worker}"
# 한 번 쓴 열쇠는 바꾸지 않는다(바꾸면 저장소가 기록을 읽지 못한다).
[ -s "$kms/key" ] || printf 'pickle-self:%s\n' "$(openssl rand -base64 32)" >"$kms/key"
if [ ! -s "$gate/env" ]; then
  printf 'VAULT_GATE_API_TOKEN=%s\nVAULT_GATE_WORKER_TOKEN=%s\n' "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" >"$gate/env.tmp"
  mv "$gate/env.tmp" "$gate/env"
fi
rm -f "$api/env" "$worker/env"
grep '^VAULT_GATE_API_TOKEN=' "$gate/env" >"$api/env"
grep '^VAULT_GATE_WORKER_TOKEN=' "$gate/env" >"$worker/env"
chmod 755 "$kms" "$gate" "$api" "$worker"
chmod 400 "$kms/key" "$gate/env" "$api/env" "$worker/env"
chown 1000:1000 "$gate/env" "$api/env" "$worker/env"

node /app/server/packages/db/dist/migrate-cli.js

# 모델 다리(claude-bridge 프로필): 내부 토큰을 만들고, 구독 주인인 접속 코드 계정에만 켠다.
# 다리에는 토큰만 든 볼륨(/self-bridge)을 따로 준다 — 인증서 열쇠와 접속 코드는 주지 않는다.
bridge="${SELF_BRIDGE_DIR:-/self-bridge}"
[ -s "$bridge/token" ] || openssl rand -hex 32 >"$bridge/token"
chmod 755 "$bridge"
chmod 444 "$bridge/token"
owner="$(node /app/server/packages/db/dist/self-owner-cli.js)"
{
  grep -v '^MODEL_BRIDGE_' "$dir/env"
  printf 'MODEL_BRIDGE_TOKEN=%s\nMODEL_BRIDGE_USER_IDS=%s\n' "$(cat "$bridge/token")" "$owner"
} >"$dir/env.tmp"
chown 1000:1000 "$dir/env.tmp"
chmod 400 "$dir/env.tmp"
mv "$dir/env.tmp" "$dir/env"

. "$dir/env"
group() { sed -E 's/(.{4})/\1 /g; s/ $//'; }
fingerprint="$(openssl x509 -in "$dir/cert.pem" -noout -fingerprint -sha256 | sed 's/.*=//' | tr -d ':' | cut -c1-16 | group)"
echo
echo "  접속 코드     $(printf '%s' "$SELF_ACCESS_CODE" | group | tr ' ' '-')"
echo "  인증서 지문   $fingerprint"
echo
