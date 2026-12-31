#!/usr/bin/env bash
# deploy/live-firewall.sh 시험 — iptables 는 목(규칙을 파일에 둔다).
#   bash deploy/live_firewall_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
cat >"$tmp/iptables" <<'MOCK'
#!/usr/bin/env bash
op="$1" chain="${2:-}"
shift 2
has() { [[ "$chain" =~ ^(INPUT|OUTPUT)$ ]] || grep -qx -- "-N $chain" "$RULES"; }
case "$op" in
  -S) has || exit 1; grep -E -- "^-[NA] $chain( |\$)" "$RULES" || true ;;
  -N) has && exit 1; echo "-N $chain" >>"$RULES" ;;
  -A) has || exit 1; echo "-A $chain $*" >>"$RULES" ;;
  -I) has || exit 1; shift; { echo "-A $chain $*"; cat "$RULES"; } >"$RULES.new"; mv "$RULES.new" "$RULES" ;;
  -C) grep -qxF -- "-A $chain $*" "$RULES" ;;
  -D) grep -qxF -- "-A $chain $*" "$RULES" || exit 1
      awk -v l="-A $chain $*" '$0 == l && !done { done = 1; next } 1' "$RULES" >"$RULES.new"; mv "$RULES.new" "$RULES" ;;
  -F) grep -v -- "^-A $chain " "$RULES" >"$RULES.new"; mv "$RULES.new" "$RULES" ;;
  -X) grep -vx -- "-N $chain" "$RULES" >"$RULES.new"; mv "$RULES.new" "$RULES" ;;
  *) exit 2 ;;
esac
MOCK
chmod +x "$tmp/iptables"
export IPTABLES="$tmp/iptables" RULES="$tmp/rules" LIVE_TURN_IP=192.0.2.5
# 규칙이 /24 마다 하나라 시험의 풀은 작게 둔다(기본 /16 은 한 번만 본다).
export COMPUTER_NETWORK_SUBNET_POOL=10.240.0.0/22
others=$'-A INPUT -p tcp --dport 22 -j ACCEPT\n-N DOCKER-USER\n-A DOCKER-USER -s 172.20.0.0/16 -j ACCEPT'
echo "$others" >"$RULES"
fw() { bash "$here/live-firewall.sh" "$@" >"$tmp/out" 2>&1; }

pass=0 fail=0
ok() { # ok <이름> <명령…>
  local name="$1"
  shift
  if "$@"; then pass=$((pass + 1)); else
    fail=$((fail + 1)); echo "실패: $name"; sed 's/^/  | /' "$tmp/out" "$RULES"
  fi
}
not() { ! "$@"; }

ok '걸기 전 status 는 실패' not fw status
ok '걸기' fw apply
ok '건 뒤 status 는 성공' fw status
once="$(sort "$RULES")"
ok '되풀이' fw apply
ok '되풀이해도 같다' [ "$(sort "$RULES")" = "$once" ]
ok '작업 풀 출발만 다룬다' [ "$(grep -cE '^-A (INPUT|DOCKER-USER) -s 10\.240\.0\.0/22 -j PICKLE-' "$RULES")" = 2 ]
ok 'fetcher 대역에도 걸린다' [ "$(grep -cE '^-A (INPUT|DOCKER-USER) -s 10\.241\.0\.0/22 -j PICKLE-FETCH-' "$RULES")" = 2 ]
ok 'fetcher 는 사설 대역에 못 간다' grep -qxF -- '-A PICKLE-FETCH-FWD -d 192.168.0.0/16 -j DROP' "$RULES"
ok 'fetcher 는 서버에 못 간다' grep -qxF -- '-A PICKLE-FETCH-IN -j DROP' "$RULES"
ok 'fetcher 와 worker 는 같은 망 안에서 통한다' [ "$(grep -cE '^-A PICKLE-FETCH-FWD -s (10\.241\.[0-3]\.0/24) -d \1 -j RETURN$' "$RULES")" = 4 ]
ok 'OUTPUT 은 relay 포트에서 나가는 것만' grep -qxF -- '-A OUTPUT -p udp --sport 61000:61099 -j PICKLE-OUT' "$RULES"
ok '호스트로는 영상 → relay 만' grep -qxF -- '-A PICKLE-IN -p udp --sport 8081 -d 192.0.2.5 --dport 61000:61099 -j ACCEPT' "$RULES"
ok 'br_netfilter 를 올리는 physdev 매치를 쓰지 않는다' not grep -q physdev "$RULES"
ok '작업 /24 마다 같은 망 안의 통신을 둔다' [ "$(grep -cE '^-A PICKLE-FWD -s (10\.240\.[0-3]\.0/24) -d \1 -j RETURN$' "$RULES")" = 4 ]
ok '상태가 없는 규칙을 알아챈다' "$IPTABLES" -D PICKLE-IN -j DROP
ok '빠진 규칙이 있으면 status 실패' not fw status
ok '풀을 바꿔 다시 걸기' env COMPUTER_NETWORK_SUBNET_POOL=10.99.0.0/16 bash "$here/live-firewall.sh" apply
ok '옛 풀의 줄이 남지 않는다' not grep -q '10\.240\.' "$RULES"
ok '기본 풀(/16)은 256 줄' env -u COMPUTER_NETWORK_SUBNET_POOL bash "$here/live-firewall.sh" apply
ok '256 줄' [ "$(grep -cE '^-A PICKLE-FWD -s 10\.240\.[0-9]+\.0/24 ' "$RULES")" = 256 ]
ok '/8 풀은 거절한다' not env COMPUTER_NETWORK_SUBNET_POOL=10.0.0.0/8 bash "$here/live-firewall.sh" apply
ok '되돌리기' fw remove
ok '되돌리면 남의 규칙만 남는다' [ "$(sort "$RULES")" = "$(sort <<<"$others")" ]
ok '두 번 되돌려도 된다' fw remove
ok '사설 예외와 함께 걸기' env LIVE_FW_ALLOW=198.51.100.9,10.1.2.0/24 bash "$here/live-firewall.sh" apply
ok '예외는 거절보다 앞' [ "$(grep -E '^-A PICKLE-FWD .*(ctorigdst|-d 10\.0\.0\.0/8)' "$RULES" | awk '{print $NF}' | tr '\n' ' ')" = 'RETURN RETURN DROP ' ]
ok '중계 주소 없이는 걸지 않는다' not env -u LIVE_TURN_IP bash "$here/live-firewall.sh" apply
ok '호스트 예외와 함께 걸기' env LIVE_FW_HOST_ALLOW=198.51.100.9:8091 bash "$here/live-firewall.sh" apply
ok '그 주소의 TCP 포트 하나만 받는다' grep -qxF -- '-A PICKLE-IN -p tcp -d 198.51.100.9 --dport 8091 -j ACCEPT' "$RULES"
ok '호스트 예외는 거절보다 앞' [ "$(grep -E '^-A PICKLE-IN .*(--dport 8091|-j DROP$)' "$RULES" | awk '{print $NF}' | tr '\n' ' ')" = 'ACCEPT DROP ' ]
ok '게시 포트의 예외는 열지 않는다' not grep -q ctorigdst "$RULES"
ok '포트 없는 호스트 예외는 거절' not env LIVE_FW_HOST_ALLOW=198.51.100.9 bash "$here/live-firewall.sh" apply
# 송신 차단만(직접 조작 없는 서버): 중계 주소 없이 걸리고 호스트로는 아무것도 열지 않는다.
echo "$others" >"$RULES"
eg() { env -u LIVE_TURN_IP PICKLE_FW_MODE=egress bash "$here/live-firewall.sh" "$@" >"$tmp/out" 2>&1; }
ok '송신 차단만 걸기' eg apply
ok '송신 차단만 status' eg status
ok '사설 대역을 버린다' grep -qxF -- '-A PICKLE-FWD -d 10.0.0.0/8 -j DROP' "$RULES"
ok '호스트로는 아무것도 열지 않는다' not grep -qE '^-A PICKLE-IN .*-p udp' "$RULES"
ok 'relay 줄이 없다' not grep -q PICKLE-OUT "$RULES"
ok '되돌리기' eg remove
ok '남는 것이 없다' not grep -q PICKLE "$RULES"

# fetcher 를 더해도 작업 컴퓨터의 차단(체인 셋과 거기로 가는 줄)은 앞과 글자까지 같다. 기대값은 fetcher 가 생기기 전 스크립트의 출력이다.
computer_rules() { grep -E -- 'PICKLE-(FWD|IN|OUT)( |$)' "$RULES" | sort | sha256sum | cut -c1-16; }
computer() { env COMPUTER_NETWORK_SUBNET_POOL=10.240.0.0/22 LIVE_FW_ALLOW=198.51.100.9 PICKLE_FW_MODE="$1" bash "$here/live-firewall.sh" apply >"$tmp/out" 2>&1; }
echo "$others" >"$RULES"
ok '직접 조작 걸기' computer live
ok '직접 조작: 컴퓨터 규칙이 그대로' [ "$(computer_rules)" = 91586ac8c5b64893 ]
echo "$others" >"$RULES"
ok '송신 차단 걸기' computer egress
ok '송신 차단: 컴퓨터 규칙이 그대로' [ "$(computer_rules)" = d487a47b08fcca44 ]

echo "live-firewall.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
