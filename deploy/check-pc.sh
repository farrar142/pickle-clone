#!/usr/bin/env bash
# 내 PC 를 켠 배포의 확인(명세 08 §17). 배포 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-pc.sh
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_pc_test.sh
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"

compose=(docker compose -p pickle-clone)

rc=0
# api 와 worker 가 같은 사용자를 켰는지. 값은 견주기만 하고 찍지 않는다.
ids_of() {
  timeout 5 "${compose[@]}" exec -T "$1" sh -c "printf '%s' \"\$$2\"" 2>/dev/null | tr ',' '\n' | tr -d ' \t\r' | sed '/^$/d' | sort -u
}
for name in PC_USER_IDS PC_SCREEN_USER_IDS; do
  if api="$(ids_of api "$name")" && worker="$(ids_of worker "$name")" && [ "$api" = "$worker" ]; then
    echo "✓ $name 가 api 와 worker 에 같다"
  else
    echo "✗ $name 가 api 와 worker 에 같다"
    rc=1
  fi
done
# compose 의 오류 글에는 경로·값이 섞일 수 있어 버린다. 항목별 결과는 표준 출력에 나온다.
timeout 35 "${compose[@]}" exec -T api node /app/server/apps/api/dist/checkPcMain.js 2>/dev/null || rc=$?
[ "$rc" = 0 ] || echo "✗ 내 PC 확인 실패(api 가 떠 있는지 본다)" >&2
exit "$rc"
