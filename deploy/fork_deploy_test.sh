#!/usr/bin/env bash
# fork-deploy.sh 시험: ssh 를 가짜로 바꿔 서버 몫을 이 컴퓨터의 임시 저장소에서 돌린다.
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
pass=0 fail=0
ok() { if eval "$2"; then pass=$((pass + 1)); else fail=$((fail + 1)); echo "✗ $1"; fi; }

mkdir "$tmp/bin"
cat >"$tmp/bin/ssh" <<'SSH'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$FAKE/args"
while [ "$#" -gt 1 ]; do
  [ "$1" != -i ] || cp "$2" "$FAKE/key"
  shift
done
cd "$FAKE" && exec bash -c "$1"
SSH
chmod +x "$tmp/bin/ssh"

git() { command git -c user.name=t -c user.email=t@example.com -c init.defaultBranch=main "$@"; }
git init -q "$tmp/origin"
# 가짜 start.sh: broken 파일이 있는 커밋에서는 실패한다. 돌 때마다 어느 판인지 적는다.
cat >"$tmp/origin/start.sh" <<'START'
#!/usr/bin/env bash
echo "$(cat version) ${PICKLE_UNATTENDED:-}" >>../runs
[ ! -e broken ]
START
chmod +x "$tmp/origin/start.sh"
commit() { echo "$1" >"$tmp/origin/version"; git -C "$tmp/origin" add -A; git -C "$tmp/origin" commit -qm "$1"; git -C "$tmp/origin" rev-parse HEAD; }
first="$(commit v1)"
git clone -q "$tmp/origin" "$tmp/pickle-clone"

deploy() { # deploy <sha> [이름=값…]
  local sha="$1"; shift
  env PATH="$tmp/bin:$PATH" FAKE="$tmp" DEPLOY_HOST=host.invalid DEPLOY_USER=me DEPLOY_SSH_KEY=SECRET-KEY \
    DEPLOY_KNOWN_HOSTS='host.invalid ssh-ed25519 AAAA' DEPLOY_DIR= DEPLOY_SHA="$sha" "$@" bash "$here/fork-deploy.sh" >"$tmp/out" 2>&1
}
head_of() { git -C "$tmp/pickle-clone" rev-parse HEAD; }

deploy "$first" DEPLOY_HOST= DEPLOY_USER= DEPLOY_SSH_KEY= DEPLOY_KNOWN_HOSTS=
ok "값이 없으면 초록" '[ "$?" = 0 ]'
ok "값이 없으면 ssh 를 부르지 않는다" '[ ! -e "$tmp/args" ]'

deploy "$first" DEPLOY_KNOWN_HOSTS=
ok "값이 일부만 있으면 실패" '[ "$?" != 0 ] && grep -q DEPLOY_KNOWN_HOSTS "$tmp/out" && [ ! -e "$tmp/args" ]'

second="$(commit v2)"
deploy "$second"
ok "새 커밋을 띄운다" '[ "$?" = 0 ] && [ "$(head_of)" = "$second" ] && [ "$(cat "$tmp/runs")" = "v2 1" ]'
ok "호스트 열쇠를 확인한다" 'grep -qx StrictHostKeyChecking=yes "$tmp/args" && grep -qx GlobalKnownHostsFile=/dev/null "$tmp/args"'
ok "열쇠는 파일로만 넘기고 찍지 않는다" 'grep -qx SECRET-KEY "$tmp/key" && ! grep -q SECRET-KEY "$tmp/out" "$tmp/args"'

: >"$tmp/origin/broken"
third="$(commit v3)"
: >"$tmp/runs"
deploy "$third"
ok "실패하면 빨강" '[ "$?" != 0 ]'
ok "실패하면 전 커밋으로 되돌려 다시 띄운다" '[ "$(head_of)" = "$second" ] && [ "$(tr "\n" , <"$tmp/runs")" = "v3 1,v2 1," ]'

echo "통과 $pass / 실패 $fail"
[ "$fail" = 0 ]
