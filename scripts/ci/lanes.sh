# shellcheck shell=bash
# 「문서」와 갈래의 정의 — changed.sh 와 checked.sh 가 읽는다.

is_doc() {
  case "$1" in
    server/* | android/* | schema/*) return 1 ;;
    *.md | docs/*) return 0 ;;
    *) return 1 ;;
  esac
}

# 파일 하나가 어느 잡을 부르나: server·app·both·scripts(PR 에서 늘 도는 scripts 잡만)
lane_of() {
  case "$1" in
    server/* | pc/* | package.json | pnpm-*.yaml | tsconfig*.json | eslint.config.* | .dockerignore | compose.yaml) echo server ;;
    android/*) echo app ;;
    voice-gateway/*) echo scripts ;;
    *) echo both ;; # schema/·scripts/ci/·.github/ 와 모르는 파일
  esac
}
