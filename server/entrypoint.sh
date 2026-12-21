#!/bin/sh
# 공용 이미지의 진입점: 첫 인자가 역할이다(api | worker | launcher | migrate).
# launcher 는 아직 구현이 없어 자리만 둔다(배포 흐름이 돌게 대기한다). migrate 는 DB 마이그레이션을 적용하고 끝난다.
set -eu
role="${1:-api}"
case "$role" in
  api) exec node /app/server/apps/api/dist/main.js ;;
  worker) exec node /app/server/apps/worker/dist/main.js ;;
  launcher)
    echo "$role: 아직 구현이 없다 — 대기만 한다"
    exec sleep 2147483647
    ;;
  migrate) exec node /app/server/packages/db/dist/migrate-cli.js ;;
  *) exec "$@" ;;
esac
