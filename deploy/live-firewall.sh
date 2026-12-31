#!/usr/bin/env bash
# 직접 조작의 호스트 방화벽(넷째 조각 명세 §7). coturn 과 컴퓨터 컨테이너가 도는 호스트에서 root 로 부른다.
#   sudo LIVE_TURN_IP=<중계 주소> deploy/live-firewall.sh apply    건다(되풀이해도 같다)
#   sudo LIVE_TURN_IP=<중계 주소> deploy/live-firewall.sh status   지금 규칙을 찍는다. 기대와 다르면 1
#   sudo deploy/live-firewall.sh remove                            되돌린다
# PICKLE_FW_MODE=egress 면 작업 컴퓨터의 송신 차단만 건다(직접 조작 없이 — 중계 주소가 필요 없고 작업 풀에서 호스트로는 아무것도 열지 않는다).
# 작업 풀이 기본값(10.240.0.0/16)이 아니면 COMPUTER_NETWORK_SUBNET_POOL 도 준다.
# `fetcher`(열한째 조각 §9)의 두 망도 같은 차단을 제 체인 둘로 건다. 대역이 기본값(10.241.0.0/22, 운영·스테이징의 compose 서브넷)이 아니면 FETCHER_SUBNET_POOL 을 준다.
# 작업 컴퓨터가 닿아야 하는 사설 주소(스테이징의 가짜 가게 등)는 LIVE_FW_ALLOW(쉼표, 주소·CIDR)에 준다.
# 이 호스트에서 직접 듣는 것에 작업 컴퓨터가 닿아야 하면 LIVE_FW_HOST_ALLOW(쉼표, 주소:TCP 포트)에 준다. start.sh 의 스텁(가짜 가게)만 쓴다.
# 건드리는 것은 제 체인들과 거기로 가는 줄뿐이다. 작업 풀·fetcher 대역에서 온 것과 relay 포트에서 나가는 것만 본다.
# 재부팅하면 사라진다 — 부팅 때 apply 를 부른다(docs/operations.md).
set -euo pipefail

pool="${COMPUTER_NETWORK_SUBNET_POOL:-10.240.0.0/16}"
fetch_pool="${FETCHER_SUBNET_POOL:-10.241.0.0/22}"
LIVE_FW_ALLOW="${LIVE_FW_ALLOW:-}"
LIVE_FW_HOST_ALLOW="${LIVE_FW_HOST_ALLOW:-}"
for d in ${LIVE_FW_HOST_ALLOW//,/ }; do
  [[ "$d" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}:[0-9]{1,5}$ ]] || { echo "LIVE_FW_HOST_ALLOW 는 주소:포트 꼴이어야 한다" >&2; exit 2; }
done
# docker-compose.live.yml 의 min-port·max-port 와 같다. 임시 포트 범위(32768-60999) 밖이라 다른 서비스가 쓰지 않는다.
relay=61000:61099
video=8081
ipt="${IPTABLES:-iptables}"
[[ "$pool" =~ /(1[6-9]|2[0-4])$ ]] || { echo "작업 풀은 /16 ~ /24 여야 한다" >&2; exit 2; }
[[ "$fetch_pool" =~ /(1[6-9]|2[0-4])$ ]] || { echo "fetcher 대역은 /16 ~ /24 여야 한다" >&2; exit 2; }

# 체인, 그 체인으로 보내는 곳
fetch_hooks=("PICKLE-FETCH-FWD DOCKER-USER" "PICKLE-FETCH-IN INPUT")
hooks=("PICKLE-FWD DOCKER-USER" "PICKLE-IN INPUT" "PICKLE-OUT OUTPUT" "${fetch_hooks[@]}")
mode="${PICKLE_FW_MODE:-live}"
[ "$mode" != egress ] || hooks=("PICKLE-FWD DOCKER-USER" "PICKLE-IN INPUT" "${fetch_hooks[@]}")

jump_match() {
  case "$1" in
    PICKLE-OUT) echo "-p udp --sport $relay" ;;
    PICKLE-FETCH-*) echo "-s $fetch_pool" ;;
    *) echo "-s $pool" ;;
  esac
}

# 대역의 /24 들(launcher 는 작업마다 하나씩, compose 는 fetcher 의 망마다 하나씩 쓴다).
nets_of() { # nets_of <대역>
  local len="${1#*/}" a b c d count first i n
  IFS=. read -r a b c d <<<"${1%/*}"
  count=$((1 << (24 - len)))
  first=$((((a * 65536 + b * 256 + c) / count) * count))
  for ((i = 0; i < count; i++)); do
    n=$((first + i))
    echo "$((n / 65536)).$((n / 256 % 256)).$((n % 256)).0/24"
  done
}

# 체인의 규칙을 한 줄에 하나씩(순서가 뜻이다).
rules() {
  case "$1" in
    PICKLE-FWD)
      # br_netfilter 가 올라 있으면 같은 작업 네트워크(/24) 안의 통신(worker·live → 컴퓨터)도 여기를 탄다.
      # physdev 매치는 그 모듈을 올려 같은 기계의 다른 서비스까지 바꾸므로 주소로 가린다.
      for net in $(nets_of "$pool"); do echo "-s $net -d $net -j RETURN"; done
      echo "-m conntrack --ctstate ESTABLISHED,RELATED -j RETURN"
      # --ctorigdst: docker 가 게시한 포트는 DOCKER-USER 에서 목적지가 이미 컨테이너 주소라 원래 주소로 본다.
      for d in ${LIVE_FW_ALLOW//,/ }; do echo "-m conntrack --ctorigdst $d -j RETURN"; done
      for d in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16; do echo "-d $d -j DROP"; done # 표준 예약 대역(spec §7). leak-guard:allow
      ;;
    PICKLE-IN)
      echo "-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
      [ "$mode" = egress ] || echo "-p udp --sport $video -d $turn_ip --dport $relay -j ACCEPT"
      for d in ${LIVE_FW_HOST_ALLOW//,/ }; do echo "-p tcp -d ${d%:*} --dport ${d##*:} -j ACCEPT"; done
      echo "-j DROP"
      ;;
    PICKLE-OUT)
      echo "-p udp -d $pool --dport $video -j ACCEPT"
      echo "-p udp -j DROP"
      ;;
    PICKLE-FETCH-FWD)
      for net in $(nets_of "$fetch_pool"); do echo "-s $net -d $net -j RETURN"; done
      echo "-m conntrack --ctstate ESTABLISHED,RELATED -j RETURN"
      for d in ${LIVE_FW_ALLOW//,/ }; do echo "-m conntrack --ctorigdst $d -j RETURN"; done
      for d in 10.0.0.0/8 172.16.0.0/12 192.168.0.0/16 100.64.0.0/10 169.254.0.0/16 192.0.0.0/24 198.18.0.0/15; do echo "-d $d -j DROP"; done # 표준 예약 대역. leak-guard:allow
      ;;
    PICKLE-FETCH-IN)
      echo "-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT"
      echo "-j DROP"
      ;;
  esac
}

# 그 체인으로 가는 줄을 지금 값(풀)과 상관없이 모두 지운다.
unhook() { # unhook <체인> <곳>
  local lines line
  lines="$($ipt -S "$2" | grep -E -- "^-A $2 .*-j $1\$" || true)"
  [ -n "$lines" ] || return 0
  while read -r line; do
    # shellcheck disable=SC2086
    $ipt -D ${line#-A }
  done <<<"$lines"
}

need_turn_ip() {
  [ "$mode" != egress ] || return 0
  turn_ip="${LIVE_TURN_IP:-}"
  [ -n "$turn_ip" ] || { echo "LIVE_TURN_IP 가 없다" >&2; exit 2; }
}

apply() {
  need_turn_ip
  $ipt -S DOCKER-USER >/dev/null || { echo "DOCKER-USER 체인이 없다 — docker 가 뜬 뒤에 부른다(root 필요)" >&2; exit 1; }
  local hook chain parent rule
  for hook in "${hooks[@]}"; do
    read -r chain parent <<<"$hook"
    unhook "$chain" "$parent"
    $ipt -N "$chain" 2>/dev/null || $ipt -F "$chain"
    while read -r rule; do
      # shellcheck disable=SC2086
      $ipt -A "$chain" $rule
    done < <(rules "$chain")
    # shellcheck disable=SC2046
    $ipt -I "$parent" 1 $(jump_match "$chain") -j "$chain"
  done
}

remove() {
  local hook chain parent
  for hook in "${hooks[@]}"; do
    read -r chain parent <<<"$hook"
    unhook "$chain" "$parent"
    if $ipt -S "$chain" >/dev/null 2>&1; then
      $ipt -F "$chain"
      $ipt -X "$chain"
    fi
  done
}

status() {
  need_turn_ip
  local hook chain parent rule ok=0 want got
  for hook in "${hooks[@]}"; do
    read -r chain parent <<<"$hook"
    # shellcheck disable=SC2046
    if ! $ipt -C "$parent" $(jump_match "$chain") -j "$chain" 2>/dev/null; then
      echo "✗ $parent → $chain 줄이 없다"
      ok=1
    fi
    want="$(rules "$chain" | wc -l)"
    got="$($ipt -S "$chain" 2>/dev/null | grep -c '^-A' || true)"
    while read -r rule; do
      # shellcheck disable=SC2086
      $ipt -C "$chain" $rule 2>/dev/null || { echo "✗ $chain 에 없다: $rule"; ok=1; }
    done < <(rules "$chain")
    [ "$got" = "$((want))" ] || { echo "✗ $chain 의 규칙 수가 다르다: $got (기대 $((want)))"; ok=1; }
    $ipt -S "$parent" 2>/dev/null | grep -- "-j $chain\$" || true
    # /24 마다의 줄(많으면 256)은 수만 찍는다.
    $ipt -S "$chain" 2>/dev/null | awk '/-s [0-9.]+\/24 -d [0-9.]+\/24 -j RETURN$/ { n++; next } 1; END { if (n) print "(작업 네트워크 안 RETURN " n "줄)" }' || true
  done
  [ "$ok" != 0 ] || echo "✓ 방화벽 규칙이 걸려 있다"
  return "$ok"
}

case "${1:-}" in
  apply) apply ;;
  remove) remove ;;
  status) status ;;
  *) echo "쓰는 법: live-firewall.sh apply|status|remove" >&2; exit 2 ;;
esac
