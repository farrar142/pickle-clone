#!/bin/sh
# 공용 이미지의 진입점: 첫 인자가 역할이다(api | worker | voice | launcher | vault-gate | live | smoke | worker-smoke | migrate | mail-test | invite).
# launcher 는 docker.sock 을 쥐고 컴퓨터 컨테이너 수명을 맡는다.
set -eu
# 셀프 서버(compose.self.yaml)만: setup 이 만든 비밀값을 읽는다.
if [ -n "${SELF_ENV_FILE:-}" ]; then
  set -a
  # 공통 파일 뒤에 그 역할만 읽는 파일이 올 수 있다(띄어쓰기로 나눈다).
  for file in $SELF_ENV_FILE; do . "$file"; done
  set +a
  # 다리 주소는 다리(프로필 claude-bridge)가 떠 있을 때만. 셸에 구독 토큰만 있으면 고른 모델을 그대로 쓴다.
  [ -z "${MODEL_BRIDGE_URL:-}" ] || getent hosts claude-bridge >/dev/null || unset MODEL_BRIDGE_URL
fi
# compose 는 안 적은 값도 빈 문자열로 넘긴다. Anthropic SDK 는 빈 주소를 만나면 불러오는 순간 죽는다.
[ -n "${ANTHROPIC_BASE_URL:-}" ] || unset ANTHROPIC_BASE_URL
role="${1:-api}"
case "$role" in
  api) exec node /app/server/apps/api/dist/main.js ;;
  worker) exec node /app/server/apps/worker/dist/main.js ;;
  launcher) exec node /app/server/apps/launcher/dist/main.js ;;
  voice) exec node /app/server/apps/worker/dist/voice/main.js ;;
  vault-gate) exec node /app/server/apps/vault-gate/dist/main.js ;;
  live) exec node /app/server/apps/live/dist/main.js ;;
  smoke) shift; exec node /app/server/apps/launcher/dist/smoke.js "$@" ;;
  worker-smoke) exec node /app/server/apps/worker/dist/smokeComputer.js ;;
  invite) shift; exec node /app/server/packages/db/dist/invite-cli.js "$@" ;;
  mail-test) shift; exec node /app/server/apps/api/dist/mailTestMain.js "$@" ;;
  migrate) exec node /app/server/packages/db/dist/migrate-cli.js ;;
  *) exec "$@" ;;
esac
