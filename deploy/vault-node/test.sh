#!/usr/bin/env bash
# vault-node 이미지를 MinIO 와 띄워 왕복 시험을 돌리고 내린다. 이미지는 옆의 image 파일에 고정한 것, VAULT_NODE_IMAGE 로 바꿀 수 있다.
# 인자를 주면 왕복 시험 대신 그 명령을 같은 env 로 돌린다. 로그인 e2e(Postgres·Redis 가 떠 있어야 한다):
#   deploy/vault-node/test.sh pnpm test:vault-e2e
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
export VAULT_NODE_IMAGE=${VAULT_NODE_IMAGE:-$(cat "$here/image")}
export COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME:-$(basename "$root")-vault}

compose=(docker compose -f "$here/compose.test.yaml")
tmp=$(mktemp -d)
services=(vault-node)
# VAULT_LARGE=1: 큰 첨부를 vault-gate 와 노드를 거쳐 가짜 메일·드라이브 서버로 보내는 시험(시험 CA 를 믿는 노드 이미지).
if [ -n "${VAULT_LARGE:-}" ]; then
  export VAULT_NODE_IMAGE="ghcr.io/farrar142/pickle-clone:$("$here/tag.sh" --test-ca)"
  export VAULT_LARGE_CERTS=$tmp/certs
  mkdir -m 755 "$VAULT_LARGE_CERTS"
  (
    cd "$VAULT_LARGE_CERTS"
    openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=pickle-test-ca -keyout ../ca.key -out ca.crt
    openssl req -newkey rsa:2048 -nodes -subj /CN=providers.test -keyout server.key -out ../server.csr
    printf 'subjectAltName=DNS:providers.test,DNS:smtp.naver.com\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n' >../ext
    openssl x509 -req -in ../server.csr -CA ca.crt -CAkey ../ca.key -CAcreateserial -days 1 -extfile ../ext -out server.crt
    chmod 644 ca.crt server.crt server.key
  ) 2>/dev/null
  compose+=(-f "$here/compose.large.yaml")
  services+=(providers)
fi
cleanup() {
  status=$?
  [ "$status" -eq 0 ] || "${compose[@]}" logs --tail 50 || true
  "${compose[@]}" down -v >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT

# 업스트림 벡터는 저장소에 두지 않고 고정 커밋에서 받는다.
commit=$(cat "$here/upstream-commit")
curl -fsSL --retry 5 "https://raw.githubusercontent.com/pickle-com/credential-enclave/$commit/protocol/vectors.json" -o "$tmp/vectors.json"

name=pickle-log
numbered=$name-0000
hashed=$(printf 'pickle.secure.v4.log-bucket-name\n%s' "$numbered" | sha256sum | cut -c1-8)-$numbered

"${compose[@]}" up -d --wait minio
"${compose[@]}" exec -T -e VAULT_SETUP_ENDPOINT=http://127.0.0.1:9000 -e VAULT_LOG_NAME="$name" \
  -e CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID=fakenodeuser -e CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY=fake-node-secret-for-tests \
  -e VAULT_LOG_READ_ACCESS_KEY=fakereaduser -e VAULT_LOG_READ_SECRET_KEY=fake-read-secret-for-tests \
  minio sh -s <"$here/setup.sh"
"${compose[@]}" up -d --wait "${services[@]}"

cd "$root"
export UPSTREAM_VECTORS=$tmp/vectors.json
export VAULT_NODE_URL="http://$("${compose[@]}" port vault-node 8080)"
export VAULT_MINIO_URL="http://$("${compose[@]}" port minio 9000)"
export VAULT_LOG_NAME=$name
export VAULT_ROOT_USER=pickle VAULT_ROOT_PASSWORD=fake-root-password-for-tests
export VAULT_READER_USER=fakereaduser VAULT_READER_PASSWORD=fake-read-secret-for-tests
export VAULT_STOP_MINIO="${compose[*]} stop minio"
export VAULT_COMPOSE="${compose[*]}"
if [ -n "${VAULT_LARGE:-}" ]; then
  export VAULT_PROVIDERS_URL="http://$("${compose[@]}" port providers 8081)"
fi
if [ "$#" -gt 0 ]; then
  "$@"
elif [ -n "${VAULT_LARGE:-}" ]; then
  pnpm --filter '@pickle/worker^...' build
  pnpm --filter @pickle/worker exec vitest run tests/vaultLarge.e2e.test.ts
else
  pnpm --filter '@pickle/vault^...' build
  pnpm --filter @pickle/vault test
fi
