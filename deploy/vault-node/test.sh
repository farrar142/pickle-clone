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
"${compose[@]}" up -d vault-node

cd "$root"
export UPSTREAM_VECTORS=$tmp/vectors.json
export VAULT_NODE_URL="http://$("${compose[@]}" port vault-node 8080)"
export VAULT_MINIO_URL="http://$("${compose[@]}" port minio 9000)"
export VAULT_LOG_NAME=$name
export VAULT_ROOT_USER=pickle VAULT_ROOT_PASSWORD=fake-root-password-for-tests
export VAULT_READER_USER=fakereaduser VAULT_READER_PASSWORD=fake-read-secret-for-tests
export VAULT_STOP_MINIO="${compose[*]} stop minio"
export VAULT_COMPOSE="${compose[*]}"
if [ "$#" -gt 0 ]; then
  "$@"
else
  pnpm --filter '@pickle/vault^...' build
  pnpm --filter @pickle/vault test
fi
