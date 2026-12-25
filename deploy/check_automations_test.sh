#!/usr/bin/env bash
# deploy/check-automations.sh 시험 — docker·hostname·ip 는 목. 망을 두드리는 판정은 server/apps/fetcher/tests/service.test.ts.
#   bash deploy/check_automations_test.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat >"$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
echo 'fake-secret-in-stderr' >&2
if [ "$1" = ps ]; then
  all="$*"
  service="${all##*com.docker.compose.service=}"
  [[ " ${MISSING-egress-guard} " == *" $service "* ]] || echo "id-$service"
  exit 0
fi
[ -z "${FAIL_ON:-}" ] || [[ "$*" != *"$FAIL_ON"* ]] || exit 1
MOCK
printf '#!/bin/sh\necho "192.0.2.10 2001:db8::1"\n' >"$tmp/bin/hostname"
printf '#!/bin/sh\necho "default via ${ROUTER:-192.168.0.1} dev eth0"\n' >"$tmp/bin/ip"
chmod +x "$tmp/bin"/*

pass=0 fail=0
# 이름, 기대 종료코드(0 또는 1), 출력에 있어야 할 줄, 호출에 있어야 할 것
run() {
  : >"$tmp/calls"
  local rc=0
  env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" bash "$here/check-automations.sh" >"$tmp/out" 2>&1 || rc=$?
  if [ "$rc" = "$2" ] && grep -q -- "$3" "$tmp/out" && grep -q -- "$4" "$tmp/calls" && ! grep -qE 'fake-secret|192\.|id-' "$tmp/out"; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $1 (rc=$rc)"
    sed 's/^/  | /' "$tmp/out" "$tmp/calls"
  fi
}

run '모두 통과' 0 '✓ fetcher 에서 서버 자신' 'probeMain.js isolated 192.0.2.10 192.168.0.1$'
run '공인 주소 확인' 0 '✓ fetcher 에서 공인 주소' 'probeMain.js public example.com$'
run '기본 프로젝트' 0 '✓ worker 가 fetcher 에' 'project=pickle-clone '
ROUTER=192.0.2.1 run '공인 주소인 게이트웨이는 두드리지 않는다' 0 '✓' 'isolated 192.0.2.10$'
FAIL_ON=isolated run '사설망에 닿음' 1 '✗ fetcher 에서 서버 자신' 'isolated'
FAIL_ON=' public ' run '공인 주소에 못 닿음' 1 '✗ fetcher 에서 공인 주소' ' public '
FAIL_ON=/healthz run 'worker 가 못 닿음' 1 '✗ worker 가 fetcher 에' 'healthz'
FAIL_ON=169.254 run '주소 거절이 안 됨' 1 '✗ fetcher 가 자신' '169.254'
MISSING='egress-guard fetcher' run 'fetcher 가 없음' 1 '✗ worker 와 fetcher 가 떠 있다' 'ps'
MISSING=none run '송신 차단 지킴이가 있으면 상태도 본다' 0 '✓ 송신 차단 규칙' 'exec id-egress-guard bash /egress.sh status'
MISSING=none FAIL_ON=/egress.sh run '규칙이 빠짐' 1 '✗ 송신 차단 규칙' 'status'
echo "check-automations.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
