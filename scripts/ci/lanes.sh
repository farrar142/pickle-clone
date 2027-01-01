# shellcheck shell=bash
# 「문서」와 갈래의 정의 — changed.sh 와 checked.sh 가 읽는다.

is_doc() {
  case "$1" in
    server/* | android/* | iosApp/* | schema/*) return 1 ;;
    # 서버 시험(devLlmExamples.test.ts)이 읽는 문서는 검사한다.
    README.md | docs/dev-llm.md) return 1 ;;
    *.md | docs/*) return 0 ;;
    *) return 1 ;;
  esac
}

# 파일 하나가 어느 잡을 부르나: server·app·both·scripts(PR 에서 늘 도는 scripts 잡만)
lane_of() {
  case "$1" in
    # 앱 빌드가 읽는 deploy 파일(android/vault/build.gradle.kts). 아래의 deploy/* 보다 먼저 본다.
    deploy/vault-node/upstream-commit) echo both ;;
    # 앱에 닿지 않는 스테이징 확인·띄우기·배포 파일. scripts/staging 은 서버 시험이 읽고 서버 잡이 lint 한다.
    scripts/staging/* | start.sh | docker-compose*.yml | deploy/*) echo server ;;
    README.md | docs/dev-llm.md) echo server ;;
    server/* | pc/* | package.json | pnpm-*.yaml | tsconfig*.json | eslint.config.* | .dockerignore | compose.yaml) echo server ;;
    # 서버 시험이 읽는 앱 파일. changed_test.sh 가 서버 시험을 뒤져 빠진 것을 잡는다.
    android/ui/src/commonMain/composeResources/values/strings_rewind.xml | android/ui/src/commonMain/composeResources/values/strings_speech.xml | android/ui/src/commonMain/composeResources/values-en/strings_speech.xml | android/ui/src/commonMain/composeResources/values-ja/strings_speech.xml | android/ui/src/commonMain/composeResources/values-zh/strings_speech.xml | android/ui/src/commonMain/composeResources/values-tr/strings_speech.xml | android/ui/src/commonMain/kotlin/app/pickleclone/ui/peer/ContactDetail.kt) echo both ;;
    android/* | iosApp/*) echo app ;;
    voice-gateway/*) echo scripts ;;
    *) echo both ;; # schema/·scripts/ci/·.github/ 와 모르는 파일
  esac
}
