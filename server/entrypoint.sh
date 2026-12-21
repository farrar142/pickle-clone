#!/bin/sh
# 공용 이미지의 진입점: 첫 인자가 역할이다(api | worker | launcher).
set -eu
role="${1:-api}"
case "$role" in
  api) exec node /app/server/apps/api/dist/main.js ;;
  worker | launcher)
    echo "$role 진입점은 아직 이 이미지에 없다" >&2
    exit 64
    ;;
  *) exec "$@" ;;
esac
