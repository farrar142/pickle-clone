#!/usr/bin/env bash
# 이미지에 실린 것만으로 뜨는가 — 역할마다 진입점으로 띄워 못 찾는 모듈이 있으면 실패한다.
# 설정이 없어 스스로 끝나거나 가만히 떠 있는 것은 괜찮다.
#   bash scripts/ci/image_boot_check.sh <image> <role>...
set -euo pipefail
[ "$#" -ge 2 ] || { echo "쓰는 법: image_boot_check.sh <image> <role>..." >&2; exit 2; }
image="$1"
shift
for role in "$@"; do
  status=0
  out="$(timeout 20 docker run --rm --init --network none "$image" "$role" 2>&1)" || status=$?
  printf '== %s (종료 %s)\n%s\n' "$role" "$status" "$out"
  # 125~127 은 docker 가 컨테이너를 못 띄운 것이다.
  case "$status" in 125 | 126 | 127) echo "실패: $role 을 띄우지 못했다" >&2; exit 1 ;; esac
  if grep -qE 'MODULE_NOT_FOUND|Cannot find (package|module)' <<<"$out"; then
    echo "실패: $role 이 이미지에 없는 모듈을 불러온다" >&2
    exit 1
  fi
done
