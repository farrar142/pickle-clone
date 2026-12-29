#!/usr/bin/env bash
# deploy/check-phone.sh 시험 — docker·openssl·iptables·firewall-cmd·nft·sudo 는 목. LiveKit·DB 판정은 server/apps/worker/tests/phoneCheck.test.ts.
#   bash deploy/check_phone_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "docker $*" >>"$CALLS"
echo 'fake-secret-in-stderr' >&2
case "$*" in
  *' ps '*) printf '%s\n' ${MOCK_RUNNING-livekit livekit-redis livekit-sip voice} ;;
  *'hlen nodes') echo "${MOCK_NODES-1}" ;;
  *phoneCheckMain.js) echo '✓ 안쪽 확인'; exit "${MOCK_INNER:-0}" ;;
esac
MOCK
cat >"$tmp/bin/openssl" <<'MOCK'
#!/usr/bin/env bash
echo "openssl $*" >>"$CALLS"
case "$*" in
  *'-connect 127.0.0.1:5061'*) [ -n "${MOCK_CLOSED:-}" ] || printf -- '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n' ;;
  s_client*) exit "${MOCK_CARRIER:-0}" ;;
  *-enddate*) echo 'notAfter=Jan  1 00:00:00 2099 GMT' ;;
  *-checkend*) exit "${MOCK_EXPIRING:-0}" ;;
  verify*) exit "${MOCK_CHAIN:-0}" ;;
esac
MOCK
cat >"$tmp/bin/iptables" <<'MOCK'
#!/usr/bin/env bash
[ -z "${MOCK_NO_ROOT:-}" ] || exit 4
cat "$RULES"
MOCK
cat >"$tmp/bin/firewall-cmd" <<'MOCK'
#!/usr/bin/env bash
case "${MOCK_MASQ:-no}" in
  yes) echo yes ;;
  no) echo no; exit 1 ;;
  off) echo 'FirewallD is not running' >&2; exit 252 ;;
  *) echo 'Authorization failed.' >&2; exit 253 ;;
esac
MOCK
cat >"$tmp/bin/nft" <<'MOCK'
#!/usr/bin/env bash
echo "nft $*" >>"$CALLS"
[ -z "${MOCK_NO_ROOT:-}" ] || { echo 'Operation not permitted (you must be root)' >&2; exit 1; }
[ -f "${NFT_TABLE:-}" ] || { echo 'Error: No such file or directory' >&2; exit 1; }
cat "$NFT_TABLE"
MOCK
cat >"$tmp/bin/sudo" <<'MOCK'
#!/usr/bin/env bash
shift
exec "$@"
MOCK
chmod +x "$tmp/bin/"*

rule() { echo "-A DOCKER-USER ${3:+-s $3 }-p $1 -m conntrack --ctstate DNAT --ctorigdstport $2 --ctdir ORIGINAL -j ${4:-RETURN}"; }
good_rules="$(rule tcp 5061 192.0.2.1/32; rule tcp 5061 '' DROP; rule udp 10000:10100 192.0.2.2/32; rule udp 10000:10100 192.0.2.3/32; rule udp 10000:10100 '' DROP)"
good=(
  PHONE_LINE=sip CALLS_ENABLED=1 LIVEKIT_PUBLIC_URL=wss://fake-secret.test LIVEKIT_API_KEY=fake-secret-app LIVEKIT_API_SECRET=fake-secret-1
  PHONE_CARRIER=koreaaitel PHONE_SIP_HOST=fake-secret-host.test PHONE_SIP_USERNAME=fake-secret-user PHONE_SIP_PASSWORD=fake-secret-pass
  PHONE_SIP_NUMBER=fake-secret-number PHONE_SIP_PUBLIC_IP=192.0.2.9 PHONE_SIP_LIVEKIT_API_KEY=fake-secret-sip PHONE_SIP_LIVEKIT_API_SECRET=fake-secret-2
  PHONE_SIP_ALLOWED_ADDRESSES=192.0.2.1 'PHONE_SIP_MEDIA_ADDRESSES=192.0.2.2/32,192.0.2.3' PHONE_NUMBER_HASH_KEY=fake-secret-hash
  PHONE_SIP_TLS_CERT=/fake-secret.crt PHONE_SIP_TLS_KEY=/fake-secret.key
)

fail=0
run() { # <이름> <기대 종료 코드> <기대 출력> <.env 에 덧붙일 줄> [목 환경…]
  local name="$1" want="$2" text="$3" line="$4" rc=0
  shift 4
  printf '%s\n' "${good[@]}" "$line" >"$tmp/env"
  [ -f "$tmp/rules.next" ] && mv "$tmp/rules.next" "$tmp/rules" || printf '%s\n' "$good_rules" >"$tmp/rules"
  : >"$tmp/calls"
  env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" RULES="$tmp/rules" "$@" bash "$here/check-phone.sh" "$tmp/env" >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" != "$want" ] || ! grep -qF -- "$text" "$tmp/out" || grep -qE 'fake-secret|192\.0\.2\.' "$tmp/out"; then
    fail=1
    echo "실패: $name (rc=$rc)"
    sed 's/^/  | /' "$tmp/out"
  fi
}

run '통과' 0 '? 업체 통화 녹음' ''
grep -q '✗' "$tmp/out" && { fail=1; echo '실패: 통과에 ✗ 가 있다'; }
run '연습 전화' 0 '연습 전화' 'PHONE_LINE=practice'
[ -s "$tmp/calls" ] && { fail=1; echo '실패: 연습 전화에서 확인을 돌렸다'; }
run '빠진 값' 1 '빠진 값: PHONE_SIP_PASSWORD' 'PHONE_SIP_PASSWORD='
run '같은 LiveKit 키' 1 '달라야 한다' 'PHONE_SIP_LIVEKIT_API_KEY=fake-secret-app'
run '꺼진 컨테이너' 1 '✗ livekit-sip 가 떠 있지 않다' '' MOCK_RUNNING='livekit livekit-redis voice'
run 'Redis 에 안 붙음' 1 '✗ LiveKit 이 livekit-redis' '' MOCK_NODES=0
run '안쪽 실패' 1 '✓ 안쪽 확인' '' MOCK_INNER=1
run '안쪽을 못 돌림' 1 '돌리지 못했다' '' MOCK_INNER=125
run '업체 TLS 실패' 1 '✗ 업체 SIP 서버' '' MOCK_CARRIER=1
run '닫힌 SIP 포트' 1 '✗ SIP TLS 5061' '' MOCK_CLOSED=1
run '끝나 가는 인증서' 1 '14일 안에' '' MOCK_EXPIRING=1
run '중간 인증서 없음' 1 '✗ SIP 인증서를 공인 CA' '' MOCK_CHAIN=2
run '발신만' 0 '걸어 온 전화: 꺼짐' 'PHONE_SIP_TLS_CERT='
run '권한 없음' 0 '? DOCKER-USER' '' MOCK_NO_ROOT=1
echo '-A DOCKER-USER -j RETURN' >"$tmp/rules.next"
run '규칙 없음' 1 '✗ DOCKER-USER 에 SIP' ''
grep -v '192\.0\.2\.3' <<<"$good_rules" >"$tmp/rules.next"
run '음성 대역 하나 빠짐' 1 '✗ DOCKER-USER 에 RTP' ''
{ rule udp 10000:10100 '' DROP; grep -v 'udp.*DROP' <<<"$good_rules"; } >"$tmp/rules.next"
run '버리는 줄이 허용보다 앞' 1 '✗ DOCKER-USER 에 RTP' ''
# 방향 없는 DROP 은 응답 패킷까지 버린다. 새 줄이 있어도 옛 줄이 남아 있으면 ✗.
sed '/tcp.*DROP/s/ --ctdir ORIGINAL//' <<<"$good_rules" >"$tmp/rules.next"
run '방향 없는 SIP DROP' 1 '✗ DOCKER-USER 의 SIP(5061) DROP' ''
sed '/udp.*DROP/s/ --ctdir ORIGINAL//' <<<"$good_rules" >"$tmp/rules.next"
run '방향 없는 RTP DROP(음성 대역 비움)' 1 '✗ DOCKER-USER 의 RTP DROP' 'PHONE_SIP_MEDIA_ADDRESSES='
{ echo "$good_rules"; rule tcp 5061 '' DROP | sed 's/ --ctdir ORIGINAL//'; } >"$tmp/rules.next"
run '남은 옛 SIP DROP' 1 '✗ DOCKER-USER 의 SIP(5061) DROP' ''
sed 's/--ctstate DNAT \(.*\) --ctdir ORIGINAL/--ctdir ORIGINAL --ctstate DNAT \1/' <<<"$good_rules" >"$tmp/rules.next"
run '방향이 앞에 찍힘' 0 '✓ DOCKER-USER 에 SIP' ''

# 출발 주소가 바뀌는 호스트(firewalld 의 docker 영역 masquerade)에서만 nft 규칙을 본다.
snat() { echo "		ct status dnat meta l4proto $1 ct original proto-dst $2 snat to ip saddr"; }
{ snat tcp 5061; snat udp 10000-10100; } >"$tmp/nft.good"
snat tcp 5061 >"$tmp/nft.sip"
snat udp 10000-10100 >"$tmp/nft.rtp"
run 'snat 규칙 있음' 0 '✓ 출발 주소를 지키는 nft' '' MOCK_MASQ=yes NFT_TABLE="$tmp/nft.good"
run 'nft 표 없음' 1 '✗ firewalld 의 docker 영역 masquerade' '' MOCK_MASQ=yes
run 'RTP snat 없음' 1 'RTP(10000-10100) 의 snat' '' MOCK_MASQ=yes NFT_TABLE="$tmp/nft.sip"
run 'SIP snat 없음' 1 'SIP(5061) 의 snat' '' MOCK_MASQ=yes NFT_TABLE="$tmp/nft.rtp"
run 'RTP 범위가 다름' 1 'RTP(20000-20100) 의 snat' 'PHONE_SIP_RTP_PORTS=20000-20100' MOCK_MASQ=yes NFT_TABLE="$tmp/nft.good"
run '발신만이면 RTP 만' 0 '✓ 출발 주소를 지키는 nft' 'PHONE_SIP_TLS_CERT=' MOCK_MASQ=yes NFT_TABLE="$tmp/nft.rtp"
run 'nft 를 못 읽음' 0 '? nft' '' MOCK_MASQ=yes MOCK_NO_ROOT=1
run 'masquerade 를 못 물음' 0 '? firewalld' '' MOCK_MASQ=denied
for quiet in MOCK_MASQ=no MOCK_MASQ=off FIREWALL_CMD=no-firewalld; do
  run "$quiet" 0 '✓ 출발 주소가 바뀌지 않는다' '' "$quiet"
  grep -q '^nft ' "$tmp/calls" && { fail=1; echo "실패: $quiet 인데 nft 를 읽었다"; }
done

[ "$fail" = 0 ] && echo 'check_phone_test: 통과'
exit "$fail"
