#!/usr/bin/env bash
# 운영 compose 의 minio·vault-gate·vault-node 를 진짜로 띄운다: 버킷 단계를 두 번 돌리고, 노드에 gate 로만 닿는지,
# 앱 이미지가 바뀌어도 노드가 남는지, gate 를 거친 왕복(기록 중계 포함)이 되는지 본다. 값은 모두 가짜다.
#   docker build -f server/Dockerfile -t pickle-vault-test . && APP_IMAGE=pickle-vault-test deploy/vault-node/gate_test.sh
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
export APP_IMAGE=${APP_IMAGE:?앱 이미지를 APP_IMAGE 로 준다}
project=$(basename "$root")-vault-gate
tmp=$(mktemp -d)
compose=(docker compose -p "$project" -f "$root/docker-compose.prod.yml" -f "$here/compose.gate-test.yaml" --project-directory "$tmp")
second_image=$project-app:again
cleanup() {
  status=$?
  [ "$status" -eq 0 ] || "${compose[@]}" logs --tail 50 || true
  "${compose[@]}" --profile setup down -v >/dev/null 2>&1 || true
  docker rmi "$second_image" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
fail() {
  echo "✗ $*" >&2
  exit 1
}

printf '%s\n' DB_USER=fake DB_PASSWORD=fake-db-password DB_NAME=fake MINIO_ROOT_USER=fakeroot MINIO_ROOT_PASSWORD=fake-root-password-for-tests >"$tmp/.env"
printf '%s\n' 'MINIO_KMS_SECRET_KEY=test-key:ZmFrZS1rbXMta2V5LWZvci10ZXN0cy1vbmx5LTAwMDA=' >"$tmp/.env.minio"
printf '%s\n' CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID=fakenodeuser CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY=fake-node-secret-for-tests >"$tmp/.env.vault-node"
printf '%s\n' VAULT_GATE_API_TOKEN=fake-api-token VAULT_GATE_WORKER_TOKEN=fake-worker-token >"$tmp/.env.vault-gate"
printf '%s\n' VAULT_GATE_API_TOKEN=fake-api-token VAULT_LOG_READ_ACCESS_KEY=fakereaduser VAULT_LOG_READ_SECRET_KEY=fake-read-secret-for-tests >"$tmp/.env.vault-api"
printf '%s\n' VAULT_GATE_WORKER_TOKEN=fake-worker-token >"$tmp/.env.vault-worker"

"${compose[@]}" up -d minio
for _ in 1 2; do
  "${compose[@]}" run --rm -T vault-setup <"$here/setup.sh"
done
"${compose[@]}" up -d --wait vault-gate vault-node

# 앱 이미지만 바뀐 배포: gate 는 새로 만들어지고 노드는 그대로다.
node_state() { docker inspect -f '{{.Id}} {{.State.StartedAt}}' "$("${compose[@]}" ps -q vault-node)"; }
before=$(node_state)
gate_before=$("${compose[@]}" ps -q vault-gate)
docker tag "$APP_IMAGE" "$second_image"
APP_IMAGE=$second_image "${compose[@]}" up -d --wait vault-gate vault-node
[ "$("${compose[@]}" ps -q vault-gate)" != "$gate_before" ] || fail "gate 가 새 이미지로 바뀌지 않았다"
[ "$(node_state)" = "$before" ] || fail "vault-node 가 다시 만들어졌거나 다시 시작했다"

# 노드에는 이름으로도 주소로도 gate 밖에서 닿지 않는다.
# 노드는 망 둘에 붙는다. gate 와 쓰는 안쪽 망과 노드 혼자 쓰는 바깥 길이다.
ip_on() { docker inspect -f "{{(index .NetworkSettings.Networks \"${project}_$1\").IPAddress}}" "$("${compose[@]}" ps -q vault-node)"; }
inner_ip=$(ip_on vault-node)
outer_ip=$(ip_on vault-out)
[ -n "$inner_ip" ] && [ -n "$outer_ip" ] || fail "vault-node 의 주소를 읽지 못했다"
reach='const net = require("node:net");
const hosts = ["vault-node", ...process.argv.slice(1)];
Promise.all(hosts.map((host) => new Promise((done) => {
  const socket = net.connect({ host, port: 8080, timeout: 2000 });
  socket.on("connect", () => { socket.destroy(); done(host); });
  socket.on("timeout", () => { socket.destroy(); done(""); });
  socket.on("error", () => done(""));
}))).then((found) => { console.log(found.filter(Boolean).length); process.exit(0); });'
[ "$("${compose[@]}" exec -T vault-gate node -e "$reach" "$inner_ip")" = 2 ] || fail "gate 에서 노드에 닿지 않는다"
for service in api worker; do
  [ "$("${compose[@]}" run --rm -T --no-deps --entrypoint node "$service" -e "$reach" "$inner_ip" "$outer_ip")" = 0 ] || fail "$service 에서 노드에 직접 닿는다"
done
# 바깥 길에 붙으면 닿아야 한다. 위아래의 0 이 노드가 그 주소에서 듣지 않아서가 아님을 본다.
[ "$(docker run --rm --network "${project}_vault-out" --entrypoint node "$APP_IMAGE" -e "$reach" "$outer_ip")" = 2 ] || fail "바깥 길에서도 노드에 닿지 않는다"
minio_id=$("${compose[@]}" ps -q minio)
[ "$(docker run --rm --network "container:$minio_id" --entrypoint node "$APP_IMAGE" -e "$reach" "$inner_ip" "$outer_ip")" = 0 ] || fail "minio 에서 노드에 직접 닿는다"

# 업스트림 벡터는 저장소에 두지 않고 고정 커밋에서 받는다.
commit=$(cat "$here/upstream-commit")
curl -fsSL --retry 5 "https://raw.githubusercontent.com/pickle-com/credential-enclave/$commit/protocol/vectors.json" -o "$tmp/vectors.json"

cd "$root"
UPSTREAM_VECTORS=$tmp/vectors.json \
  VAULT_NODE_URL="http://$("${compose[@]}" port vault-gate 8090)" \
  VAULT_GATE_API_TOKEN=fake-api-token VAULT_GATE_WORKER_TOKEN=fake-worker-token \
  VAULT_MINIO_URL="http://$("${compose[@]}" port minio 9000)" \
  VAULT_LOG_NAME=pickle-log \
  VAULT_ROOT_USER=fakeroot VAULT_ROOT_PASSWORD=fake-root-password-for-tests \
  VAULT_READER_USER=fakereaduser VAULT_READER_PASSWORD=fake-read-secret-for-tests \
  VAULT_STOP_MINIO="${compose[*]} stop minio" \
  VAULT_COMPOSE="${compose[*]}" \
  pnpm --filter @pickle/vault exec vitest run tests/node.e2e.test.ts

if "${compose[@]}" logs 2>&1 | grep -qE 'fake-api-key-value-not-real|fake-(api|worker)-token|fake-(node|read)-secret'; then
  fail "로그에 비밀값이 남았다"
fi
echo "✓ vault-gate 확인 통과"
