#!/bin/sh
# 공용 이미지의 진입점: 첫 인자가 역할이다(api | worker | launcher | migrate).
# worker·launcher·migrate 는 아직 구현이 없어 자리만 둔다(배포 흐름이 돌게 대기하거나 바로 끝난다).
set -eu
role="${1:-api}"
case "$role" in
  api) exec node /app/server/apps/api/dist/main.js ;;
  worker | launcher)
    echo "$role: 아직 구현이 없다 — 대기만 한다"
    exec sleep 2147483647
    ;;
  migrate)
    echo "migrate: 적용할 마이그레이션이 아직 없다"
    ;;
  *) exec "$@" ;;
esac
