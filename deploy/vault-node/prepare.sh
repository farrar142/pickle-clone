#!/usr/bin/env bash
# 받아 온 업스트림 소스에 이 저장소의 변경(같은 서비스의 나라별 사이트)을 넣는다: prepare.sh <업스트림 디렉터리>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
cp "$here/same-service.json" "$1/protocol/src/same-service.json"
git -C "$1" apply "$here/same-service.patch"
