#!/usr/bin/env bash
# scripts/ci/checked.sh 시험 — 임시 로컬 저장소와 가짜 gh. 네트워크 없음.
#   bash scripts/ci/checked_test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
checked="$here/checked.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null
export GITHUB_REPOSITORY=o/r
export FAKE="$tmp/fake"

# 가짜 gh: artifacts?name=X → $FAKE/a/X, runs/N → $FAKE/r/N. $FAKE/down 이 있으면 조회 실패.
mkdir -p "$tmp/bin"
cat >"$tmp/bin/gh" <<'GH'
#!/usr/bin/env bash
[ ! -e "$FAKE/down" ] || exit 1
case "$2" in
  *artifacts\?name=*) name="${2#*name=}"; cat "$FAKE/a/${name%%&*}" 2>/dev/null || echo '{"artifacts":[]}' ;;
  */actions/runs/*) cat "$FAKE/r/${2##*/}" ;;
  *) exit 1 ;;
esac
GH
chmod +x "$tmp/bin/gh"
export PATH="$tmp/bin:$PATH"

git init -q -b main "$tmp/repo"
cd "$tmp/repo"
mkdir -p server android docs
echo a >server/a.ts
echo a >android/a.kt
echo a >docs/a.md
git add -A
git commit -q -m base

pass=0 fail=0
check() { # 이름, 기대, 실제
  if [ "$2" = "$3" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $1 ($3, 기대 $2)"
  fi
}
plan() { bash "$checked" plan HEAD 2>/dev/null | tr '\n' ' ' | sed 's/ $//'; }
name() { local out; out="$(bash "$checked" name "$1")"; echo "${out#name=}"; }
reset_fake() { rm -rf "$FAKE"; mkdir -p "$FAKE/a" "$FAKE/r"; }
run() { # 번호 [conclusion] [head 저장소] [event] [path]
  printf '{"path":"%s","event":"%s","conclusion":"%s","head_repository":{"full_name":"%s"}}' \
    "${5:-.github/workflows/pr-check.yml}" "${4:-pull_request}" "${2:-success}" "${3:-o/r}" >"$FAKE/r/$1"
}
record() { # 갈래 실행번호 [head 저장소 id]
  local n
  n="$(name "$1")"
  printf '{"artifacts":[{"name":"%s","expired":false,"workflow_run":{"id":%s,"repository_id":1,"head_repository_id":%s}}]}' \
    "$n" "$2" "${3:-1}" >"$FAKE/a/$n"
}
all='check=true scripts=true server=true app=true'
none='check=false scripts=false server=false app=false'
record_all() { for l in tree scripts server app; do record "$l" 1; done; }

reset_fake
check '기록 없음' "$all" "$(plan)"
reset_fake; run 1; record_all
check '같음' "$none" "$(plan)"
touch "$FAKE/down"
check '조회 실패' "$all" "$(plan)"
reset_fake; run 1 failure; record_all
check '실패한 검사' "$all" "$(plan)"
reset_fake; run 1 success x/fork; record_all
check '포크 실행' "$all" "$(plan)"
reset_fake; run 1; for l in tree scripts server app; do record "$l" 1 2; done
check '포크 artifact' "$all" "$(plan)"
reset_fake; run 1 success o/r pull_request .github/workflows/other.yml; record_all
check '다른 워크플로의 기록' "$all" "$(plan)"

reset_fake; run 1; record_all
echo b >>server/a.ts; git commit -q -am server
check '다름' "$all" "$(plan)"

# 서버만 바뀐 PR: 앱 갈래는 안 돌았다. 앱 파일이 같은 앞선 통과 기록(위)만 앱을 건너뛰게 한다.
record tree 1; record scripts 1; record server 1
check '안 바뀐 갈래는 앞선 통과 기록을 쓴다' "$none" "$(plan)"
rm "$FAKE/a/$(name app)"
check '통과한 적 없는 갈래는 돌린다' 'check=true scripts=false server=false app=true' "$(plan)"

before="$(name scripts) $(name server) $(name app)"
echo b >>docs/a.md; git commit -q -am docs
check '문서는 갈래 해시에 안 든다' "$before" "$(name scripts) $(name server) $(name app)"

echo "checked.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
