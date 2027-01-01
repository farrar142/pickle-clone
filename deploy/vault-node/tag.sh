#!/usr/bin/env bash
# vault-node 이미지의 태그: 업스트림 커밋과 거기에 넣는 것의 해시. 어느 것이 바뀌어도 새로 짓는다.
#   tag.sh            운영·기본 이미지 `…-vault-node:<태그>`
#   tag.sh --test-ca  시험·스테이징 전용 이미지 `ghcr.io/<저장소>:<태그>` (test-ca.patch 를 더 넣는다)
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
plain=$(printf '%s-%s' "$(cat "$here/upstream-commit")" "$(cat "$here/prepare.sh" "$here/same-service.patch" "$here/same-service.json" | sha256sum | cut -c1-12)")
case "${1:-}" in
  '') printf '%s\n' "$plain" ;;
  --test-ca) printf 'vault-node-testca-%s-%s\n' "$plain" "$(sha256sum <"$here/test-ca.patch" | cut -c1-12)" ;;
  *) echo "모르는 인자: $1" >&2; exit 2 ;;
esac
