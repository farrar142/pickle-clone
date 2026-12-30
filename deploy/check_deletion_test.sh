#!/usr/bin/env bash
# deploy/check-deletion.sh 시험 — docker 는 목. 항목별 판정은 server/apps/worker/tests/account/deletion.test.ts.
#   bash deploy/check_deletion_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
echo 'fake-secret-in-stderr' >&2
exit "$MOCK_RC"
MOCK
chmod +x "$tmp/bin/docker"

fail=0
# 이름, 목의 종료 코드, 기대하는 compose 프로젝트, 더할 환경
run() {
  : >"$tmp/calls"
  local rc=0
  env -u PICKLE_PROJECT PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" MOCK_RC="$2" "${@:4}" bash "$here/check-deletion.sh" >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" != "$2" ] || ! grep -q "^compose -p $3 exec -T worker node .*checkDeletionMain.js\$" "$tmp/calls" || grep -q fake-secret "$tmp/out"; then
    fail=1
    echo "실패: $1 (rc=$rc)"
    sed 's/^/  | /' "$tmp/out" "$tmp/calls"
  fi
}

run '통과' 0 pickle-clone
run '항목 실패·컨테이너 없음' 1 pickle-clone
run '스테이징 프로젝트' 0 pickle-staging PICKLE_PROJECT=pickle-staging
[ "$fail" = 0 ] && echo 'check_deletion_test: 통과'
exit "$fail"
