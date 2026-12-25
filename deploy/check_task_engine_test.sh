#!/usr/bin/env bash
# deploy/check-task-engine.sh 시험 — docker 는 목. 질의는 server/packages/db/tests/checkTaskEngine.test.ts.
#   bash deploy/check_task_engine_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
echo 'fake-secret-in-stderr' >&2
case "$1" in
  ps)
    all="$*"
    service="${all##*com.docker.compose.service=}"
    [ "${MISSING-}" = "$service" ] || echo "id-$service"
    ;;
  logs) printf '%s\n' "fake-secret-log" ${LOG_LINE-} ;;
  exec)
    case "$*" in
      *psql*)
        cat >/dev/null
        [ -z "${DB_FAIL-}" ] || exit 1
        printf '%s\n' 'engine graph succeeded 30' "done - - ${DONE_N-20}" "card - - ${CARD_N-5}" "no_checkpoint - - ${NO_CP-0}" ${EXTRA+"$EXTRA"}
        ;;
      *) printf '%s' "${IDS-}" ;;
    esac
    ;;
esac
MOCK
chmod +x "$tmp/bin/docker"

pass=0 fail=0
# 이름, 기대 종료 코드, 출력에 있어야 할 줄
run() {
  : >"$tmp/calls"
  local rc=0
  env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" bash "$here/check-task-engine.sh" >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" = "$2" ] && grep -q -- "$3" "$tmp/out" && ! grep -qE 'fake-secret|id-' "$tmp/out"; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $1 (rc=$rc)"
    sed 's/^/  | /' "$tmp/out" "$tmp/calls"
  fi
}

run '통과' 0 '✓ 통과'
run '설정이 비었다' 0 'TASK_GRAPH_USER_IDS: 빔$'
IDS=off run 'off' 0 'TASK_GRAPH_USER_IDS: off$'
IDS='*' run '모두' 0 'TASK_GRAPH_USER_IDS: \*$'
IDS='fake-secret-a, fake-secret-b,' run '목록은 수만' 0 'TASK_GRAPH_USER_IDS: 목록(2명)$'
DONE_N=19 run '끝난 작업이 모자람' 1 '… 모자람'
CARD_N=4 run '카드를 거친 작업이 모자람' 1 '… 모자람'
EXTRA='engine_fail engine_mismatch - 1' run '엔진 실패' 2 '✗ 나쁨'
NO_CP=1 run '체크포인트 없는 대기' 2 '✗ 나쁨'
LOG_LINE=task_engine_mismatch run '로그의 mismatch' 2 'task_engine_mismatch: 1 '
EXTRA='fail error - 2' run '못 가르는 실패' 3 '「못 가름」 2건'
DONE_N=0 EXTRA='fail error - 1' run '못 가르는 실패가 모자람보다 먼저다' 3 '? 확인 필요'
EXTRA='fail model_timeout - 2' run '밖의 원인은 통과' 0 'model_timeout 2 (밖의 원인)'
DB_FAIL=1 run 'DB 를 못 읽음' 4 '확인 못 함'
MISSING=db run 'db 가 없음' 4 '확인 못 함'
MISSING=worker run 'worker 가 없음' 4 '확인 못 함'
echo "check-task-engine.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
