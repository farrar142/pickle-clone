#!/usr/bin/env bash
# 내 서버에 띄운다. 운영과 같은 compose 파일(docker-compose.prod.yml, 켰으면 live·voice)을 쓰고 다른 것은 환경 파일의 값뿐이다.
#   ./start.sh                  환경 파일·비밀값을 없는 것만 만들고, 지금 폴더의 코드로 이미지를 빌드해 띄운다
#   ./start.sh compose <인자…>  같은 구성으로 docker compose 를 부른다(logs, run, down …)
# 먼저 .env 에 PICKLE_DOMAIN 과 MAIL_* 를 적는다(README). 이미 있는 값과 데이터는 덮어쓰지 않는다.
set -euo pipefail
cd "$(dirname "$0")"
umask 077

die() { printf '%s\n' "$@" >&2; exit 1; }

command -v docker >/dev/null && docker compose version >/dev/null 2>&1 || die "Docker 와 Docker Compose 가 필요하다."
command -v openssl >/dev/null || die "openssl 이 필요하다."

# 환경 파일의 값(마지막 줄, 따옴표는 벗긴다).
get() { [ -f "$1" ] && sed -n "s/^$2=//p" "$1" | tail -1 | tr -d '\r' | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/" || true; }
# 값이 없을 때만 적는다.
put() {
  [ -z "$(get "$1" "$2")" ] || return 0
  [ ! -s "$1" ] || [ -z "$(tail -c1 "$1")" ] || echo >>"$1"
  printf '%s=%s\n' "$2" "$3" >>"$1"
}
random() { openssl rand -hex "${1:-32}"; }

touch .env .env.minio .env.vault-node .env.vault-gate .env.vault-api .env.vault-worker .env.claude-bridge

domain="$(get .env PICKLE_DOMAIN)"
[ -n "$domain" ] || die "폴더의 .env 에 PICKLE_DOMAIN=<내 도메인> 을 적는다(README 「셀프호스팅」)."

# 가입 확인 메일을 보낼 계정. 공개 주소가 있는 서버는 연습용 메일함으로 뜨지 않는다.
preset="$(get .env MAIL_PRESET)"
need() {
  local missing=() key
  for key in "$@"; do [ -n "$(get .env "$key")" ] || missing+=("$key"); done
  [ "${#missing[@]}" = 0 ] || die "메일 값이 모자라다. .env 에 ${missing[*]} 를 적는다(MAIL_PRESET=$preset)."
}
case "$preset" in
  "") die "메일을 보낼 계정이 필요하다. .env 에 MAIL_PRESET(gmail·naver·resend·sendgrid·ses·custom)과 그 계정 값을 적는다." ;;
  mailpit) die "MAIL_PRESET=mailpit 은 밖에서 들어오는 서버에 쓸 수 없다. 진짜 메일 발송 계정을 적는다." ;;
  gmail | naver) need MAIL_USER MAIL_PASSWORD ;;
  resend | sendgrid) need MAIL_PASSWORD MAIL_FROM ;;
  ses) need MAIL_USER MAIL_PASSWORD MAIL_FROM MAIL_REGION ;;
  custom) need MAIL_HOST MAIL_PORT MAIL_TLS MAIL_FROM ;;
  *) die "MAIL_PRESET 은 gmail·naver·resend·sendgrid·ses·custom 가운데 하나다." ;;
esac

put .env APP_IMAGE pickle-local
put .env DB_USER pickle
put .env DB_PASSWORD "$(random 24)"
put .env DB_NAME pickle
put .env REDIS_URL redis://redis:6379
put .env MINIO_ROOT_USER pickle
put .env MINIO_ROOT_PASSWORD "$(random 24)"
put .env SESSION_JWT_SECRET "$(random)"
put .env PHONEBOOK_KEY "$(random)"
put .env PUBLIC_BASE_URL "https://api.$domain"
put .env LOGIN_METHODS password
# 작업 컴퓨터(브라우저 일·결과 문서). .env 에 COMPUTER_ENABLED=0 이면 컴퓨터를 띄우지 않고 이미지도 받지 않는다.
put .env COMPUTER_ENABLED 1
put .env PC_USER_IDS '*'
# Firebase 가 없으면 앱이 켜져 있는 동안 WebSocket 으로 알림을 보낸다.
[ -n "$(get .env FCM_SERVICE_ACCOUNT_JSON)" ] || put .env PUSH_OVER_SOCKET 1
put .env CONNECTIONS_ENABLED 1
put .env VAULT_GATE_URL http://vault-gate:8090

# 비밀 보관(docs/operations.md 「비밀 보관」). KMS 열쇠는 한 번 만들면 바꾸지 않는다.
put .env.minio MINIO_KMS_SECRET_KEY "pickle:$(openssl rand -base64 32)"
put .env.vault-node CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID "picklenode$(random 4)"
put .env.vault-node CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY "$(random 24)"
put .env.vault-gate VAULT_GATE_API_TOKEN "$(random)"
put .env.vault-gate VAULT_GATE_WORKER_TOKEN "$(random)"
put .env.vault-api VAULT_GATE_API_TOKEN "$(get .env.vault-gate VAULT_GATE_API_TOKEN)"
put .env.vault-api VAULT_LOG_READ_ACCESS_KEY "picklereader$(random 4)"
put .env.vault-api VAULT_LOG_READ_SECRET_KEY "$(random 24)"
put .env.vault-worker VAULT_GATE_WORKER_TOKEN "$(get .env.vault-gate VAULT_GATE_WORKER_TOKEN)"

# 직접 조작(docs/operations.md 「직접 조작」): 주소·토큰·TURN 값을 도메인에서 만든다. LIVE_TURN_IP 는 아래에서 알아낸다.
put .env LIVE_PUBLIC_URL "https://live.$domain"
put .env LIVE_INTERNAL_TOKEN "$(random)"
put .env LIVE_TURN_URLS "turn:live.$domain:3478?transport=udp,turn:live.$domain:3478?transport=tcp"
put .env LIVE_TURN_SECRET "$(random)"
put .env LIVE_REDIS_PASSWORD "$(random 24)"
put .env LIVE_REDIS_ADMIN_PASSWORD "$(random 24)"

# 통화와 연습 전화(docs/operations.md 「통화」). CALLS_ENABLED=0 이면 켜지 않는다. 인식·합성은 이 컴퓨터의 CPU 가 한다.
put .env CALLS_ENABLED 1
calls=
if [ "$(get .env CALLS_ENABLED)" = 1 ]; then
  calls=1
  put .env LIVEKIT_PUBLIC_URL "wss://livekit.$domain"
  put .env LIVEKIT_API_KEY "pickle$(random 8)"
  put .env LIVEKIT_API_SECRET "$(random)"
  put .env VOICE_API_URL http://voice-cpu:11437
  put .env VOICE_API_TOKEN "$(random)"
fi

image="$(get .env APP_IMAGE)"

# 켤 profile: .env 의 것에 HTTPS 프록시와 송신 차단을 더한다.
profiles="$(get .env COMPOSE_PROFILES),https,egress"

# VOICE_API_URL 에 다른 음성 게이트웨이를 적었으면 CPU 음성은 띄우지 않는다.
if [ -n "$calls" ] && [ "$(get .env VOICE_API_URL)" = http://voice-cpu:11437 ]; then
  profiles="$profiles,voice-cpu"
  put .env VOICE_TTS_PROVIDER mac
fi

# 내 Claude 구독: .env.claude-bridge 에 토큰을 넣으면 다리를 켠다(docs/model-bridge.md). 셸의 환경 변수는 보지 않는다.
bridge=
if [ -n "$(get .env.claude-bridge CLAUDE_CODE_OAUTH_TOKEN)" ]; then
  bridge=1
  profiles="$profiles,claude-bridge"
  put .env MODEL_BRIDGE_URL http://claude-bridge:8093
  put .env MODEL_BRIDGE_TOKEN "$(random)"
elif [ "$(get .env MODEL_BRIDGE_URL)" = http://claude-bridge:8093 ]; then
  # 토큰을 뺐으면 뜨지 않는 다리를 가리키지 않게 한다.
  sed -i.bak '/^MODEL_BRIDGE_URL=/d' .env && rm -f .env.bak
fi
export COMPOSE_PROFILES="${profiles#,}"

# 운영(deploy/deploy.sh)과 같은 파일을 겹친다.
files=(-f docker-compose.prod.yml -f docker-compose.live.yml)
[ -z "$calls" ] || files+=(-f docker-compose.voice.yml)
# 연습용 모델이면 가짜 가게를 함께 띄운다(docs/dev-llm.md). 작업 컴퓨터가 닿는 주소는 도커 기본 망의 이 서버 주소다.
if [[ ",$COMPOSE_PROFILES," == *,stub,* ]]; then
  STUB_SHOP_IP="$(get .env STUB_SHOP_IP)"
  [ -n "$STUB_SHOP_IP" ] || STUB_SHOP_IP="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')"
  [ -n "$STUB_SHOP_IP" ] || die "가짜 가게의 주소를 알아내지 못했다. .env 에 STUB_SHOP_IP=<도커 기본 망의 이 서버 주소> 를 적는다."
  export STUB_SHOP_IP STUB_SHOP_DASH="${STUB_SHOP_IP//./-}"
  files+=(-f docker-compose.stub.yml)
fi
# 자동 검사가 더하는 겹침 파일(scripts/ci).
for f in ${PICKLE_COMPOSE_EXTRA:-}; do files+=(-f "$f"); done
compose() { docker compose -p "${PICKLE_PROJECT:-pickle-clone}" "${files[@]}" --project-directory . "$@"; }

if [ "${1:-}" = compose ]; then
  shift
  compose "$@"
  exit
fi
[ "$#" = 0 ] || die "쓰는 법: ./start.sh [compose <인자…>]"

echo "== 이미지를 빌드한다(처음에는 오래 걸린다)"
docker build -f server/Dockerfile -t "$image" .
docker build -f server/Dockerfile --target extractor -t "$image-extractor" .
[ -z "$bridge" ] || docker build -f server/apps/claude-bridge/Dockerfile -t "$image-bridge" .
[ -z "$calls" ] || docker build -f server/Dockerfile --target voice -t "$image-voice" .
[[ ",$COMPOSE_PROFILES," != *,voice-cpu,* ]] || compose build voice-cpu
egress="$(get .env EGRESS_IMAGE | grep . || echo pickle-egress)"
docker build -t "$egress" deploy/egress
[ "$(get .env COMPUTER_ENABLED)" = 0 ] || compose --profile prefetch pull computer-image

# TURN 중계가 듣는 주소: 이 컴퓨터(Docker Desktop 이면 그 안의 리눅스 VM)가 밖으로 나갈 때 쓰는 주소다.
# 공인 IP 의 3478 이 이 주소로 온다. 다르면 .env 의 LIVE_TURN_IP 를 고친다.
if [ -z "$(get .env LIVE_TURN_IP)" ]; then
  turn_ip="$(docker run --rm --network host --entrypoint ip "$egress" -4 route get 192.0.2.1 | sed -n 's/.* src \([0-9.]*\).*/\1/p')"
  [ -n "$turn_ip" ] || die "서버 주소를 알아내지 못했다. .env 에 LIVE_TURN_IP=<서버의 주소> 를 적는다."
  put .env LIVE_TURN_IP "$turn_ip"
fi

echo "== 띄운다"
# 순서는 deploy/deploy.sh 와 같다.
compose up -d --wait db redis minio
compose --profile setup run --rm -T vault-setup <deploy/vault-node/setup.sh
compose run --rm -T api migrate </dev/null
# 송신 차단이 걸리지 않으면 작업 컴퓨터를 만드는 서비스를 띄우지 않는다.
compose up -d --wait egress-guard

users() { compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select id from users order by created_at limit 1"' </dev/null; }
owner="$(users)"
# 구독은 주인의 요청만 처리한다: 먼저 가입한 계정을 주인으로 적는다.
[ -z "$bridge" ] || [ -z "$owner" ] || put .env MODEL_BRIDGE_USER_IDS "$owner"

compose up -d --wait

# 자동 배포(deploy/fork-deploy.sh)의 로그에는 초대 코드와 주소를 남기지 않는다.
[ -z "${PICKLE_UNATTENDED:-}" ] || exit 0

echo
echo "  서버 주소   https://api.$domain"
[ -n "$(get .env ANDROID_PACKAGE)" ] || echo "  내 앱을 쓰면 .env 에 ANDROID_PACKAGE 와 ASSETLINKS_EXTRA_SHA256 을 적는다(docs/own-app.md)."
if [ -z "$owner" ]; then
  echo "  초대 코드   $(compose run --rm -T --no-deps api invite </dev/null | tail -1)"
  echo "  앱에서 이 코드로 가입한다."
  [ -z "$bridge" ] || echo "  가입한 뒤 ./start.sh 를 한 번 더 돌리면 그 계정이 내 구독 모델을 쓴다."
fi
