#!/usr/bin/env bash
# deploy/deploy.sh 시험 — docker 는 목(호출만 기록). 단계 순서와 종료 코드 규약을 본다.
#   bash deploy/deploy_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
deploy="$here/deploy.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/dir"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
echo "${COMPUTER_IMAGE-.env}" >>"$CALLS.image"
# FAIL_ON 이 인자에 들어 있으면 그 호출이 실패한다. FLAKY=1 이면 처음 한 번만. FAIL_MSG 는 그때 stderr 에 남길 말.
if [ -n "${FAIL_ON:-}" ] && [[ " $* " == *"$FAIL_ON"* ]]; then
  if [ -z "${FLAKY:-}" ] || [ ! -e "$CALLS.failed" ]; then
    : >"$CALLS.failed"
    [ -z "${FAIL_MSG:-}" ] || echo "$FAIL_MSG" >&2
    exit 7
  fi
fi
# 떠 있는 voice 컨테이너의 id(OLD_VOICE).
if [[ " $* " == *" ps -aq voice " ]] && [ -n "${OLD_VOICE:-}" ]; then printf '%s\n' $OLD_VOICE; fi
exit 0
MOCK
# 쉬지 않고 몇 초였는지만 남긴다.
cat >"$tmp/bin/sleep" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS.sleep"
MOCK
chmod +x "$tmp/bin/docker" "$tmp/bin/sleep"

pass=0 fail=0
# 이름, 기대 종료코드, 기대 호출 줄 수, FAIL_ON, [APP_IMAGE 비움]
run() {
  local name="$1" want_rc="$2" want_calls="$3" fail_on="$4" app="${5-ghcr.io/example/app:abc}"
  : >"$tmp/calls"
  : >"$tmp/calls.sleep"
  rm -f "$tmp/calls.failed"
  local rc=0
  env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" FAIL_ON="$fail_on" APP_IMAGE="$app" PICKLE_DEPLOY_DIR="$tmp/dir" \
    bash "$deploy" >"$tmp/out" 2>&1 || rc=$?
  local calls
  calls="$(wc -l <"$tmp/calls" | tr -d ' ')"
  if [ "$rc" = "$want_rc" ] && [ "$calls" = "$want_calls" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $name (rc=$rc 기대 $want_rc, 호출 $calls 기대 $want_calls)"
    sed 's/^/  | /' "$tmp/out" "$tmp/calls"
  fi
}

run '전부 성공' 0 8 ''
# 호출 순서
expected=$'pull api extractor db redis minio vault-node\n--profile prefetch pull computer-image\nup -d --wait db redis minio\nrun --rm -T vault-setup\nrun --rm api migrate\nup -d --wait fetcher extractor\nstop worker\nup -d --wait vault-gate vault-node api worker launcher extractor'
: >"$tmp/calls"
env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" APP_IMAGE=x PICKLE_DEPLOY_DIR="$tmp/dir" bash "$deploy" >/dev/null 2>&1
got="$(sed -E 's/^compose -p pickle-clone (-f [^ ]+ )+--project-directory [^ ]+ //' "$tmp/calls")"
if [ "$got" = "$expected" ]; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo "실패: 단계 순서"; printf '  | %s\n' "$got"
fi
# 교체 전 실패는 1 이고 뒤 단계를 부르지 않는다
# 받기는 모두 3번까지. 끝내 안 되면 뒤 단계를 부르지 않는다
slept() { tr '\n' ' ' <"$tmp/calls.sleep"; }
check() { # 이름, 조건 명령
  local name="$1"
  shift
  if "$@"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "실패: $name"; sed 's/^/  | /' "$tmp/out" "$tmp/calls"; fi
}
run 'pull 끝내 실패' 1 3 'pull api'
check '끝내 실패하면 두 번 쉰다' [ "$(slept)" = '5 10 ' ]
run '컴퓨터 이미지 pull 끝내 실패' 1 4 'pull computer-image'
FLAKY=1 run 'pull 이 한 번 끊기고 성공' 0 9 'pull api'
check '다시 받은 것을 한 줄 남긴다' [ "$(grep -c '다시 받는다(2/3)' "$tmp/out")" = 1 ]
FLAKY=1 run '컴퓨터 이미지 pull 이 한 번 끊기고 성공' 0 9 'pull computer-image'
for message in 'manifest unknown' 'pull access denied' 'unauthorized: authentication required' 'failed to resolve reference: not found'; do
  FAIL_MSG="$message" run "다시 해도 같은 실패: $message" 1 1 'pull api'
  check "쉬지 않고 docker 의 말은 그대로: $message" [ "$(slept)|$(grep -c "$message" "$tmp/out")" = '|1' ]
done
PICKLE_PULL_RETRY_SECONDS=0 run '늘어나는 시간의 한도' 1 1 'pull api'
run '인프라 올림 실패' 1 3 'up -d --wait db'
run '버킷 단계 실패' 1 4 'vault-setup'
run '마이그레이션 실패' 1 5 'api migrate'
# 교체 중 실패는 2
run 'fetcher 올림 실패' 1 6 'up -d --wait fetcher'
run 'worker 내림 실패' 2 7 'stop worker'
run '교체 실패' 2 8 'up -d --wait vault-gate'
run 'APP_IMAGE 없음' 1 0 '' ''
echo 'COMPOSE_PROFILES=claude-bridge' >"$tmp/dir/.env"
run '다리를 켠 배포' 0 8 ''
if grep -q 'pull .*claude-bridge$' "$tmp/calls" && grep -q 'up .*launcher extractor claude-bridge$' "$tmp/calls" && ! grep -q build "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: 다리는 짓지 않고 받아서 올린다'; sed 's/^/  | /' "$tmp/calls"
fi
# 직접 조작: LIVE_PUBLIC_URL 이 있을 때만 겹쳐 live·coturn 을 올린다
printf 'LIVE_PUBLIC_URL=\nLIVE_TURN_IP=192.0.2.1\n' >"$tmp/dir/.env"
run '직접 조작이 꺼진 배포' 0 8 ''
if ! grep -qE 'docker-compose\.live\.yml| live( |$)|coturn' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: LIVE_PUBLIC_URL 이 비면 지금처럼 배포한다'; sed 's/^/  | /' "$tmp/calls"
fi
live_env() {
  printf '%s=x\n' LIVE_PUBLIC_URL LIVE_INTERNAL_TOKEN LIVE_TURN_URLS LIVE_TURN_SECRET LIVE_TURN_IP LIVE_REDIS_PASSWORD LIVE_REDIS_ADMIN_PASSWORD >"$tmp/dir/.env"
}
live_env
run '직접 조작을 켠 배포' 0 8 ''
if [ "$(grep -c 'docker-compose\.live\.yml' "$tmp/calls")" = 8 ] && grep -q 'pull .* coturn$' "$tmp/calls" && grep -q 'up .* launcher extractor live coturn$' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: 켠 배포는 live·coturn 을 받고 올린다'; sed 's/^/  | /' "$tmp/calls"
fi
grep -v '^LIVE_REDIS_ADMIN_PASSWORD=' "$tmp/dir/.env" >"$tmp/env" && mv "$tmp/env" "$tmp/dir/.env"
run '직접 조작의 값이 빠지면 아무것도 바꾸지 않는다' 1 0 ''
# 통화: LIVEKIT_PUBLIC_URL 이 있을 때만 겹쳐 livekit·voice 를 올린다
printf 'LIVEKIT_PUBLIC_URL=\nCALLS_ENABLED=1\n' >"$tmp/dir/.env"
run '통화가 꺼진 배포' 0 8 ''
if ! grep -qE 'docker-compose\.voice\.yml|livekit| voice( |$)' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: LIVEKIT_PUBLIC_URL 이 비면 지금처럼 배포한다'; sed 's/^/  | /' "$tmp/calls"
fi
printf '%s=x\n' LIVEKIT_PUBLIC_URL LIVEKIT_API_KEY LIVEKIT_API_SECRET >"$tmp/dir/.env"
run '통화를 켠 배포' 0 9 ''
if [ "$(grep -c 'docker-compose\.voice\.yml' "$tmp/calls")" = 9 ] && grep -q 'pull .* livekit voice$' "$tmp/calls" && grep -q 'up .* launcher extractor livekit voice$' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: 켠 배포는 livekit·voice 를 받고 올린다'; sed 's/^/  | /' "$tmp/calls"
fi
# 떠 있는 voice 는 새 것을 옆에 띄운 뒤에 내리고(하던 통화를 기다린다), 그다음에 worker 를 내린다(#1195)
OLD_VOICE='aaa bbb' run '통화 중일 수 있는 voice 를 바꾸는 배포' 0 12 ''
got="$(sed -E 's/^compose -p pickle-clone (-f [^ ]+ )+--project-directory [^ ]+ //' "$tmp/calls" | sed -n '7,11p')"
check '새 voice → 옛 voice 기다려 내림 → worker' [ "$got" = $'ps -aq voice\nup -d --no-deps --no-recreate --scale voice=3 voice\nstop -t 390 aaa bbb\nrm aaa bbb\nstop worker' ]
OLD_VOICE=aaa run '옛 voice 를 못 내리면 멈춘다' 2 9 'stop -t'
OLD_VOICE=aaa run '새 voice 를 못 띄우면 옛 것을 내리지 않는다' 2 8 '--scale'
printf '%s=x\n' LIVEKIT_PUBLIC_URL LIVEKIT_API_KEY >"$tmp/dir/.env"
run '통화의 키가 빠지면 아무것도 바꾸지 않는다' 1 0 ''
# 실제 전화: PHONE_LINE=sip 일 때만 sip 프로필을 올린다. 남아 있는 수신 인증서 값은 무시한다
printf '%s=x\n' LIVEKIT_PUBLIC_URL LIVEKIT_API_KEY LIVEKIT_API_SECRET PHONE_SIP_LIVEKIT_API_KEY PHONE_SIP_LIVEKIT_API_SECRET PHONE_SIP_PUBLIC_IP >"$tmp/dir/.env"
echo 'PHONE_LINE=sip' >>"$tmp/dir/.env"
run '실제 전화를 켠 배포' 0 9 ''
if grep -q -- '--profile sip .*up .* launcher extractor livekit-redis livekit-sip livekit voice$' "$tmp/calls" && ! grep -q 'sip-inbound' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: 실제 전화는 sip 프로필을 올리고 수신 포트를 열지 않는다'; sed 's/^/  | /' "$tmp/calls"
fi
printf '%s=x\n' PHONE_SIP_TLS_CERT PHONE_SIP_TLS_KEY >>"$tmp/dir/.env"
run '옛 수신 인증서 값이 남은 배포' 0 9 ''
if ! grep -q 'sip-inbound' "$tmp/calls"; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo '실패: 옛 인증서 값이 있어도 수신 설정을 겹치지 않는다'; sed 's/^/  | /' "$tmp/calls"
fi
grep -v '^PHONE_SIP_LIVEKIT_API_SECRET=' "$tmp/dir/.env" >"$tmp/env" && mv "$tmp/env" "$tmp/dir/.env"
run '실제 전화의 키가 빠지면 아무것도 바꾸지 않는다' 1 0 ''
# 컴퓨터 이미지: .env 의 옛 headless 값은 버리고 compose 기본값을, 다른 값은 그대로 둔다
# 개발용 앱 스킴 값이 있으면 아무것도 바꾸지 않고, 값은 찍지 않는다
for line in 'IOS_DEV_APP_SCHEME=secretname-dev' 'export IOS_DEV_APP_SCHEME="secretname-dev"' "IOS_DEV_APP_SCHEME = ' secretname-dev'"; do
  echo "$line" >"$tmp/dir/.env"
  run "개발용 앱 스킴: $line" 1 0 ''
  check "값을 찍지 않는다: $line" [ "$(grep -c secretname "$tmp/out")" = 0 ]
done
for line in 'IOS_DEV_APP_SCHEME=' 'IOS_DEV_APP_SCHEME=""' 'IOS_DEV_APP_SCHEME= # 비움' '# IOS_DEV_APP_SCHEME=secretname-dev'; do
  echo "$line" >"$tmp/dir/.env"
  run "빈 개발용 앱 스킴: $line" 0 8 ''
done

echo 'COMPUTER_IMAGE=docker.io/onkernel/chromium-headless:old' >"$tmp/dir/.env"
: >"$tmp/calls.image"
run '옛 headless 값' 0 8 ''
if [ "$(sort -u "$tmp/calls.image")" = '' ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo '실패: 옛 headless 값은 빈 값으로 덮는다'; fi
echo 'COMPUTER_IMAGE=ghcr.io/example/app:v1' >"$tmp/dir/.env"
: >"$tmp/calls.image"
run '정한 값' 0 8 ''
if [ "$(sort -u "$tmp/calls.image")" = '.env' ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo '실패: 정한 값은 .env 를 따른다'; fi
rm "$tmp/dir/.env"
: >"$tmp/calls"
rc=0; env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" APP_IMAGE=x bash "$deploy" >/dev/null 2>&1 || rc=$?
if [ "$rc" = 1 ] && [ ! -s "$tmp/calls" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "실패: 배포 폴더 없음 (rc=$rc)"; fi
echo "deploy.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
