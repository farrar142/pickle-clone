#!/usr/bin/env bash
# 검사 기계에서 새로 생기는 인터페이스에 IPv6 링크 로컬 주소가 붙지 않게 한다. 컨테이너의 veth 에 주소가 붙으면
# 같은 기계의 Chromium 이 진행 중인 요청을 net::ERR_NETWORK_CHANGED 로 끊는다. 루트로 돈다.
#   bash scripts/ci/quiet_net.sh [0|1]   (기본 1, 이전 값을 찍는다)
set -euo pipefail
f=/proc/sys/net/ipv6/conf/default/disable_ipv6
cat "$f"
echo "${1:-1}" >"$f"
