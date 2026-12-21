#!/usr/bin/env bash
# PR 이 무엇을 바꿨나 — base…head 의 바뀐 파일을 보고 돌릴 잡을 고른다. 「문서」·갈래의 정의는 이 파일에만 둔다.
#   bash scripts/ci/changed.sh <base> <head>   →  docs_only=true|false
#                                                 server=true|false   (서버 잡)
#                                                 app=true|false      (앱 잡)
# 바뀐 파일이 없으면 docs_only=false·나머지 true(전체). git 이 실패하면 종료코드가 0 이 아니다.
# 어느 갈래인지 모르는 파일은 두 잡 다 돌린다.
set -euo pipefail
[ "$#" = 2 ] || { echo "쓰는 법: changed.sh <base> <head>" >&2; exit 2; }

is_doc() {
  case "$1" in
    server/* | android/* | schema/*) return 1 ;;
    *.md | docs/*) return 0 ;;
    *) return 1 ;;
  esac
}

# 파일 하나가 어느 잡을 부르나: server·app·both
lane_of() {
  case "$1" in
    server/* | package.json | pnpm-*.yaml | tsconfig*.json | eslint.config.* | .dockerignore | compose.yaml) echo server ;;
    android/*) echo app ;;
    *) echo both ;; # schema/·scripts/ci/·.github/ 와 모르는 파일
  esac
}

# --no-renames: 코드를 docs/ 로 옮긴 것은 지운 쪽 경로도 봐야 한다.
files="$(git -c core.quotepath=false diff --no-renames --name-only "$1...$2")"
docs_only=false server=true app=true
if [ -n "$files" ]; then
  docs_only=true server=false app=false
  while IFS= read -r file; do
    if is_doc "$file"; then continue; fi
    docs_only=false
    case "$(lane_of "$file")" in
      server) server=true ;;
      app) app=true ;;
      both) server=true app=true ;;
    esac
  done <<<"$files"
fi
echo "docs_only=$docs_only"
echo "server=$server"
echo "app=$app"
