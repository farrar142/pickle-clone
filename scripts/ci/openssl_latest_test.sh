#!/usr/bin/env bash
# scripts/ci/openssl_latest.sh 시험. 네트워크 없음.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
echo 'VERSION=3.5.9' >"$tmp/build.sh"

pass=0 fail=0
check() { # 이름, 태그 목록, 기대 출력
  local got
  got="$(printf '%s\n' "$2" | OPENSSL_BUILD_SCRIPT="$tmp/build.sh" bash "$here/openssl_latest.sh" 2>/dev/null | tr '\n' ' ' | sed 's/ $//')" || got=failed
  if [ "$got" = "$3" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "실패: $1 ($got, 기대 $3)"; fi
}
tag() { printf 'abc\trefs/tags/openssl-%s\n' "$@"; }

check '새 판이 있다(수로 비교한다)' "$(tag 3.5.9 3.5.10 3.5.2)" 'pinned=3.5.9 latest=3.5.10 newer=true'
check '고정한 판이 최신' "$(tag 3.5.8 3.5.9 '3.5.9^{}' 3.5.11-beta1)" 'pinned=3.5.9 latest=3.5.9 newer=false'
check '태그가 없으면 실패' '' 'failed'
echo "openssl_latest.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
