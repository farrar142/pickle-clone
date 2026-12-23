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
# FAIL_ON 이 인자에 들어 있으면 그 호출이 실패한다.
if [ -n "${FAIL_ON:-}" ] && [[ " $* " == *"$FAIL_ON"* ]]; then exit 7; fi
exit 0
MOCK
chmod +x "$tmp/bin/docker"

pass=0 fail=0
# 이름, 기대 종료코드, 기대 호출 줄 수, FAIL_ON, [APP_IMAGE 비움]
run() {
  local name="$1" want_rc="$2" want_calls="$3" fail_on="$4" app="${5-ghcr.io/example/app:abc}"
  : >"$tmp/calls"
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

run '전부 성공' 0 6 ''
# 호출 순서
expected=$'pull api db redis minio vault-node\n--profile prefetch pull computer-image\nup -d --wait db redis minio\nrun --rm -T vault-setup\nrun --rm api migrate\nup -d --wait vault-gate vault-node api worker launcher'
: >"$tmp/calls"
env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" APP_IMAGE=x PICKLE_DEPLOY_DIR="$tmp/dir" bash "$deploy" >/dev/null 2>&1
got="$(sed -E 's/^compose -p pickle-clone -f [^ ]+ --project-directory [^ ]+ //' "$tmp/calls")"
if [ "$got" = "$expected" ]; then pass=$((pass + 1)); else
  fail=$((fail + 1)); echo "실패: 단계 순서"; printf '  | %s\n' "$got"
fi
# 교체 전 실패는 1 이고 뒤 단계를 부르지 않는다
run 'pull 실패' 1 1 'pull api'
run '컴퓨터 이미지 pull 실패' 1 2 'pull computer-image'
run '인프라 올림 실패' 1 3 'up -d --wait db'
run '버킷 단계 실패' 1 4 'vault-setup'
run '마이그레이션 실패' 1 5 'api migrate'
# 교체 중 실패는 2
run '교체 실패' 2 6 'up -d --wait vault-gate'
run 'APP_IMAGE 없음' 1 0 '' ''
echo 'COMPOSE_PROFILES=claude-bridge' >"$tmp/dir/.env"
run '다리를 켠 배포' 0 7 ''
run '다리 빌드 실패는 교체 전' 1 6 'build claude-bridge'
grep -q 'launcher claude-bridge$' <(env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" APP_IMAGE=x PICKLE_DEPLOY_DIR="$tmp/dir" bash "$deploy" >/dev/null 2>&1; cat "$tmp/calls") && pass=$((pass + 1)) || { fail=$((fail + 1)); echo '실패: 다리를 올리지 않는다'; }
rm "$tmp/dir/.env"
: >"$tmp/calls"
rc=0; env PATH="$tmp/bin:$PATH" CALLS="$tmp/calls" APP_IMAGE=x bash "$deploy" >/dev/null 2>&1 || rc=$?
if [ "$rc" = 1 ] && [ ! -s "$tmp/calls" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "실패: 배포 폴더 없음 (rc=$rc)"; fi
echo "deploy.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
