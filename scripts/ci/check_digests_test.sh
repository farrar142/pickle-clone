#!/usr/bin/env bash
# check_digests.sh 시험 — 64자는 통과하고 65자·63자·대문자는 파일:줄과 함께 실패한다. 이 저장소도 통과해야 한다.
set -uo pipefail
cd "$(dirname "$0")/../.."
script=scripts/ci/check_digests.sh
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
FAILS=0
expect() { # 이름 기대코드 명령...
  local name="$1" want="$2"
  shift 2
  "$@" >"$tmp/out" 2>&1
  local rc=$?
  if [ "$rc" = "$want" ]; then echo "ok   $name"; else echo "FAIL $name — 종료 $rc (기대 $want)"; sed 's/^/     /' "$tmp/out"; FAILS=$((FAILS + 1)); fi
}
expect '이 저장소는 통과' 0 bash "$script"
good=$(printf 'a%.0s' $(seq 64))
repo="$tmp/repo"
git init -q "$repo"
try() { printf 'image: x@sha256:%s\n' "$1" >"$repo/f.txt"; git -C "$repo" add f.txt; }
try "$good"; expect '64자 통과' 0 env ROOT="$repo" bash "$script"
try "${good}0"; expect '65자 실패' 1 env ROOT="$repo" bash "$script"
grep -q 'f.txt:1' "$tmp/out" || { echo 'FAIL 파일:줄이 없다'; FAILS=$((FAILS + 1)); }
try "${good:1}"; expect '63자 실패' 1 env ROOT="$repo" bash "$script"
try "${good/a/A}"; expect '대문자 실패' 1 env ROOT="$repo" bash "$script"
try ""; expect '빈 값 실패' 1 env ROOT="$repo" bash "$script"
[ "$FAILS" = 0 ] || { echo "$FAILS 개 실패"; exit 1; }
echo "check_digests 시험 통과"
