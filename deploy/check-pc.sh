#!/usr/bin/env bash
# 내 PC 를 켠 배포의 확인(명세 08 §17). 배포 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-pc.sh
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_pc_test.sh
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"

compose=(docker compose -p pickle-clone)

rc=0
# api 와 worker 가 같은 스위치를 받았는지. 값은 견주기만 하고 찍지 않는다. 0 만 끔이다.
switch_of() {
  local value
  value="$(timeout 5 "${compose[@]}" exec -T "$1" sh -c 'printf %s "$PC_ENABLED"' 2>/dev/null)" || return 1
  [ "$(printf %s "$value" | tr -d ' \t\r\n')" = 0 ] && echo off || echo on
}
if api="$(switch_of api)" && worker="$(switch_of worker)" && [ "$api" = "$worker" ]; then
  echo "✓ PC_ENABLED 가 api 와 worker 에 같다"
else
  echo "✗ PC_ENABLED 가 api 와 worker 에 같다"
  rc=1
fi
# compose 의 오류 글에는 경로·값이 섞일 수 있어 버린다. 항목별 결과는 표준 출력에 나온다.
timeout 35 "${compose[@]}" exec -T api node /app/server/apps/api/dist/checkPcMain.js 2>/dev/null || rc=$?
[ "$rc" = 0 ] || echo "✗ 내 PC 확인 실패(api 가 떠 있는지 본다)" >&2
exit "$rc"
