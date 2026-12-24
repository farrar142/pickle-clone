#!/usr/bin/env bash
# deploy/check-pc.sh 시험 — docker 는 목. 항목별 판정은 server/apps/api/tests/checkPc.test.ts.
#   bash deploy/check_pc_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
echo 'fake-secret-in-stderr' >&2
case "$*" in
  *' sh -c '*) case "$*" in *" worker "*) echo "${MOCK_WORKER-fake-secret-id}" ;; *) echo fake-secret-id ;; esac; exit 0 ;;
esac
exit "$MOCK_RC"
MOCK
chmod +x "$tmp/bin/docker"

fail=0
# 이름, 목의 종료 코드, 인자, 기대 호출
run() {
  : >"$tmp/calls"
  local rc=0
  env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" MOCK_RC="$2" bash "$here/check-pc.sh" $3 >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" != "$2" ] || ! grep -q -- "$4" "$tmp/calls" || grep -q fake-secret "$tmp/out"; then
    fail=1
    echo "실패: $1 (rc=$rc)"
    sed 's/^/  | /' "$tmp/out" "$tmp/calls"
  fi
}

# 값이 다르면 떨어지고 값은 찍지 않는다.
MOCK_WORKER=fake-secret-other
export MOCK_WORKER
: >"$tmp/calls"
rc=0
env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" MOCK_RC=0 bash "$here/check-pc.sh" >"$tmp/out" 2>&1 || rc=$?
if [ "$rc" = 0 ] || ! grep -q '✗ PC_SCREEN_USER_IDS' "$tmp/out" || grep -q fake-secret "$tmp/out"; then
  fail=1
  echo "실패: api·worker 값이 다름 (rc=$rc)"
  sed 's/^/  | /' "$tmp/out"
fi
unset MOCK_WORKER

run '통과' 0 '' '^compose -p pickle-clone exec -T api node .*checkPcMain.js$'
run '항목 실패·컨테이너 없음' 1 '' 'exec -T api'
[ "$fail" = 0 ] && echo 'check_pc_test: 통과'
exit "$fail"
