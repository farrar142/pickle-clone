#!/usr/bin/env bash
# check_public.sh 시험 — 깨끗한 저장소·허용 꼴은 통과하고, 나쁜 꼴 하나만 있어도 파일:줄을 알리며 실패한다.
# 걸린 값은 로그에 다시 찍지 않는다. 이 저장소 자체도 통과해야 한다.
set -uo pipefail
cd "$(dirname "$0")/../.."
script=scripts/ci/check_public.sh
unset PUBLIC_DENY_WORDS
tmp="$(mktemp -d "${TMPDIR:-/tmp}/pickle-public.XXXXXX")"
trap 'rm -rf "$tmp"' EXIT
FAILS=0
expect() { # 이름 기대코드 명령...
  local name="$1" want="$2"
  shift 2
  "$@" >"$tmp/out" 2>&1
  local rc=$?
  if [ "$rc" = "$want" ]; then echo "ok   $name"; else
    echo "FAIL $name — 종료 $rc (기대 $want)"
    sed 's/^/     /' "$tmp/out"
    FAILS=$((FAILS + 1))
  fi
}

expect '이 저장소는 통과' 0 bash "$script"

repo="$tmp/repo"
git init -q "$repo"
{
  echo 'DB_HOST=127.0.0.1'
  echo 'bind 0.0.0.0:8000'
  echo 'docs 192.0.2.10 198.51.100.7 203.0.113.9'
  echo 'version = "6.0.12.20261206"'
  echo 'version = "1.2.1.0"'
  echo 'brotlicffi-1.2.1.0-cp314-cp314t-win32.whl'
  echo 'url https://app.example.com /home/<사용자>/x'
  echo 'ALLOWED_HOSTS=example.test'
  echo 'url http://host.docker.internal:11434'
} >"$repo/ok.txt"
git -C "$repo" add ok.txt
expect '허용 꼴은 통과' 0 env ROOT="$repo" bash "$script"

# 나쁜 예는 조각을 이어 만든다(이 파일도 검사에서 빠지지만 값이 통째로 드러나지 않게).
bad=(
  "10.1.2.3"
  "192.168.0.4"
  "db.corp.int""ernal"
  "myhost.docker.int""ernal"
  "box.ts""."net
  "gh""p_""abcdefghijklmnopqrstuvwxyz0123"
  "-----BEGIN OPENSSH PRIV""ATE KEY-----"
  "https://discord.com/api/web""hooks/1/x"
  "대""표"
  "대""장"
  "조율""자"
  "/ho""me/alice/src"
  "/Us""ers/alice/src"
  "orca/work""spaces/x"
)
for w in "${bad[@]}"; do
  printf '앞 %s 뒤\n' "$w" >"$repo/bad.txt"
  git -C "$repo" add bad.txt
  expect "나쁜 꼴 실패: ${#w}자" 1 env ROOT="$repo" bash "$script"
  grep -q 'bad.txt:1' "$tmp/out" || {
    echo "FAIL 파일:줄이 없다(${#w}자)"
    FAILS=$((FAILS + 1))
  }
  grep -qF -- "$w" "$tmp/out" && {
    echo "FAIL 값을 로그에 다시 찍었다(${#w}자)"
    FAILS=$((FAILS + 1))
  }
done
git -C "$repo" rm -q -f bad.txt
expect '지우면 다시 통과' 0 env ROOT="$repo" bash "$script"

# docs/ 는 역할 이야기와 대역 표기만 허용하고 IP·호스트·토큰 꼴은 막는다.
mkdir -p "$repo/docs"
printf '%s 몫 172.30.0.0/16 100.64.0.0/10\n' "대""장" >"$repo/docs/a.md"
git -C "$repo" add docs/a.md
expect 'docs 는 역할·대역 표기 허용' 0 env ROOT="$repo" bash "$script"
printf 'api http://100.82.54.%s:55400\n' 49 >"$repo/docs/a.md"
git -C "$repo" add docs/a.md
expect 'docs 도 IP 는 막음' 1 env ROOT="$repo" bash "$script"
printf 'x %s%s\n' gh p_abcdefghijklmnopqrstuvwxyz0123 >"$repo/docs/a.md"
git -C "$repo" add docs/a.md
expect 'docs 도 토큰은 막음' 1 env ROOT="$repo" bash "$script"

# 구성 그림 html: SVG path 의 d 값 안 숫자만 ip 규칙에서 빠지고, 다른 자리의 IP 는 막는다.
git -C "$repo" rm -q -f docs/a.md
mkdir -p "$repo/docs/diagrams"
coords="1.23.82"".72"
printf "<path d='M8 0c.58 %s 1.21z'/>\n" "$coords" >"$repo/docs/diagrams/a.html"
git -C "$repo" add docs/diagrams/a.html
expect '그림의 path 좌표는 통과' 0 env ROOT="$repo" bash "$script"
printf "<path d='M8 0c.58 %s 1.21z'/> <p>%s</p>\n" "$coords" "$coords" >"$repo/docs/diagrams/a.html"
expect '그림의 path 밖 IP 는 막음' 1 env ROOT="$repo" bash "$script"
grep -q 'docs/diagrams/a.html:1' "$tmp/out" || {
  echo 'FAIL 그림의 파일:줄이 없다'
  FAILS=$((FAILS + 1))
}

# 검사를 못 하는 도구를 PATH 앞에 끼운다. 첫 인자 중 -P 를 받지 않는 grep(macOS), PCRE 없이 지은 git.
mkdir -p "$tmp/nop" "$tmp/broken-git" "$tmp/broken-grep" "$tmp/broken-perl"
printf '#!/bin/sh\nfor a; do [ "$a" = -P ] && exit 2; done\nexec %s "$@"\n' "$(command -v grep)" >"$tmp/nop/grep"
printf '#!/bin/sh\nfor a; do [ "$a" = grep ] && exit 128; done\nexec %s "$@"\n' "$(command -v git)" >"$tmp/broken-git/git"
printf '#!/bin/sh\nexit 2\n' >"$tmp/broken-grep/grep"
printf '#!/bin/sh\nexit 127\n' >"$tmp/broken-perl/perl"
chmod +x "$tmp"/nop/grep "$tmp"/broken-*/*
expect 'grep -P 가 없어도 그림의 IP 를 막음' 1 env ROOT="$repo" PATH="$tmp/nop:$PATH" bash "$script"
expect 'git grep 이 못 하면 실패' 2 env ROOT="$repo" PATH="$tmp/broken-git:$PATH" bash "$script"
expect 'perl 이 못 하면 실패' 2 env ROOT="$repo" PATH="$tmp/broken-perl:$PATH" bash "$script"
expect '금지어를 거를 grep 이 못 하면 실패' 2 env ROOT="$repo" PATH="$tmp/broken-grep:$PATH" PUBLIC_DENY_WORDS=zzcorp bash "$script"

# 저장소 밖에서 받는 금지어: 대소문자 없이 내용·경로를 보고, 값은 다시 찍지 않는다. docs/ 도 본다.
git -C "$repo" rm -q -r -f docs
deny=$'Zzcorp,\n가나상사'
expect '금지어가 없으면 통과' 0 env ROOT="$repo" PUBLIC_DENY_WORDS="$deny" bash "$script"
printf 'kr.co.ZZCORP.app\n' >"$repo/bad.txt"
git -C "$repo" add bad.txt
expect '목록이 없으면 건너뜀' 0 env ROOT="$repo" bash "$script"
expect '금지어는 막음' 1 env ROOT="$repo" PUBLIC_DENY_WORDS="$deny" bash "$script"
grep -q 'bad.txt:1' "$tmp/out" || { echo 'FAIL 금지어의 파일:줄이 없다'; FAILS=$((FAILS + 1)); }
grep -qi 'zzcorp' "$tmp/out" && { echo 'FAIL 금지어를 로그에 찍었다'; FAILS=$((FAILS + 1)); }
git -C "$repo" rm -q -f bad.txt
mkdir -p "$repo/가나상사"
echo ok >"$repo/가나상사/a.txt"
git -C "$repo" add .
expect '경로의 금지어도 막음' 1 env ROOT="$repo" PUBLIC_DENY_WORDS="$deny" bash "$script"
grep -q '가나상사' "$tmp/out" && { echo 'FAIL 경로의 금지어를 로그에 찍었다'; FAILS=$((FAILS + 1)); }

if [ "$FAILS" != 0 ]; then
  echo "$FAILS 개 실패"
  exit 1
fi
echo "check_public 시험 통과"
