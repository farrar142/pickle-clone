#!/usr/bin/env bash
# 검사 기계에 apt 패키지를 깐다. 저장소 서버가 멈추면 시도마다 APT_LIMIT 초(기본 60)에서 끊고 세 번까지 다시 받는다. 루트로 돈다.
#   sudo bash scripts/ci/apt_install.sh <패키지>...
set -euo pipefail
[ "$#" -gt 0 ] || { echo "쓰는 법: apt_install.sh <패키지>..." >&2; exit 2; }
export DEBIAN_FRONTEND=noninteractive
limit="${APT_LIMIT:-60}"

for try in 1 2 3; do
  echo "apt 설치 ${try}/3"
  status=0
  # 끊긴 설치가 남긴 것을 먼저 마저 한다. Use-Pty=0: dpkg 가 같은 프로세스 그룹에 남아 timeout 이 함께 끊는다(잠금이 남지 않는다).
  timeout -k 5 "$limit" bash -euc '
    opts=(-q -o Acquire::Retries=2 -o Acquire::http::Timeout=15 -o Acquire::https::Timeout=15 -o DPkg::Lock::Timeout=30 -o Dpkg::Use-Pty=0)
    dpkg --configure -a
    apt-get "${opts[@]}" update
    apt-get "${opts[@]}" install -y --no-install-recommends "$@"
  ' apt "$@" || status=$?
  [ "$status" != 0 ] || exit 0
  echo "apt 설치 ${try}/3 실패(종료코드 ${status}, 124·137 은 ${limit}초 초과)" >&2
done
echo "::error::apt 패키지를 받지 못했다: $*"
exit 1
