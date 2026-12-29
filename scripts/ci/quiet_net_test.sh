#!/usr/bin/env bash
# scripts/ci/quiet_net.sh 시험 — 따로 만든 netns 안에서만 바꾼다(sudo).
#   bash scripts/ci/quiet_net_test.sh
set -euo pipefail
cd "$(dirname "$0")"
sudo -n unshare -n bash --norc -euc '
  [ ! -e quiet_net.sh ] || bash quiet_net.sh >/dev/null
  ip link add v0 type veth peer name p0
  ip link set v0 up
  ip link set p0 up
  [ -z "$(ip -6 -o addr show dev v0)" ] || { echo "새 veth 에 IPv6 주소가 붙는다" >&2; exit 1; }
'
echo "통과"
