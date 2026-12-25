#!/usr/bin/env bash
# 이미지 다이제스트 검사 — 추적 파일의 `@sha256:` 뒤가 정확히 소문자 16진수 64자인지 본다(손으로 옮기다 틀린 값을 잡는다).
#   bash scripts/ci/check_digests.sh            이 저장소를 검사한다
#   ROOT=<git 폴더> bash scripts/ci/check_digests.sh   다른 git 저장소를 검사한다(시험용)
set -uo pipefail
root="${ROOT:-$(cd "$(dirname "$0")/../.." && pwd)}"
# git grep·grep 은 1 이 「없음」이고 그보다 크면 검사를 못 한 것이라 통과가 아니라 실패다. -P 는 쓰지 않는다(macOS grep 에 없다).
cannot() {
  echo "✗ 다이제스트 검사를 할 수 없다(도구가 실패했다)" >&2
  exit 2
}
found="$(git -C "$root" grep -n -I -o -E '@sha256:[0-9A-Za-z]*' -- . ':!scripts/ci/check_digests.sh' ':!scripts/ci/check_digests_test.sh' ':!scripts/ci/compose_check.sh' ':!pnpm-lock.yaml')"
[ $? -le 1 ] || cannot
bad=""
if [ -n "$found" ]; then
  bad="$(printf '%s\n' "$found" | grep -v -E '@sha256:[0-9a-f]{64}$')"
  [ $? -le 1 ] || cannot
fi
if [ -n "$bad" ]; then
  echo "✗ 다이제스트가 64자 16진수가 아니다:" >&2
  echo "$bad" | awk -F'@sha256:' '{ printf "    %s (%d자)\n", $1, length($2) }' >&2
  exit 1
fi
echo "✓ 다이제스트 검사 통과"
