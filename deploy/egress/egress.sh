#!/bin/bash
# 작업 컴퓨터의 송신 차단을 이 컴퓨터(Docker Desktop 이면 그 안의 리눅스 VM)의 방화벽에 걸고 지킨다.
# LIVE_TURN_IP 가 있으면 직접 조작의 규칙까지 건다. 재부팅하면 컨테이너가 다시 떠서 다시 건다.
#   egress.sh            걸고, 빠지면 다시 건다
#   egress.sh status     걸려 있으면 0
#   egress.sh remove     되돌린다
set -euo pipefail
[ -n "${LIVE_TURN_IP:-}" ] || export PICKLE_FW_MODE=egress
# docker 가 쓰는 iptables 갈래(nft·legacy)를 고른다. DOCKER-USER 가 있는 쪽이다.
for ipt in iptables-nft iptables-legacy; do
  if "$ipt" -S DOCKER-USER >/dev/null 2>&1; then export IPTABLES="$ipt"; break; fi
done
[ -n "${IPTABLES:-}" ] || { echo "DOCKER-USER 체인이 없다 — 이 도커에서는 송신 차단을 걸 수 없어 작업 컴퓨터를 켜지 않는다" >&2; exit 1; }
if [ "$#" -gt 0 ]; then exec bash /fw.sh "$@"; fi
bash /fw.sh apply
echo "송신 차단을 걸었다($IPTABLES)."
while sleep 30; do
  bash /fw.sh status >/dev/null 2>&1 || bash /fw.sh apply
done
