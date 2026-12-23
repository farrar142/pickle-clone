#!/usr/bin/env bash
# Jenkinsfile(sandcorpDeploy)이 배포 에이전트에서 부른다.
# 입력: APP_IMAGE(올릴 이미지:커밋 SHA), PICKLE_DEPLOY_DIR(환경 파일 .env 가 있는 폴더, Jenkins 설정).
# 전역 DEPLOY_DIR 은 다른 서비스 것이라 읽지 않는다.
# compose 파일은 저장소의 docker-compose.prod.yml, 프로젝트 폴더는 PICKLE_DEPLOY_DIR 이다.
# 순서: pull(컴퓨터 이미지 포함) → db·redis·minio 올림 → 기록 버킷·계정 → 마이그레이션 → vault·api·worker·launcher 교체 → 헬스.
# vault-node 는 이미지·설정이 같으면 다시 만들어지지 않는다(다시 만들면 켜 둔 접근이 사라진다).
# 종료 코드: 1 교체 전에 실패(살아 있는 서비스는 그대로), 2 교체 중·뒤 실패.
# 실패 출력은 PR 댓글에 실릴 수 있다 — 경로·주소·환경 값을 찍지 않는다.
# 시험: deploy/deploy_test.sh
set -euo pipefail

[ -n "${APP_IMAGE:-}" ] || { echo "APP_IMAGE 가 없다" >&2; exit 1; }
[ -n "${PICKLE_DEPLOY_DIR:-}" ] || { echo "PICKLE_DEPLOY_DIR 없음" >&2; exit 1; }
[ -d "$PICKLE_DEPLOY_DIR" ] || { echo "PICKLE_DEPLOY_DIR 에 들어갈 수 없다" >&2; exit 1; }
repo="$(cd "$(dirname "$0")/.." && pwd)"

# 라이브러리가 주는 값을 지운다 — 프로젝트 이름·파일이 바뀌면 떠 있는 서비스와 다른 묶음이 생긴다.
unset COMPOSE_PROJECT_NAME COMPOSE_FILE
export APP_IMAGE
compose() {
  docker compose -p pickle-clone -f "$repo/docker-compose.prod.yml" --project-directory "$PICKLE_DEPLOY_DIR" "$@"
}

# 모델 다리는 .env 의 COMPOSE_PROFILES 에 켠 배포에만 만든다.
bridge=()
if grep -qE '^COMPOSE_PROFILES=.*claude-bridge' "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then bridge=(claude-bridge); fi

compose pull api db redis minio vault-node || exit 1
# 컴퓨터(kernel-images) 이미지는 작업 시작 때 받지 않으니 미리 받아 둔다.
compose --profile prefetch pull computer-image || exit 1
compose up -d --wait db redis minio || exit 1
compose run --rm -T vault-setup <"$repo/deploy/vault-node/setup.sh" || exit 1
compose run --rm api migrate || exit 1
if [ ${#bridge[@]} -gt 0 ]; then compose build claude-bridge || exit 1; fi
# worker·launcher 는 api 와 같은 이미지다. 교체된 worker 는 시작 때 남은 작업·컨테이너를 정리한다(§8).
compose up -d --wait vault-gate vault-node api worker launcher ${bridge[@]+"${bridge[@]}"} || exit 2
