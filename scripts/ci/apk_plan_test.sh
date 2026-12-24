#!/usr/bin/env bash
# scripts/ci/apk_plan.sh 시험 — 임시 로컬 저장소. 네트워크 없음.
#   bash scripts/ci/apk_plan_test.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
plan="$here/apk_plan.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.com GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.com
export GIT_CONFIG_GLOBAL=/dev/null
git init -q -b main "$tmp"
cd "$tmp"

pass=0 fail=0
check() { # 이름, 기대 출력, [sha]
  local name="$1" want="$2" got
  got="$(bash "$plan" "${3:-HEAD}" 2>/dev/null)"
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1))
  else
    fail=$((fail + 1))
    echo "실패: $name ($got, 기대 $want)"
  fi
}
change() { # 파일 — 바꾸고 커밋
  mkdir -p "$(dirname "$1")"
  echo "$RANDOM" >>"$1"
  git add -A
  git commit -q -m c
}

change android/app/a.kt
check '릴리스가 하나도 없으면 낸다' app=true
git tag android-9
check '이미 릴리스한 커밋은 안 낸다' app=false

change server/a.ts
check '서버만 바뀌면 안 낸다' app=false
change docs/a.md
check '문서만 바뀌면 안 낸다' app=false

# 앱 변경 커밋의 실행이 취소되어 릴리스가 없고, 뒤에 서버만 바뀐 커밋이 왔다(#161).
change android/app/a.kt
change server/a.ts
check '취소된 실행의 앱 변경을 뒤 실행이 낸다' app=true

# 번호는 글자 순이 아니라 수 순으로 마지막을 고른다(android-10 > android-9).
git tag android-10
change server/a.ts
check '마지막 릴리스와 비교한다' app=false

# 이 커밋의 조상이 아닌 태그(다른 갈래에서 손으로 낸 릴리스)는 기준이 아니다.
git switch -q -c other
change android/app/b.kt
git tag android-11
git switch -q main
check '다른 갈래의 릴리스는 건너뛴다' app=false

change schema/x.json
check '스키마가 바뀌면 낸다' app=true

check '비교할 커밋을 모르면 낸다' app=true 0000000000000000000000000000000000000000

git tag app-1
TAG_PREFIX=app- check '포크는 자기 태그만 본다' app=false

echo "apk_plan.sh 시험: 통과 $pass, 실패 $fail"
[ "$fail" = 0 ]
