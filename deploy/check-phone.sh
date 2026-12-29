#!/usr/bin/env bash
# 실제 전화를 켠 배포의 확인(명세 14 §16). 배포 기계에서 부른다. 1분 안에 끝나고 전화를 걸지 않으며 .env 의 값을 찍지 않는다.
#   bash deploy/check-phone.sh [<.env 경로>]
# ✓ 통과, ✗ 실패, ? 확인 못 함. 종료 코드: 0 실패 없음, 1 실패, 2 .env 를 읽지 못함. 시험: deploy/check_phone_test.sh
# LiveKit·DB 쪽 판정은 server/apps/worker/src/voice/phoneCheck.ts.
set -uo pipefail
env_file="${1:-${PICKLE_DEPLOY_DIR:-.}/.env}"
[ -r "$env_file" ] || { echo "읽을 수 없다: .env 파일" >&2; exit 2; }

failed=0
ok() { echo "✓ $*"; }
bad() { echo "✗ $*"; failed=1; }
unknown() { echo "? $*: 확인 못 함"; }
# compose 처럼 마지막 줄이 이기고, 바깥 따옴표는 뗀다.
val() {
  local v
  v="$(sed -n "s/^$1=//p" "$env_file" | tail -n 1 | tr -d '\r')"
  case "$v" in \"*\") v="${v#\"}"; v="${v%\"}" ;; \'*\') v="${v#\'}"; v="${v%\'}" ;; esac
  printf '%s' "$v"
}

if [ "$(val PHONE_LINE)" != sip ]; then
  echo "PHONE_LINE 이 sip 이 아니다. 실제 전화를 걸지 않고 연습 전화를 쓴다(통화가 켜진 배포)."
  exit 0
fi

# 1. 환경값(이름만)
missing=()
for key in LIVEKIT_PUBLIC_URL LIVEKIT_API_KEY LIVEKIT_API_SECRET PHONE_CARRIER PHONE_SIP_HOST PHONE_SIP_USERNAME PHONE_SIP_PASSWORD \
  PHONE_SIP_NUMBER PHONE_SIP_PUBLIC_IP PHONE_SIP_LIVEKIT_API_KEY PHONE_SIP_LIVEKIT_API_SECRET PHONE_SIP_ALLOWED_ADDRESSES PHONE_NUMBER_HASH_KEY; do
  [ -n "$(val "$key")" ] || missing+=("$key")
done
[ "$(val CALLS_ENABLED)" = 1 ] || missing+=(CALLS_ENABLED=1)
if [ "${#missing[@]}" != 0 ]; then
  bad "전화 기능이 꺼진다. 빠진 값: ${missing[*]}"
  exit 1
fi
ok "필수 환경값이 있다"
[ "$(val PHONE_SIP_LIVEKIT_API_KEY)" != "$(val LIVEKIT_API_KEY)" ] || bad "PHONE_SIP_LIVEKIT_API_KEY 는 LIVEKIT_API_KEY 와 달라야 한다"

carrier="$(val PHONE_CARRIER)"
inbound=0
if [ -n "$(val PHONE_SIP_TLS_CERT)" ] && [ -n "$(val PHONE_SIP_TLS_KEY)" ]; then inbound=1; fi

# 2. 컨테이너와 LiveKit·Redis
dc=(docker compose -p pickle-clone)
running="$(timeout 5 "${dc[@]}" ps --status running --services 2>/dev/null)"
for service in livekit livekit-redis livekit-sip voice; do
  if grep -qx "$service" <<<"$running"; then ok "$service 가 떠 있다"; else bad "$service 가 떠 있지 않다"; fi
done
# Redis 를 쓰는 LiveKit 은 `nodes` 해시에 자기를 적는다.
nodes="$(timeout 5 "${dc[@]}" exec -T livekit-redis redis-cli hlen nodes 2>/dev/null | tr -d '\r')"
if [[ "$nodes" =~ ^[1-9][0-9]*$ ]]; then ok "LiveKit 이 livekit-redis 에 붙어 있다"; else bad "LiveKit 이 livekit-redis 에 붙어 있지 않다"; fi

# 3. 트렁크·dispatch rule·남은 분. compose 의 오류 글에는 경로·값이 섞일 수 있어 버린다.
rc=0
timeout 20 "${dc[@]}" exec -T voice node /app/server/apps/worker/dist/voice/phoneCheckMain.js 2>/dev/null || rc=$?
if [ "$rc" != 0 ]; then
  failed=1
  [ "$rc" = 1 ] || echo "✗ voice 안의 확인을 돌리지 못했다"
fi

# 4. 업체 SIP 서버와 TLS. SIP 요청은 보내지 않는다.
if ! command -v openssl >/dev/null || [ "$carrier" = fake ]; then
  unknown "업체 SIP 서버와 TLS 연결"
else
  host="$(val PHONE_SIP_HOST)"
  port="$(val PHONE_SIP_PORT)"
  if timeout 7 openssl s_client -connect "$host:${port:-5061}" -servername "$host" -verify_hostname "$host" -verify_return_error </dev/null >/dev/null 2>&1; then
    ok "업체 SIP 서버와 TLS 로 연결된다"
  else
    bad "업체 SIP 서버와 TLS 연결이 안 된다(PHONE_SIP_HOST·PHONE_SIP_PORT 와 나가는 방화벽)"
  fi
fi

# 5. 걸어 온 전화의 SIP 포트와 인증서. livekit-sip 이 지금 내는 인증서를 본다.
if [ "$inbound" = 0 ]; then
  echo "  걸어 온 전화: 꺼짐(PHONE_SIP_TLS_CERT·PHONE_SIP_TLS_KEY 가 비어 있다)"
elif ! command -v openssl >/dev/null; then
  unknown "SIP 포트와 인증서"
else
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  timeout 5 openssl s_client -connect 127.0.0.1:5061 -showcerts </dev/null 2>/dev/null |
    sed -n '/-----BEGIN CERTIFICATE-----/,/-----END CERTIFICATE-----/p' >"$tmp/served.pem"
  if [ ! -s "$tmp/served.pem" ]; then
    bad "SIP TLS 5061 이 열려 있지 않다"
  else
    ok "SIP TLS 5061 이 열려 있다"
    end="$(openssl x509 -in "$tmp/served.pem" -noout -enddate 2>/dev/null)"
    days=$((($(date -d "${end#notAfter=}" +%s 2>/dev/null || echo 0) - $(date +%s)) / 86400))
    if openssl x509 -in "$tmp/served.pem" -noout -checkend $((14 * 86400)) >/dev/null 2>&1; then
      ok "SIP 인증서가 ${days}일 남았다"
    else
      bad "SIP 인증서가 14일 안에 끝난다. 갱신하고 livekit-sip 을 다시 만든다"
    fi
    if [ "$carrier" = fake ]; then
      unknown "SIP 인증서의 발급자"
    elif openssl verify -untrusted "$tmp/served.pem" "$tmp/served.pem" >/dev/null 2>&1; then
      ok "SIP 인증서가 공인 CA 의 것이고 중간 인증서가 있다"
    else
      bad "SIP 인증서를 공인 CA 로 확인할 수 없다(fullchain 파일을 쓴다)"
    fi
  fi
fi

# 6. DOCKER-USER 의 허용 대역. 규칙의 모양은 docs/operations.md 「실제 전화」.
ipt="${IPTABLES:-iptables}"
if ! rules="$(timeout 5 "$ipt" -S DOCKER-USER 2>/dev/null)" && ! rules="$(timeout 5 sudo -n "$ipt" -S DOCKER-USER 2>/dev/null)"; then
  unknown "DOCKER-USER 허용 대역 규칙(root 로 다시 부른다)"
else
  # <이름> <프로토콜> <포트> <대역들(쉼표)>. 대역마다 허용 줄이 있고 그 뒤에 나머지를 버리는 줄이 있어야 한다.
  allowed() {
    local name="$1" proto="$2" port="$3" address line n drop=0 at
    local -a lines=()
    while read -r line; do
      line=" $line "
      [[ "$line" == *" -p $proto "* && ("$line" == *" --ctorigdstport $port "* || "$line" == *" --dport $port "*) ]] || line=''
      lines+=("$line")
    done <<<"$rules"
    for n in "${!lines[@]}"; do
      [[ "${lines[n]}" == *" -j DROP "* && "${lines[n]}" != *" -s "* ]] && { drop=$((n + 1)); break; }
    done
    for address in ${4//,/ }; do
      [[ "$address" == */* ]] || address="$address/32"
      at=0
      for n in "${!lines[@]}"; do
        [[ "${lines[n]}" == *" -s $address "* && ("${lines[n]}" == *" -j RETURN "* || "${lines[n]}" == *" -j ACCEPT "*) ]] && { at=$((n + 1)); break; }
      done
      if [ "$at" = 0 ] || [ "$drop" = 0 ] || [ "$at" -gt "$drop" ]; then
        bad "DOCKER-USER 에 $name 허용 대역 규칙이 없다"
        return
      fi
    done
    ok "DOCKER-USER 에 $name 허용 대역 규칙이 있다"
  }
  # --ctorigdstport 는 응답 방향 패킷에도 맞는다. 방향 없는 DROP 은 우리 서버의 응답까지 버린다.
  direction() {
    local name="$1" proto="$2" port="$3" line
    while read -r line; do
      line=" $line "
      [[ "$line" == *" -p $proto "* && ("$line" == *" --ctorigdstport $port "* || "$line" == *" --dport $port "*) ]] || continue
      if [[ "$line" == *" -j DROP "* && "$line" != *" --ctdir ORIGINAL "* ]]; then
        bad "DOCKER-USER 의 $name DROP 줄에 --ctdir ORIGINAL 이 없다. 지우고 다시 넣는다"
        return
      fi
    done <<<"$rules"
  }
  media="$(val PHONE_SIP_MEDIA_ADDRESSES)"
  ports="$(val PHONE_SIP_RTP_PORTS)"
  ports="${ports:-10000-10100}"
  direction 'SIP(5061)' tcp 5061
  direction RTP udp "${ports/-/:}"
  [ "$inbound" = 0 ] || allowed 'SIP(5061)' tcp 5061 "$(val PHONE_SIP_ALLOWED_ADDRESSES)"
  if [ -n "$media" ]; then
    allowed RTP udp "${ports/-/:}" "$media"
  else
    unknown "RTP 허용 대역 규칙(PHONE_SIP_MEDIA_ADDRESSES 가 비어 있다)"
  fi
fi

# 7. firewalld 가 Docker 로 가는 연결의 출발 주소를 게이트웨이로 바꾸면 허용 주소와 맞지 않아 걸어 온 전화가 거절된다.
# 그런 호스트는 nft 표 ip pickle_phone 으로 원래 주소를 지킨다(docs/operations.md 「실제 전화」).
fwcmd="${FIREWALL_CMD:-firewall-cmd}"
masquerade() { LC_ALL=C timeout 5 "$@" --zone=docker --query-masquerade 2>&1; }
answer=no
if command -v "$fwcmd" >/dev/null; then
  answer="$(masquerade "$fwcmd")"
  [[ "$answer" =~ ^(yes|no)$|not\ running|INVALID_ZONE ]] || answer="$(masquerade sudo -n "$fwcmd")"
fi
case "$answer" in
  yes)
    if table="$(LC_ALL=C timeout 5 nft list table ip pickle_phone 2>&1)" || table="$(LC_ALL=C timeout 5 sudo -n nft list table ip pickle_phone 2>&1)" ||
      [[ "$table" == *'No such file or directory'* ]]; then
      lost=()
      # <프로토콜> <포트> 의 연결에 snat to ip saddr 를 하는 줄이 있는가.
      kept() { grep -E "(^|[^a-z])$1([^a-z]|$)" <<<"$table" | grep -E "(^|[^0-9-])$2([^0-9-]|$)" | grep -q 'snat to ip saddr'; }
      ports="$(val PHONE_SIP_RTP_PORTS)"
      ports="${ports:-10000-10100}"
      [ "$inbound" = 0 ] || kept tcp 5061 || lost+=('SIP(5061)')
      kept udp "$ports" || lost+=("RTP($ports)")
      if [ "${#lost[@]}" = 0 ]; then
        ok "출발 주소를 지키는 nft 규칙이 있다"
      else
        bad "firewalld 의 docker 영역 masquerade 가 켜져 있는데 nft 표 ip pickle_phone 에 ${lost[*]} 의 snat 규칙이 없다"
      fi
    else
      unknown "nft 표 ip pickle_phone(root 로 다시 부른다)"
    fi
    ;;
  no | *'not running'* | *INVALID_ZONE*) ok "출발 주소가 바뀌지 않는다(firewalld 의 docker 영역 masquerade 없음)" ;;
  *) unknown "firewalld 의 docker 영역 masquerade(root 로 다시 부른다)" ;;
esac

# 8. 업체의 녹음 설정은 조회할 길이 없다.
unknown "업체 통화 녹음 꺼짐(콘솔의 부가서비스 → 통화 녹음, 전화번호 → 번호 상세 → 통화 녹음)"

exit "$failed"
