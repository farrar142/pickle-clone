#!/usr/bin/env bash
# deploy/check-staging-bridge.sh 시험 — docker 는 목이고, 컨테이너 안의 명령은 가짜 다리를 상대로 그대로 돌린다.
#   bash deploy/check_staging_bridge_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
server=
trap '[ -z "$server" ] || kill "$server" 2>/dev/null; rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
if [ "$1" = ps ]; then
  case "$*" in *"service=$MOCK_DOWN "*|*"service=$MOCK_DOWN") exit 0 ;; esac
  echo cid
  exit 0
fi
shift 2
exec "$@"
MOCK
chmod +x "$tmp/bin/docker"

# 가짜 다리: 내부 토큰이 맞으면 답 하나.
node -e '
require("node:http").createServer((req, res) => {
  const ok = req.url === "/v1/messages" && req.headers["x-api-key"] === "fake-bridge-token-0000";
  res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  res.end(ok ? JSON.stringify({ content: [{ type: "text", text: "네" }] }) : "{}");
}).listen(0, "127.0.0.1", function () { require("node:fs").writeFileSync(process.argv[1], String(this.address().port)); });
' "$tmp/port" &
server=$!
for _ in $(seq 50); do [ -s "$tmp/port" ] && break; sleep 0.1; done

fail=0
# 이름, 기대 종료 코드, 마지막 줄에 있어야 할 글, env…
run() {
  local name="$1" want="$2" line="$3" rc=0
  shift 3
  env PATH="$tmp/bin:$PATH" MOCK_DOWN=none DEV_CLOCK_ALLOW=1 DEV_LLM_ALLOW=1 MODEL_BRIDGE_URL="http://127.0.0.1:$(cat "$tmp/port")" \
    MODEL_BRIDGE_TOKEN=fake-bridge-token-0000 CLAUDE_CODE_OAUTH_TOKEN=fake-secret-oauth "$@" bash "$here/check-staging-bridge.sh" >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" != "$want" ] || ! tail -n 1 "$tmp/out" | grep -qF -- "$line" || grep -qE 'fake-secret|fake-bridge-token|127\.0\.0\.1' "$tmp/out"; then
    fail=1
    echo "실패: $name (rc=$rc)"
    sed 's/^/  | /' "$tmp/out"
  fi
}

run '모두 통과' 0 '✓ haiku 부름'
run '다리가 안 떴다' 1 '✗ claude-bridge' MOCK_DOWN=claude-bridge
run '스테이징이 아니다' 1 '✗ worker 가 시험용' DEV_CLOCK_ALLOW=
run '내부 토큰이 없다' 1 '✗ worker 에 다리 설정' MODEL_BRIDGE_TOKEN=
run '구독 토큰이 없다' 1 '✗ 다리에 구독 토큰' CLAUDE_CODE_OAUTH_TOKEN=
run '부름이 안 된다' 1 '✗ haiku 부름' MODEL_BRIDGE_TOKEN=fake-bridge-token-wrong

[ "$fail" = 0 ] && echo '✓ check-staging-bridge 시험 통과'
exit "$fail"
