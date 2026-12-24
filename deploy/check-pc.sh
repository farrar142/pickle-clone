#!/usr/bin/env bash
# 내 PC 를 켠 배포의 확인(명세 08 §17). 배포 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-pc.sh         # 운영
#   bash deploy/check-pc.sh self    # 셀프 서버(compose.self.yaml)
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_pc_test.sh
set -uo pipefail
repo="$(cd "$(dirname "$0")/.." && pwd)"

case "${1:-}" in
  '') compose=(docker compose -p pickle-clone) ;;
  self) compose=(docker compose -f "$repo/compose.self.yaml") ;;
  *) echo "쓰는 법: check-pc.sh [self]" >&2; exit 2 ;;
esac

rc=0
# compose 의 오류 글에는 경로·값이 섞일 수 있어 버린다. 항목별 결과는 표준 출력에 나온다.
timeout 55 "${compose[@]}" exec -T api node /app/server/apps/api/dist/checkPcMain.js 2>/dev/null || rc=$?
[ "$rc" = 0 ] || echo "✗ 내 PC 확인 실패(api 가 떠 있는지 본다)" >&2
exit "$rc"
