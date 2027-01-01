#!/usr/bin/env bash
# deploy/check-sms.sh 시험 — docker 는 목. 문자를 보내지 않는다.
#   bash deploy/check_sms_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "docker $*" >>"$CALLS"
case "$*" in
  *' ps '*) echo "${MOCK_RUNNING-api}" ;;
  *' logs '*) printf '%s\n' "${MOCK_LOGS-}" ;;
  *smsTestMain.js*) cat >>"$CALLS"; echo >>"$CALLS"; exit "${MOCK_SEND:-0}" ;;
  *' exec '*) echo "${MOCK_IP-192.0.2.7}" ;;
esac
MOCK
chmod +x "$tmp/bin/docker"

good=(SMS_PROVIDER=stub PHONEBOOK_KEY=fake-secret-key SMS_SENDER=0200000000 SMS_SENDER_EXPIRES=2099-01-01)
fails=0
out=''
code=0
# run <env 줄...> -- <check-sms.sh 인자...>
run() {
  local lines=()
  while [ "$#" -gt 0 ] && [ "$1" != -- ]; do lines+=("$1"); shift; done
  [ "$#" -eq 0 ] || shift
  printf '%s\n' "${lines[@]}" >"$tmp/.env"
  : >"$tmp/calls"
  out="$(PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" bash "$here/check-sms.sh" "$tmp/.env" "$@" 2>&1)"
  code=$?
}
check() { # check <이름> <종료 코드> <있어야 하는 글>
  if [ "$code" = "$2" ] && grep -qF -- "$3" <<<"$out" && ! grep -qE 'fake-secret|01000000000' <<<"$out"; then
    echo "ok $1"
  else
    echo "실패 $1 (code=$code)"; echo "$out"; fails=1
  fi
}

run "${good[@]}"; check '모두 통과' 0 '192.0.2.7'
run; check '끈 서버' 0 '번호 인증을 끈 서버'
run SMS_PROVIDER=stub; check '연락처 해시 키는 서버가 만든다' 0 '필수 환경값이 있다'
run SMS_PROVIDER=nope PHONEBOOK_KEY=fake-secret-key; check '모르는 값' 1 'SMS_PROVIDER'
run "${good[@]}" SMS_SENDER=02-000; check '발신번호 꼴' 1 'SMS_SENDER'
run "${good[@]}" "SMS_SENDER_EXPIRES=$(date -d '+10 days' +%F)"; check '만료 30일 안' 1 '만료'
MOCK_RUNNING='' run "${good[@]}"; check 'api 가 없다' 1 'api 가 떠 있지 않다'
for line in '[sms] 보내지 못했다: 잔액 부족' '[sms] 보내지 못했다: 업체 거절(rejected) E1' '[sms] 서버 상한에 닿았다'; do
  MOCK_LOGS="$line" run "${good[@]}"; check "로그: $line" 1 '최근 24시간'
done
MOCK_LOGS='[sms] 보내지 못했다: 업체 장애' run "${good[@]}"; check '업체 장애는 실패가 아니다' 0 '✓'
run "${good[@]}" -- --send 01000000000; check '시험 문자' 0 '시험 문자를 보냈다'
grep -q '^01000000000$' "$tmp/calls" || { echo '실패 번호를 표준 입력으로 넘기지 않았다'; fails=1; }
! grep -q 'docker .*01000000000' "$tmp/calls" || { echo '실패 번호가 명령 인자에 있다'; fails=1; }
MOCK_SEND=1 run "${good[@]}" -- --send 01000000000; check '시험 문자 실패' 1 '시험 문자를 보내지 못했다'
exit "$fails"
