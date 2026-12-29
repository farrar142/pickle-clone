#!/usr/bin/env bash
# Jenkinsfile(deployFromBranch)이 배포 에이전트에서 부른다.
# 입력: APP_IMAGE(올릴 이미지:커밋 SHA), PICKLE_DEPLOY_DIR(환경 파일 .env 가 있는 폴더, Jenkins 설정).
# 전역 DEPLOY_DIR 은 다른 서비스 것이라 읽지 않는다.
# compose 파일은 저장소의 docker-compose.prod.yml, 프로젝트 폴더는 PICKLE_DEPLOY_DIR 이다.
# .env 에 LIVE_PUBLIC_URL 이 있으면 docker-compose.live.yml 을 겹쳐 live·coturn 도 올린다(직접 조작). 없으면 겹치지 않는다.
# .env 에 LIVEKIT_PUBLIC_URL 이 있으면 docker-compose.voice.yml 을 겹쳐 livekit·voice 도 올린다(통화). 없으면 겹치지 않는다.
# 통화를 켠 배포의 .env 가 PHONE_LINE=sip 이면 sip 프로필(livekit-redis·livekit-sip)도 올린다.
# 순서: pull(컴퓨터 이미지 포함) → db·redis·minio 올림 → 기록 버킷·계정 → 마이그레이션 → fetcher(와 그 망) → worker 내림 → vault·api·worker·launcher 교체 → 헬스.
# 이미지 받기는 모두 3번까지 다시 한다(교체 전이라 서비스는 그대로다). 이미지가 없음·권한 없음은 바로 끝낸다.
# 다시 받기에 더 쓰는 시간은 두 받기를 합쳐 PICKLE_PULL_RETRY_SECONDS(기본 600초)까지다.
# vault-node 는 이미지·설정이 같으면 다시 만들어지지 않는다(다시 만들면 켜 둔 접근이 사라진다).
# 종료 코드: 1 교체 전에 실패(살아 있는 서비스는 그대로), 2 교체 중·뒤 실패.
# 실패 출력은 PR 댓글에 실릴 수 있다 — 경로·주소·환경 값을 찍지 않는다.
# 시험: deploy/deploy_test.sh
set -euo pipefail

[ -n "${APP_IMAGE:-}" ] || { echo "APP_IMAGE 가 없다" >&2; exit 1; }
[ -n "${PICKLE_DEPLOY_DIR:-}" ] || { echo "PICKLE_DEPLOY_DIR 없음" >&2; exit 1; }
[ -d "$PICKLE_DEPLOY_DIR" ] || { echo "PICKLE_DEPLOY_DIR 에 들어갈 수 없다" >&2; exit 1; }
repo="$(cd "$(dirname "$0")/.." && pwd)"

# headless 이미지를 가리키는 .env 값은 지금 launcher 의 env·live 경로와 맞지 않는다(neko 가 없어 직접 조작이 안 된다).
# 셸의 빈 값이 .env 를 이겨 compose 기본값이 쓰인다.
if grep -qE '^[[:space:]]*(export[[:space:]]+)?COMPUTER_IMAGE[[:space:]]*=.*/chromium-headless[@:]' "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then
  export COMPUTER_IMAGE=
  echo ".env 의 옛 COMPUTER_IMAGE(headless)는 쓰지 않는다. 그 줄은 지운다." >&2
fi

# 라이브러리가 주는 값을 지운다 — 프로젝트 이름·파일이 바뀌면 떠 있는 서비스와 다른 묶음이 생긴다.
unset COMPOSE_PROJECT_NAME COMPOSE_FILE
export APP_IMAGE

# .env 에 값(빈 따옴표·주석 제외)이 있는 키인가.
has_value() { grep -qE "^$1=[\"']?[^\"'[:space:]#]" "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; }

# 개발용 앱 스킴은 운영에서 켜지 않는다. 값은 찍지 않는다.
if grep -qE "^[[:space:]]*(export[[:space:]]+)?IOS_DEV_APP_SCHEME[[:space:]]*[=:][[:space:]]*[\"']?[[:space:]]*[^\"'[:space:]#]" "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then
  echo ".env 에 IOS_DEV_APP_SCHEME 값이 있다. 그 줄을 지우고 다시 배포한다" >&2
  exit 1
fi

files=(-f "$repo/docker-compose.prod.yml")
live=()
turn=()
if has_value LIVE_PUBLIC_URL; then
  # 빠진 채 올리면 Redis 가 비밀번호 없이 뜨거나 live 가 되풀이해 죽는다. 교체 전에 멈춘다.
  for key in LIVE_INTERNAL_TOKEN LIVE_TURN_URLS LIVE_TURN_SECRET LIVE_TURN_IP LIVE_REDIS_PASSWORD LIVE_REDIS_ADMIN_PASSWORD; do
    has_value "$key" || { echo "LIVE_PUBLIC_URL 이 있는데 $key 가 비어 있다" >&2; exit 1; }
  done
  files+=(-f "$repo/docker-compose.live.yml")
  live=(live coturn)
  turn=(coturn)
fi
# 통화: LIVEKIT_PUBLIC_URL 이 있을 때만 겹쳐 livekit·음성 에이전트를 올린다.
voice=()
if has_value LIVEKIT_PUBLIC_URL; then
  for key in LIVEKIT_API_KEY LIVEKIT_API_SECRET; do
    has_value "$key" || { echo "LIVEKIT_PUBLIC_URL 이 있는데 $key 가 비어 있다" >&2; exit 1; }
  done
  files+=(-f "$repo/docker-compose.voice.yml")
  voice=(livekit voice)
  # 실제 전화(명세 14 §16).
  if grep -qE "^PHONE_LINE=[\"']?sip([\"'[:space:]#]|$)" "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then
    for key in PHONE_SIP_LIVEKIT_API_KEY PHONE_SIP_LIVEKIT_API_SECRET PHONE_SIP_PUBLIC_IP; do
      has_value "$key" || { echo "PHONE_LINE=sip 인데 $key 가 비어 있다" >&2; exit 1; }
    done
    files+=(--profile sip)
    voice=(livekit-redis livekit-sip livekit voice)
  fi
fi
dc=(docker compose -p pickle-clone "${files[@]}" --project-directory "$PICKLE_DEPLOY_DIR")
compose() {
  "${dc[@]}" "$@"
}

retry_left="${PICKLE_PULL_RETRY_SECONDS:-600}"
pull_errors="$(mktemp)"
trap 'rm -f "$pull_errors"' EXIT
pull_images() {
  local try wait began cmd
  for try in 1 2 3; do
    cmd=("${dc[@]}")
    # 다시 받기가 멈춰 있으면 남은 시간에 끊는다.
    if [ "$try" -gt 1 ] && command -v timeout >/dev/null; then cmd=(timeout -k 10 "$retry_left" "${cmd[@]}"); fi
    began=$SECONDS
    # stdout 은 그대로 두고 stderr 만 남겨 까닭을 본다.
    { "${cmd[@]}" "$@" 2>&1 1>&3 | tee "$pull_errors" >&2; } 3>&1 && return 0
    if [ "$try" -gt 1 ]; then retry_left=$((retry_left - (SECONDS - began))); fi
    wait=$((try * 5))
    [ "$try" -lt 3 ] && [ "$retry_left" -gt "$wait" ] || return 1
    ! grep -qiE 'manifest unknown|manifest .*not found|: not found|repository does not exist|unauthorized|denied|authentication required|invalid reference format|no matching manifest|no space left' "$pull_errors" || return 1
    echo "이미지 받기에 실패해 ${wait}초 뒤 다시 받는다($((try + 1))/3)" >&2
    sleep "$wait"
    retry_left=$((retry_left - wait))
  done
}

# 모델 다리는 .env 의 COMPOSE_PROFILES 에 켠 배포에만 받고 올린다.
bridge=()
if grep -qE '^COMPOSE_PROFILES=.*claude-bridge' "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then bridge=(claude-bridge); fi
# 연습용 메일함도 같은 방식으로 켠다.
mail=()
if grep -qE '^COMPOSE_PROFILES=(.*,)?mail(,|$)' "$PICKLE_DEPLOY_DIR/.env" 2>/dev/null; then mail=(mailpit); fi

pull_images pull api extractor db redis minio vault-node ${bridge[@]+"${bridge[@]}"} ${mail[@]+"${mail[@]}"} ${turn[@]+"${turn[@]}"} ${voice[@]+"${voice[@]}"} || exit 1
# 컴퓨터(kernel-images) 이미지는 작업 시작 때 받지 않으니 미리 받아 둔다.
pull_images --profile prefetch pull computer-image || exit 1
compose up -d --wait db redis minio || exit 1
compose run --rm -T vault-setup <"$repo/deploy/vault-node/setup.sh" || exit 1
compose run --rm api migrate || exit 1
# `up` 은 바뀐 서비스를 모두 내린 뒤에야 새것을 띄운다. worker 를 여기서 먼저 내려, 그 종료 유예(최대 60초) 동안 옛 api 가 응답하게 한다.
# worker 가 붙는 fetcher 망은 worker 를 내리기 전에 만든다 — 서브넷이 겹쳐 못 만들면 살아 있는 서비스를 그대로 두고 끝난다.
compose up -d --wait fetcher extractor || exit 1
# 통화 중인 voice 를 바로 바꾸지 않는다. 새 voice 를 옆에 띄워 새 전화를 받게 한 뒤 옛 것을 내린다. 옛 voice 는 새 일을 받지 않고
# 하던 통화가 끝나면(상한 6분) 내려간다. 아래 up 은 이미 새것인 voice 와, 설정이 그대로인 livekit·livekit-sip 을 다시 만들지 않는다.
if [ ${#voice[@]} -gt 0 ]; then
  ids="$(compose ps -aq voice)" || exit 2
  if [ -n "$ids" ]; then
    mapfile -t old <<<"$ids"
    compose up -d --no-deps --no-recreate --scale "voice=$((${#old[@]} + 1))" voice || exit 2
    docker stop -t 390 "${old[@]}" >/dev/null || exit 2
    docker rm "${old[@]}" >/dev/null || exit 2
  fi
fi

compose stop worker || exit 2
# worker·launcher 는 api 와 같은 이미지다. 교체된 worker 는 시작 때 남은 작업·컨테이너를 정리한다(§8).
compose up -d --wait vault-gate vault-node api worker launcher extractor ${bridge[@]+"${bridge[@]}"} ${mail[@]+"${mail[@]}"} ${live[@]+"${live[@]}"} ${voice[@]+"${voice[@]}"} || exit 2
