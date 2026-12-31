#!/usr/bin/env bash
# vault-node 이미지의 태그: 업스트림 커밋과 거기에 넣는 것의 해시. 어느 것이 바뀌어도 새로 짓는다.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
printf '%s-%s\n' "$(cat "$here/upstream-commit")" "$(cat "$here/prepare.sh" "$here/same-service.patch" "$here/same-service.json" | sha256sum | cut -c1-12)"
