#!/usr/bin/env bash
# 내 서버에 띄운다. 운영과 같은 compose 파일(docker-compose.prod.yml, 켰으면 live·voice)을 쓰고 다른 것은 환경 파일의 값뿐이다.
#   ./start.sh                  환경 파일·비밀값을 없는 것만 만들고, 지금 폴더의 코드로 이미지를 빌드해 띄운다
#   ./start.sh compose <인자…>  같은 구성으로 docker compose 를 부른다(logs, run, down …)
# 새로 받은 폴더는 값 없이 실행하면 모두 스텁이고, .env 에 값을 넣고 다시 실행하면 그 기능만 실제가 된다(README). 이미 있는 값과 데이터는 덮어쓰지 않는다.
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

# 값이 없는 기능을 스텁으로 채울지. 처음 띄우는 폴더만 auto 이고, 전에 띄운 서버(비밀값이 이미 있다)는 조용히 바꾸지 않는다.
stubs="$(get .env PICKLE_STUB)"
if [ -z "$stubs" ]; then
  stubs=auto
  [ -z "$(get .env DB_PASSWORD)" ] || stubs=off
  put .env PICKLE_STUB "$stubs"
fi
auto=
[ "$stubs" != auto ] || auto=1

domain="$(get .env PICKLE_DOMAIN)"
[ -n "$domain$auto" ] || die "폴더의 .env 에 PICKLE_DOMAIN=<내 도메인> 을 적는다(README 「셀프호스팅」)."

# 가입 확인 메일을 보낼 계정. 적다 만 값은 스텁으로 넘어가지 않는다.
preset="$(get .env MAIL_PRESET)"
need() {
  local missing=() key
  for key in "$@"; do [ -n "$(get .env "$key")" ] || missing+=("$key"); done
  [ "${#missing[@]}" = 0 ] || die "메일 값이 모자라다. .env 에 ${missing[*]} 를 적는다(MAIL_PRESET=$preset)."
}
mail_stub=
case "$preset" in
  "")
    [ -n "$auto" ] && [ -z "$(get .env MAIL_USER)$(get .env MAIL_PASSWORD)$(get .env MAIL_FROM)$(get .env MAIL_HOST)" ] ||
      die "메일을 보낼 계정이 필요하다. .env 에 MAIL_PRESET(gmail·naver·resend·sendgrid·ses·custom)과 그 계정 값을 적는다."
    mail_stub=1
    ;;
  mailpit)
    [ -n "$auto" ] || die "MAIL_PRESET=mailpit 은 밖에서 들어오는 서버에 쓸 수 없다. 진짜 메일 발송 계정을 적는다."
    mail_stub=1
    ;;
  gmail | naver) need MAIL_USER MAIL_PASSWORD ;;
  resend | sendgrid) need MAIL_PASSWORD MAIL_FROM ;;
  ses) need MAIL_USER MAIL_PASSWORD MAIL_FROM MAIL_REGION ;;
  custom) need MAIL_HOST MAIL_PORT MAIL_TLS MAIL_FROM ;;
  *) die "MAIL_PRESET 은 gmail·naver·resend·sendgrid·ses·custom 가운데 하나다." ;;
esac

# 이번에 처음 만드는 서버인지. 이미 돌고 있는 서버의 기능은 켜거나 끄지 않는다.
new_server=
[ -n "$(get .env DB_PASSWORD)" ] || new_server=1
put .env APP_IMAGE pickle-local
put .env DB_USER pickle
put .env DB_PASSWORD "$(random 24)"
put .env DB_NAME pickle
put .env REDIS_URL redis://redis:6379
put .env MINIO_ROOT_USER pickle
put .env MINIO_ROOT_PASSWORD "$(random 24)"
put .env SESSION_JWT_SECRET "$(random)"
put .env PHONEBOOK_KEY "$(random)"
[ -z "$domain" ] || put .env PUBLIC_BASE_URL "https://api.$domain"
# 값 없이 처음 띄우는 서버는 문자도 스텁이라 전화번호 로그인과 초대 대기 신청을 함께 켠다.
[ -z "$auto" ] || [ -z "$new_server" ] || [ -n "$(get .env SMS_PROVIDER)" ] || put .env LOGIN_METHODS password,phone
put .env LOGIN_METHODS password
# 작업 컴퓨터(브라우저 일·결과 문서). .env 에 COMPUTER_ENABLED=0 이면 컴퓨터를 띄우지 않고 이미지도 받지 않는다.
put .env COMPUTER_ENABLED 1
# Firebase 가 없으면 앱이 켜져 있는 동안 WebSocket 으로 알림을 보낸다.
[ -n "$(get .env FCM_SERVICE_ACCOUNT_JSON)" ] || put .env PUSH_OVER_SOCKET 1
put .env CONNECTIONS_ENABLED 1
put .env VAULT_GATE_URL http://vault-gate:8090
# 값 없이 처음 띄운 서버는 자동화와 계정 삭제도 켠다. .env 에 0 을 적었으면 그대로 둔다. 계정 삭제는 작업 컴퓨터가 있어야 한다.
if [ -n "$auto" ] && [ -n "$new_server" ]; then
  put .env AUTOMATIONS_ENABLED 1
  [ "$(get .env COMPUTER_ENABLED)" = 0 ] || { put .env ACCOUNT_DELETION_ENABLED 1; put .env ACCOUNT_DELETION_DEFAULTED on; }
fi
# 여기서 켠 계정 삭제는 작업 컴퓨터를 끄면 함께 끄고(켠 채면 서버가 뜨지 않는다), 다시 켜면 함께 켠다. 직접 켠 값은 바꾸지 않는다.
rewrite() { sed -i.bak "s/^$1=.*/$1=$2/" .env && rm .env.bak; }
case "$(get .env COMPUTER_ENABLED)$(get .env ACCOUNT_DELETION_DEFAULTED)$(get .env ACCOUNT_DELETION_ENABLED)" in
  0on1)
    rewrite ACCOUNT_DELETION_ENABLED 0
    rewrite ACCOUNT_DELETION_DEFAULTED off
    echo "작업 컴퓨터를 꺼서 계정 삭제도 끈다."
    ;;
  1off0)
    rewrite ACCOUNT_DELETION_ENABLED 1
    rewrite ACCOUNT_DELETION_DEFAULTED on
    ;;
esac
[ "$(get .env ACCOUNT_DELETION_ENABLED)" != 1 ] || put .env ACCOUNT_DELETION_BUCKET pickle-deletions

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
[ -z "$domain" ] || put .env LIVE_PUBLIC_URL "https://live.$domain"
put .env LIVE_INTERNAL_TOKEN "$(random)"
[ -z "$domain" ] || put .env LIVE_TURN_URLS "turn:live.$domain:3478?transport=udp,turn:live.$domain:3478?transport=tcp"
put .env LIVE_TURN_SECRET "$(random)"
put .env LIVE_REDIS_PASSWORD "$(random 24)"
put .env LIVE_REDIS_ADMIN_PASSWORD "$(random 24)"

# 통화와 연습 전화(docs/operations.md 「통화」). CALLS_ENABLED=0 이면 켜지 않는다. 인식·합성은 이 컴퓨터의 CPU 가 한다.
put .env CALLS_ENABLED 1
calls=
if [ "$(get .env CALLS_ENABLED)" = 1 ]; then
  calls=1
  [ -z "$domain" ] || put .env LIVEKIT_PUBLIC_URL "wss://livekit.$domain"
  put .env LIVEKIT_API_KEY "pickle$(random 8)"
  put .env LIVEKIT_API_SECRET "$(random)"
  put .env VOICE_API_URL http://voice-cpu:11437
  put .env VOICE_API_TOKEN "$(random)"
fi

image="$(get .env APP_IMAGE)"

# 켤 profile: .env 의 것에 HTTPS 프록시(도메인이 있을 때)와 송신 차단을 더한다.
profiles="$(get .env COMPOSE_PROFILES),egress"
[ -z "$domain" ] || profiles="$profiles,https"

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
# 값이 없는 기능의 스텁 값은 .env 가 아니라 .env.stub 에 실행할 때마다 새로 적는다(compose 가 .env 뒤에 읽는다).
# 화면: 가짜 Google 과 시험용 메일함은 이 컴퓨터(127.0.0.1)에만 연다.
rm -f .env.stub
stub() { printf '%s=%s\n' "$1" "$2" >>.env.stub; }
# 셸에 같은 이름이 있으면 compose 가 그 값을 쓴다.
port() { local value="${!1:-}"; [ -n "$value" ] || value="$(get .env "$1")"; printf '%s' "${value:-$2}"; }
api_port="$(port API_BIND_PORT 18420)"
google_port="$(port STUB_GOOGLE_PORT 18494)"

# 모델: 열쇠·구독 토큰·로컬 모델 가운데 하나라도 있으면 실제다.
model=
[ -z "$(get .env ANTHROPIC_API_KEY)$(get .env AI_FEDERATION_RULE_ID)$(get .env GEMINI_API_KEY)$(get .env LOCAL_MODEL_URL)$(get .env MODEL_BRIDGE_URL)$bridge" ] || model=real
# 연습용 모델 줄이 있어도 구독·Gemini·로컬 모델을 넣었으면 그것이 답한다.
[ "$(get .env ANTHROPIC_API_KEY)" != fake-dev-llm-key ] || [ -n "$(get .env GEMINI_API_KEY)$(get .env LOCAL_MODEL_URL)$(get .env MODEL_BRIDGE_URL)$bridge" ] || model=stub
[ -z "$auto" ] || [ -n "$model" ] || { model=stub; profiles="$profiles,stub"; stub ANTHROPIC_BASE_URL http://stub-llm:8092/v1; stub ANTHROPIC_API_KEY fake-dev-llm-key; stub DEV_LLM_ALLOW 1; }

google=
[ -z "$(get .env GOOGLE_CLIENT_ID)" ] || google=real
naver=real
mcp=
[ -z "$(get .env MCP_SERVERS_FILE)" ] || mcp=real
catalog=
[ -z "$(get .env CONNECT_CATALOG_FILE)" ] || catalog=real
sms="$(get .env SMS_PROVIDER)"
image_provider="$(get .env IMAGE_PROVIDER)"
reader_provider="$(get .env MEDIA_READER_PROVIDER)"
finance_provider="$(get .env FINANCE_PROVIDER)"
wallet_provider="$(get .env WALLET_PROVIDER)"
ticket_store="$(get .env TICKET_STORE_PROVIDER)"

if [ -n "$auto" ]; then
  # 배포 이미지는 이 값이 있어야 스텁 제공자를 받는다.
  stub STUB_ALLOW 1
  if [ -n "$mail_stub" ]; then
    profiles="$profiles,mail"
    stub MAIL_PRESET mailpit
    stub MAIL_SANDBOX_ALLOW 1
  fi
  if [ -z "$google" ]; then
    google=stub
    profiles="$profiles,stub-google"
    stub GOOGLE_CLIENT_ID dev-google-client
    stub GOOGLE_CLIENT_SECRET dev-google-secret
    stub GOOGLE_AUTH_URL "http://127.0.0.1:$google_port/o/oauth2/v2/auth"
    stub GOOGLE_TOKEN_URL http://dev-google:8094/token
    stub GOOGLE_REVOKE_URL http://dev-google:8094/revoke
    stub GMAIL_API_URL http://dev-google:8094
    stub CALENDAR_API_URL http://dev-google:8094/calendar/v3
  fi
  if [ -z "$(get .env NAVER_IMAP_HOST)" ]; then
    naver=stub
    profiles="$profiles,stub-naver"
    stub NAVER_IMAP_HOST dev-imap
    stub NAVER_IMAP_PORT 8143
    stub NAVER_SMTP_HOST dev-imap
    stub NAVER_SMTP_PORT 8145
    stub DEV_IMAP_ALLOW 1
  fi
  if [ -z "$mcp" ]; then
    mcp=stub
    profiles="$profiles,stub-mcp"
    # 겹침 파일의 environment 가 읽는 값이라 .env.stub(컨테이너 env)이 아니라 compose 의 환경에 둔다.
    export STUB_MCP_SERVERS_FILE=/app/server/apps/api/dev-mcp/servers.json STUB_MCP_ALLOW_HOSTS=dev-mcp STUB_DEV_TLS_CA=/dev-tls/ca.crt
  fi
  if [ -z "$catalog" ]; then
    catalog=stub
    export STUB_CONNECT_CATALOG_FILE=/app/server/apps/api/dev-catalog/services.json STUB_CONNECT_CATALOG_ICONS_DIR=/app/server/apps/api/dev-catalog/icons
  fi
  # 읽는 것이 모두 가짜 데이터면 어느 모델이 읽어도 된다.
  [ "$google$naver" != stubstub ] || [ -n "$(get .env PERSONAL_DATA_PROVIDERS)" ] || stub PERSONAL_DATA_PROVIDERS bridge,local,anthropic
  if [ -z "$sms" ]; then
    sms=stub
    stub SMS_PROVIDER stub
  fi
  if [ -z "$image_provider" ]; then
    image_provider=stub
    stub IMAGE_PROVIDER stub
  fi
  if [ -z "$finance_provider" ]; then
    finance_provider=stub
    stub FINANCE_PROVIDER stub
  fi
  if [ -z "$wallet_provider" ]; then
    wallet_provider=stub
    stub WALLET_PROVIDER stub
  fi
  if [ -z "$ticket_store" ]; then
    ticket_store=stub
    stub TICKET_STORE_PROVIDER stub
  fi
  if [ -z "$reader_provider" ]; then
    reader_provider=stub
    stub MEDIA_READER_PROVIDER stub
  fi
  [ -n "$(get .env WEATHER_PROVIDER)" ] || stub WEATHER_PROVIDER stub
fi
# 도메인이 없으면 앱이 직접 조작의 중계(coturn)에 localhost 로 닿을 길을 연다. Docker Desktop 은 호스트 망의 포트를 컴퓨터에 내주지 않는다.
[ -n "$domain" ] || [ -z "$auto" ] || profiles="$profiles,turn-local"
export COMPOSE_PROFILES="${profiles#,}"

# 도메인이 없으면 이 컴퓨터의 주소를 쓴다. 나중에 도메인을 넣을 수 있게 .env 에는 남기지 않는다.
if [ -z "$domain" ]; then
  # local_url <키> <기본값>: .env 에 적은 값이 있으면 그것을 둔다.
  local_url() {
    [ -z "$(get .env "$1")" ] || return 0
    export "$1=$2"
    stub "$1" "$2"
  }
  local_url PUBLIC_BASE_URL "http://localhost:$api_port"
  local_url LIVE_PUBLIC_URL "http://localhost:$(port LIVE_BIND_PORT 18421)"
  [ -z "$calls" ] || local_url LIVEKIT_PUBLIC_URL "ws://localhost:$(port LIVEKIT_BIND_PORT 7880)"
fi

# 운영(deploy/deploy.sh)과 같은 파일을 겹친다.
files=(-f docker-compose.prod.yml -f docker-compose.live.yml)
[ -z "$calls" ] || files+=(-f docker-compose.voice.yml)
# 스텁 겹침의 가짜 가게는 연습용 모델(profile stub)일 때만 뜬다. 가게는 도커 기본 망의 이 서버 주소에서 듣는다.
shop_ip=
if [[ ",$COMPOSE_PROFILES," == *,stub,* ]]; then
  shop_ip="$(get .env STUB_SHOP_IP)"
  [ -n "$shop_ip" ] || shop_ip="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')"
  [ -n "$shop_ip" ] || die "가짜 가게의 주소를 알아내지 못했다. .env 에 STUB_SHOP_IP=<도커 기본 망의 이 서버 주소> 를 적는다."
fi
export STUB_SHOP_IP="$shop_ip" STUB_SHOP_DASH="${shop_ip//./-}"
[ -z "$auto" ] && [[ ",$COMPOSE_PROFILES," != *,stub,* ]] || files+=(-f docker-compose.stub.yml)
# 자동 검사가 더하는 겹침 파일(scripts/ci).
for f in ${PICKLE_COMPOSE_EXTRA:-}; do files+=(-f "$f"); done
compose() { docker compose -p "${PICKLE_PROJECT:-pickle-clone}" "${files[@]}" --project-directory . "$@"; }

# TURN 주소는 서버 주소를 알아낸 뒤에야 안다. 도메인이 없으면 그 주소를 그대로 쓴다.
local_media() {
  local ip
  ip="$(get .env LIVE_TURN_IP)"
  [ -z "$domain" ] && [ -n "$ip" ] || return 0
  [ -n "$(get .env LIVEKIT_NODE_IP)" ] || export LIVEKIT_NODE_IP="$ip"
  [ -z "$(get .env LIVE_TURN_URLS)" ] || return 0
  export LIVE_TURN_URLS="turn:$ip:3478?transport=udp,turn:$ip:3478?transport=tcp"
  [[ ",$COMPOSE_PROFILES," != *,turn-local,* ]] || LIVE_TURN_URLS="turn:localhost:3478?transport=tcp,$LIVE_TURN_URLS"
  stub LIVE_TURN_URLS "$LIVE_TURN_URLS"
}

# users <SQL 뒷부분>: 이 서버 DB 의 사용자 id.
users() { compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "select id from users '"${1:-}"'"' </dev/null; }

# 사용자 작업 볼륨(pickle-ws-<id>)과 작업 컴퓨터는 launcher 가 compose 밖에 만든다. 넘긴 사용자의 것만 지운다.
remove_workspaces() {
  local id volume box nets net
  for id in "$@"; do
    volume="pickle-ws-$id"
    for box in $(docker ps -aq --filter "volume=$volume"); do
      nets="$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}' "$box")"
      docker rm -f "$box" >/dev/null
      for net in $nets; do [[ "$net" != pickle-net-* ]] || docker network rm "$net" >/dev/null 2>&1 || true; done
    done
    [ -z "$(docker volume ls -q --filter "name=^$volume\$")" ] || docker volume rm "$volume"
  done
}

if [ "${1:-}" = compose ]; then
  shift
  local_media
  ids=
  if [ "${1:-}" = down ] && [[ " $* " == *" -v "* || " $* " == *" --volumes "* ]]; then
    # DB 를 지우기 전에 누구의 볼륨인지 읽는다.
    compose up -d --wait db >/dev/null && ids="$(users)" || echo "사용자 작업 볼륨(pickle-ws-*)은 DB 를 읽지 못해 남긴다." >&2
  fi
  compose "$@"
  remove_workspaces $ids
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
local_media

echo "== 띄운다"
# 순서는 deploy/deploy.sh 와 같다.
compose up -d --wait db redis minio
# 계정 삭제의 장부 버킷(docs/operations.md 「계정 삭제」). 잠금과 보존이 이미 있으면 손대지 않는다.
if [ "$(get .env ACCOUNT_DELETION_ENABLED)" = 1 ]; then
  bucket="$(get .env ACCOUNT_DELETION_BUCKET)"
  compose exec -T -e "LEDGER=$bucket" minio sh -ec '
    export MC_CONFIG_DIR=/tmp/mc
    tries=0
    until printf "%s\n%s\n" "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" | mc alias set store http://127.0.0.1:9000 >/dev/null 2>&1 && mc ls store >/dev/null 2>&1; do
      tries=$((tries + 1))
      [ "$tries" -lt 60 ] || { echo "MinIO 에 붙지 못했다" >&2; exit 1; }
      sleep 1
    done
    # MinIO 이미지에는 grep 이 없다.
    case "$(mc retention info --default "store/$LEDGER" 2>/dev/null || true)" in
      *COMPLIANCE*) ;;
      *)
        mc mb --with-lock --ignore-existing "store/$LEDGER" >/dev/null
        mc retention set --default COMPLIANCE 90d "store/$LEDGER" >/dev/null
        mc ilm rule add --expire-days 91 --noncurrent-expire-days 1 "store/$LEDGER" >/dev/null
        ;;
    esac
  ' </dev/null
  # start.sh 가 이름을 정한 서버는 DB 로그에 지운 사람의 값이 남지 않게 하는 설정도 한다.
  [ "$bucket" != pickle-deletions ] || compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -qc "ALTER SYSTEM SET log_error_verbosity = terse" -c "ALTER SYSTEM SET log_min_error_statement = panic" -c "SELECT pg_reload_conf()" >/dev/null' </dev/null
fi
compose --profile setup run --rm -T vault-setup <deploy/vault-node/setup.sh
compose run --rm -T api migrate </dev/null
# 송신 차단이 걸리지 않으면 작업 컴퓨터를 만드는 서비스를 띄우지 않는다.
compose up -d --wait egress-guard

owner="$(users "order by created_at limit 1")"
# 뜨지 못하면 api·worker 가 남긴 오류 줄을 보인다. 주소의 비밀번호와 긴 열쇠는 가린다.
if ! compose up -d --wait; then
  echo >&2
  echo "서버가 뜨지 못했다. api·worker 가 남긴 오류:" >&2
  compose logs --no-color --tail 200 api worker </dev/null 2>&1 | grep -E 'Error: ' |
    sed -E -e 's#(://)[^/@ ]*@#\1***@#g' -e 's#[A-Za-z0-9+/_=-]{32,}#***#g' | sort -u | head -10 >&2 || true
  die "값을 .env 에 넣거나 고친 뒤 ./start.sh 를 다시 실행한다. 전체 로그는 ./start.sh compose logs api worker"
fi

# 전에 스텁이던 기능이 실제가 되면 그 가짜 서비스를 내린다.
if [ -n "$auto" ]; then
  gone() { [[ ",$COMPOSE_PROFILES," == *",$1,"* ]] || { local profile="$1"; shift; compose --profile "$profile" rm -sf "$@" </dev/null; }; }
  gone stub stub-llm devshop
  gone mail mailpit
  gone stub-google dev-google
  gone stub-naver dev-imap
  gone stub-mcp dev-mcp
  gone turn-local turn-local
fi

# 자동 배포(deploy/fork-deploy.sh)의 로그에는 초대 코드와 주소를 남기지 않는다.
[ -z "${PICKLE_UNATTENDED:-}" ] || exit 0

# 기능마다 스텁인지 실제인지. 값은 찍지 않는다.
row() { printf '  %-10s%s  %s\n' "$1" "$2" "$3"; }
state() { case "$1" in real) echo 실제 ;; stub) echo 스텁 ;; *) echo 끔 ;; esac; }
line="$(get .env PHONE_LINE)"
echo
echo "  기능        상태 · 실제로 바꾸는 값"
if [ -n "$domain" ]; then row 주소 실제 PICKLE_DOMAIN; else row 주소 localhost PICKLE_DOMAIN; fi
row 메일 "$(state "$([ -n "$mail_stub" ] && echo stub || echo real)")" "MAIL_PRESET, MAIL_USER, MAIL_PASSWORD"
# 서버가 고르는 순서(.env.example): 모델 브리지, Gemini, Anthropic API, 로컬 모델, 연습용 모델.
named() { local value; value="$(get .env "$1")"; printf '%s' "${value:-$2}"; }
if [ "$model" = stub ]; then using="연습용 모델"
elif [ -n "$bridge$(get .env MODEL_BRIDGE_URL)" ]; then using="Claude 구독(모델 브리지)"
elif [ -n "$(get .env GEMINI_API_KEY)" ]; then using="$(named GEMINI_MODEL_MAIN gemini-3.5-flash-lite)"
elif [ -n "$(get .env ANTHROPIC_API_KEY)$(get .env AI_FEDERATION_RULE_ID)" ]; then using="Anthropic API"
elif [ -n "$(get .env LOCAL_MODEL_URL)" ]; then using="로컬 $(named LOCAL_MODEL_MAIN qwen3.5:9b-32k)"
else using=
fi
row 모델 "$(state "$model")" "${using:+$using · }ANTHROPIC_API_KEY (또는 .env.claude-bridge 의 CLAUDE_CODE_OAUTH_TOKEN, LOCAL_MODEL_URL, GEMINI_API_KEY)"
row Google "$(state "$google")" "GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET"
row 네이버 "$(state "$naver")" "NAVER_IMAP_HOST=imap.naver.com"
row 문자 "$(state "$sms")" "SMS_PROVIDER (실제 문자 업체는 아직 없다)"
row MCP "$(state "$mcp")" MCP_SERVERS_FILE
row 서비스 "$(state "$catalog")" CONNECT_CATALOG_FILE
row 그림 "$(state "$image_provider")" "IMAGE_PROVIDER (실제 업체는 아직 없다)"
row 읽기 "$(state "$reader_provider")" "MEDIA_READER_PROVIDER (실제 업체는 아직 없다)"
row 금융 "$(state "$finance_provider")" "FINANCE_PROVIDER (실제 업체는 아직 없다)"
paid_by() { [ "$1" != stub ] || printf '결제 없이 된다 · 끄려면 %s=off · ' "$2"; }
row 간편결제 "$(state "$wallet_provider")" "$(paid_by "$wallet_provider" WALLET_PROVIDER)WALLET_PROVIDER (실제 업체는 아직 없다)"
# 실제 스토어 키가 있는 플랫폼은 실제 스토어가 판다. 스텁은 그 밖의 구매를 계속 결제 없이 받는다.
[ "$ticket_store" = stub ] || [ -z "$(get .env PLAY_BILLING_SERVICE_ACCOUNT_JSON)$(get .env APPSTORE_KEY_ID)" ] || ticket_store=real
row 티켓구매 "$(state "$ticket_store")" "$(paid_by "$ticket_store" TICKET_STORE_PROVIDER)PLAY_BILLING_*·APPSTORE_* (docs/keys.md)"
case "$line" in
  sip) row 전화 실제 PHONE_LINE ;;
  *) row 전화 "연습 전화" "PHONE_LINE=sip 과 PHONE_SIP_* (docs/operations.md 「실제 전화」)" ;;
esac
[ -z "$calls" ] || [ "$(get .env VOICE_API_URL)" = http://voice-cpu:11437 ] || row 음성 "직접 지정" VOICE_API_URL

# 첨부는 파일이 놓이는 디스크(Docker Desktop 이면 그 VM)의 여유가 하한보다 적으면 받지 않는다.
floor="$(get .env ATTACHMENT_DISK_FLOOR_BYTES)"
floor="${floor:-10737418240}"
free_kb="$(compose exec -T api df -Pk /minio-data </dev/null 2>/dev/null | awk 'NR==2{print $4}' || true)"
if [[ "$free_kb" =~ ^[0-9]+$ ]] && [ "$((free_kb * 1024))" -lt "$floor" ]; then
  echo
  echo "  첨부를 받지 못한다. 디스크 여유 $((free_kb / 1024 / 1024))GB, 필요 $((floor / 1073741824))GB 이상."
  echo "  Docker Desktop 은 Settings → Resources 의 디스크 한도를 늘린다. 하한은 .env 의 ATTACHMENT_DISK_FLOOR_BYTES(바이트)로 바꾼다."
fi

echo
if [ -n "$domain" ]; then echo "  서버 주소   https://api.$domain"; else echo "  서버 주소   http://localhost:$api_port"; fi
if [ -n "$auto" ] && [ -n "$mail_stub" ]; then
  echo "  가입 메일은 실제로 가지 않는다. 확인 코드는 이 컴퓨터의 http://127.0.0.1:8025 에서 본다."
fi
[ -n "$(get .env ANDROID_PACKAGE)" ] || echo "  내 앱을 쓰면 .env 에 ANDROID_PACKAGE 와 ASSETLINKS_EXTRA_SHA256 을 적는다(docs/own-app.md)."
if [ -z "$owner" ]; then
  echo "  초대 코드   $(compose run --rm -T --no-deps api invite </dev/null | tail -1)"
  echo "  앱에서 이 코드로 가입한다."
fi
