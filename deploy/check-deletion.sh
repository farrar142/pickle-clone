#!/usr/bin/env bash
# 계정 삭제를 켠 배포의 확인(명세 16 §7). 배포 기계에서 부른다. 1분 안에 끝나고 값·주소를 찍지 않는다.
#   bash deploy/check-deletion.sh
# 프로젝트 이름은 PICKLE_PROJECT(기본 pickle-clone). 스테이징은 PICKLE_PROJECT=pickle-staging.
# 삭제 장부 버킷과 Object Lock, 24시간 넘게 남은 삭제를 본다.
# 종료 코드: 0 모두 통과, 그 밖 실패. 시험: deploy/check_deletion_test.sh
set -uo pipefail

rc=0
# compose 의 오류 글에는 경로·값이 섞일 수 있어 버린다. 항목별 결과는 표준 출력에 나온다.
timeout 50 docker compose -p "${PICKLE_PROJECT:-pickle-clone}" exec -T worker node /app/server/apps/worker/dist/checkDeletionMain.js 2>/dev/null || rc=$?
[ "$rc" = 0 ] || echo "✗ 계정 삭제 확인 실패(worker 가 떠 있는지 본다)" >&2
exit "$rc"
