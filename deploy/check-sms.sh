#!/usr/bin/env bash
# 번호 인증을 켠 배포의 확인(명세 17 §9). 배포 기계에서 부른다. --send 를 주지 않으면 문자를 보내지 않고, .env 의 값을 찍지 않는다.
#   bash deploy/check-sms.sh [<.env 경로>] [--send <번호>]
# ✓ 통과, ✗ 실패, ? 확인 못 함. 종료 코드: 0 실패 없음, 1 실패, 2 .env 를 읽지 못함. 시험: deploy/check_sms_test.sh
# cron 에 걸 수 있다(docs/operations.md 「문자」).
set -uo pipefail
env_file="${PICKLE_DEPLOY_DIR:-.}/.env"
send_to=''
while [ "$#" -gt 0 ]; do
  case "$1" in
    --send) send_to="${2:-}"; [ -n "$send_to" ] || { echo "--send 뒤에 번호를 적는다" >&2; exit 2; }; shift 2 ;;
    *) env_file="$1"; shift ;;
  esac
done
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

provider="$(val SMS_PROVIDER)"
if [ -z "$provider" ]; then
  echo "SMS_PROVIDER 가 비어 있다. 번호 인증을 끈 서버다."
  exit 0
fi

# 1. 환경값(이름만)
[ "$provider" = stub ] || bad "SMS_PROVIDER 를 알 수 없다(번호 인증이 꺼진다)"
[ -n "$(val PHONEBOOK_KEY)" ] || bad "PHONEBOOK_KEY 가 없다(번호 인증이 꺼진다)"
sender="$(val SMS_SENDER)"
[ -z "$sender" ] || [[ "$sender" =~ ^[0-9]{8,11}$ ]] || bad "SMS_SENDER 는 숫자 8~11자리다"
expires="$(val SMS_SENDER_EXPIRES)"
if [ -n "$expires" ]; then
  if at="$(date -d "$expires" +%s 2>/dev/null)"; then
    days=$(((at - $(date +%s)) / 86400))
    if [ "$days" -lt 30 ]; then bad "발신번호 만료까지 ${days}일 남았다"; else ok "발신번호 만료까지 ${days}일"; fi
  else
    bad "SMS_SENDER_EXPIRES 는 YYYY-MM-DD 다"
  fi
fi
[ "$provider" != stub ] || ok "스텁: 문자를 보내지 않고 코드를 api 로그에 남긴다"
[ "$failed" != 0 ] || ok "필수 환경값이 있다"

# 2. api 컨테이너와 나가는 공인 IP(업체에 등록하는 서버 IP)
dc=(docker compose -p pickle-clone)
if ! timeout 5 "${dc[@]}" ps --status running --services 2>/dev/null | grep -qx api; then
  bad "api 가 떠 있지 않다"
  exit 1
fi
ip="$(timeout 15 "${dc[@]}" exec -T api node -e 'fetch(process.argv[1],{signal:AbortSignal.timeout(10000)}).then((r)=>r.text()).then((t)=>console.log(t.trim()))' "${IP_CHECK_URL:-https://api.ipify.org}" 2>/dev/null | tr -d '\r')"
if [[ "$ip" =~ ^[0-9a-fA-F.:]+$ ]]; then ok "api 가 나가는 공인 IP: $ip"; else unknown "api 가 나가는 공인 IP"; fi

# 3. 최근 24시간의 발송 실패. 업체 장애는 잠깐일 수 있어 보지 않는다.
if logs="$(timeout 20 "${dc[@]}" logs --since 24h --no-color api 2>/dev/null)"; then
  found="$(grep -oE '\[sms\] (보내지 못했다: (잔액 부족|업체 거절)|서버 상한)' <<<"$logs" | sort | uniq -c)"
  if [ -z "$found" ]; then ok "최근 24시간에 잔액 부족·거절·서버 상한이 없다"; else bad "최근 24시간의 api 로그:"; echo "$found"; fi
else
  unknown "최근 24시간의 api 로그"
fi

# 4. 시험 문자 한 통. 번호는 명령 인자와 출력에 남기지 않는다.
if [ -n "$send_to" ]; then
  if printf '%s' "$send_to" | timeout 30 "${dc[@]}" exec -T api node /app/server/apps/api/dist/smsTestMain.js; then
    ok "시험 문자를 보냈다"
  else
    bad "시험 문자를 보내지 못했다"
  fi
fi
exit "$failed"
