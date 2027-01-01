#!/bin/sh
# 공용 이미지의 진입점: 첫 인자가 역할이다(api | worker | voice | launcher | vault-gate | live | fetcher | smoke | worker-smoke | migrate | mail-test | invite | account | waitlist | phone-block | suspend | unsuspend | redelete | keys-check).
# launcher 는 docker.sock 을 쥐고 컴퓨터 컨테이너 수명을 맡는다.
set -eu
# compose 는 안 적은 값도 빈 문자열로 넘긴다. Anthropic SDK 는 빈 주소를 만나면 불러오는 순간 죽는다.
[ -n "${ANTHROPIC_BASE_URL:-}" ] || unset ANTHROPIC_BASE_URL
role="${1:-api}"
# 연락처 해시 키를 적지 않은 서버는 DB 밖의 볼륨(PICKLE_KEYS_DIR)에 한 번 만들어 쓴다(명세 21 §16.16).
if [ -z "${PHONEBOOK_KEY:-}" ] && [ -n "${PICKLE_KEYS_DIR:-}" ]; then
  key="$PICKLE_KEYS_DIR/phonebook.key"
  if [ ! -s "$key" ]; then
    made="$(mktemp "$key.XXXXXX")"
    head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \n' > "$made"
    # 여러 컨테이너가 같이 떠도 먼저 이름을 단 것 하나만 남는다.
    ln "$made" "$key" 2>/dev/null || true
    rm -f "$made"
  fi
  PHONEBOOK_KEY="$(cat "$key")"
  export PHONEBOOK_KEY
fi
case "$role" in
  api) exec node /app/server/apps/api/dist/main.js ;;
  worker) exec node /app/server/apps/worker/dist/main.js ;;
  launcher) exec node /app/server/apps/launcher/dist/main.js ;;
  voice) exec node /app/server/apps/voice/dist/main.js ;;
  vault-gate) exec node /app/server/apps/vault-gate/dist/main.js ;;
  live) exec node /app/server/apps/live/dist/main.js ;;
  fetcher) exec node /app/server/apps/fetcher/dist/main.js ;;
  smoke) shift; exec node /app/server/apps/launcher/dist/smoke.js "$@" ;;
  worker-smoke) exec node /app/server/apps/worker/dist/smokeComputer.js ;;
  keys-check) exec node /app/server/packages/agent/dist/keysCheckMain.js ;;
  invite) shift; exec node /app/server/packages/db/dist/invite-cli.js "$@" ;;
  suspend|unsuspend) exec node /app/server/apps/worker/dist/suspendMain.js "$@" ;;
  phone-block) shift; exec node /app/server/apps/worker/dist/phoneBlockMain.js "$@" ;;
  redelete) shift; exec node /app/server/apps/worker/dist/redeleteMain.js "$@" ;;
  account) shift; exec node /app/server/apps/api/dist/accountMain.js "$@" ;;
  waitlist) shift; exec node /app/server/apps/api/dist/waitlistMain.js "$@" ;;
  mail-test) shift; exec node /app/server/apps/api/dist/mailTestMain.js "$@" ;;
  migrate) exec node /app/server/packages/db/dist/migrate-cli.js ;;
  *) exec "$@" ;;
esac
