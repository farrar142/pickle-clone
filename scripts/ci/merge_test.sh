#!/usr/bin/env bash
# scripts/ci/merge.sh 시험 — 로컬 bare 저장소를 origin 으로, gh·pnpm 은 가짜. 네트워크·토큰 없음.
#   bash scripts/ci/merge_test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null
git init -q --bare -b main "$tmp/origin.git"
git clone -q "$tmp/origin.git" "$tmp/work" 2>/dev/null
cd "$tmp/work"
commit() { mkdir -p "$(dirname "$1")"; echo "$1" >"$1"; git add "$1"; git commit -q -m "$1"; }

mkdir "$tmp/bin"
# typecheck 는 필수 인자(required)와 옛 호출(old_call)이 함께 있으면 깨진다.
cat >"$tmp/bin/pnpm" <<'FAKE'
#!/usr/bin/env bash
[ "$1" = typecheck ] || exit 0
echo typecheck >>"$LOG"
! { [ -e server/required ] && [ -e server/old_call ]; }
FAKE
cat >"$tmp/bin/gh" <<'FAKE'
#!/usr/bin/env bash
if [ "$2" = view ]; then git -C "$ORIGIN" rev-parse "refs/pull/$3/head"; else echo "merge $3" >>"$LOG"; fi
FAKE
chmod +x "$tmp/bin/pnpm" "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH" LOG="$tmp/log" ORIGIN="$tmp/origin.git"

commit server/a
git push -q origin HEAD:main
pr() { # 번호 파일 — 지금 main 에서 갈라 PR 을 연다
  git checkout -q --detach origin/main
  commit "$2"
  git push -q origin "HEAD:refs/pull/$1/head"
}
pr 1 server/old_call
pr 2 server/required
pr 3 server/other
pr 4 android/screen

pass=0 fail=0
check() { # 이름, PR, 기대 종료코드, 기대 기록(공백으로 이은 것)
  local rc=0 got
  : >"$LOG"
  bash "$here/merge.sh" "$2" >"$tmp/out" 2>&1 || rc=$?
  got="$(paste -sd' ' "$LOG")"
  if [ "$rc" = "$3" ] && [ "$got" = "$4" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $1 (rc=$rc 기대 $3, 기록='$got' 기대 '$4')"; sed 's/^/  | /' "$tmp/out"
  fi
}
advance() { git push -q origin "refs/remotes/origin/pr$1:refs/heads/main"; git fetch -q origin main; }

check 'main 이 그대로면 바로 병합' 1 0 'merge 1'
git fetch -q origin "refs/pull/2/head:refs/remotes/origin/pr2"
advance 2
check '합치면 깨지면 병합하지 않는다' 1 1 'typecheck'
check '합쳐도 괜찮으면 병합' 3 0 'typecheck merge 3'
check 'TS 를 안 건드리면 typecheck 없이 병합' 4 0 'merge 4'

echo "merge_test: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
