#!/usr/bin/env bash
# start.sh 의 스텁/실제 고르기 시험. 가짜 docker 로 끝까지 돌려 .env·.env.stub·찍은 표를 본다(컨테이너를 띄우지 않는다).
#   bash scripts/ci/start_stub_test.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$PWD"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

mkdir "$tmp/bin"
cat >"$tmp/bin/docker" <<'FAKE'
#!/usr/bin/env bash
case "$1" in
  info) echo "${FAKE_DOCKER_OS:-Ubuntu}" ;;
  network) if [ "$2" = rm ]; then echo "docker $*" >>"$FAKE_LOG"; else echo 198.51.100.17; fi ;;
  run) echo "192.0.2.1 via 203.0.113.1 dev eth0 src 203.0.113.5 uid 0" ;;
  build) ;;
  ps) case "$*" in *pickle-ws-user-1) echo box1 ;; esac ;;
  inspect) echo "pickle-net-task-1 " ;;
  rm) echo "docker $*" >>"$FAKE_LOG" ;;
  volume)
    if [ "$2" = ls ]; then case "$*" in *pickle-ws-user-1*) echo pickle-ws-user-1 ;; esac; else echo "docker $*" >>"$FAKE_LOG"; fi
    ;;
  compose)
    [ "$2" != version ] || exit 0
    echo "profiles=${COMPOSE_PROFILES:-} shop=${STUB_SHOP_IP:-} live=${LIVE_PUBLIC_URL:-} livekit=${LIVEKIT_PUBLIC_URL:-} mcp=${STUB_MCP_SERVERS_FILE:-},${STUB_MCP_ALLOW_HOSTS:-} catalog=${STUB_CONNECT_CATALOG_FILE:-} :: $*" >>"$FAKE_LOG"
    case "$*" in *" api invite") echo FAKE-INVITE ;; *" up -d --wait") [ -z "${FAKE_UP_FAILS:-}" ] || exit 1 ;; *" logs "*) echo "api  | Error: ACCOUNT_DELETION_BUCKET 이 있어야 한다 redis://u:hunter2@redis" ;; *"select id from users "*) printf '%s\n' ${FAKE_USERS:-} ;; esac
    ;;
esac
FAKE
chmod +x "$tmp/bin/docker"

fail() { echo "✗ $case_name: $*" >&2; [ ! -f "$dir/out" ] || cat "$dir/out" >&2; exit 1; }
# fresh <이름> <.env 줄…>
fresh() {
  case_name="$1"
  shift
  dir="$tmp/$case_name"
  mkdir -p "$dir/deploy/vault-node"
  : >"$dir/deploy/vault-node/setup.sh"
  cp "$root/start.sh" "$dir/"
  : >"$dir/.env"
  [ "$#" = 0 ] || printf '%s\n' "$@" >"$dir/.env"
}
run() { (cd "$dir" && env -u COMPOSE_PROFILES PATH="$tmp/bin:$PATH" FAKE_LOG="$dir/log" ./start.sh "$@") >"$dir/out" 2>&1; }
ok() { : >"$dir/log"; run || fail "start.sh 가 실패했다"; }
has() { grep -qxF -- "$2" "$dir/$1" || fail "$1 에 「$2」가 없다"; }
lacks() { ! grep -q -- "$2" "$dir/$1" || fail "$1 에 「$2」가 있다"; }
# row <기능> <상태>
row() { grep -qE -- "^  $1 +$2" "$dir/out" || fail "표의 「$1」이 「$2」가 아니다"; }
profile() { grep -qE "^profiles=([^ ]*,)?$1[, ]" "$dir/log" || fail "profile $1 이 없다"; }
no_profile() { ! grep -qE "^profiles=([^ ]*,)?$1[, ]" "$dir/log" || fail "profile $1 이 켜졌다"; }

mail=(MAIL_PRESET=gmail MAIL_USER=a@example.com MAIL_PASSWORD=mail-secret-value)

fresh empty
ok
has .env PICKLE_STUB=auto
has .env AUTOMATIONS_ENABLED=1
has .env ACCOUNT_DELETION_ENABLED=1
has .env ACCOUNT_DELETION_BUCKET=pickle-deletions
grep -q 'LEDGER=pickle-deletions minio' "$dir/log" || fail "삭제 장부 버킷을 만들지 않는다"
has .env.stub MAIL_PRESET=mailpit
has .env.stub MAIL_SANDBOX_ALLOW=1
has .env.stub ANTHROPIC_BASE_URL=http://stub-llm:8092/v1
has .env.stub ANTHROPIC_API_KEY=fake-dev-llm-key
has .env.stub DEV_LLM_ALLOW=1
has .env.stub GOOGLE_CLIENT_ID=dev-google-client
has .env.stub GOOGLE_AUTH_URL=http://127.0.0.1:18494/o/oauth2/v2/auth
has .env.stub NAVER_IMAP_HOST=dev-imap
has .env.stub DEV_IMAP_ALLOW=1
has .env.stub STUB_ALLOW=1
has .env.stub SMS_PROVIDER=stub
has .env.stub IMAGE_PROVIDER=stub
has .env.stub MEDIA_READER_PROVIDER=stub
has .env.stub FINANCE_PROVIDER=stub
has .env.stub WALLET_PROVIDER=stub
has .env.stub TICKET_STORE_PROVIDER=stub
grep -q ' mcp=/app/server/apps/api/dev-mcp/servers.json,dev-mcp ' "$dir/log" || fail "가짜 MCP 서버 목록이 compose 에 가지 않았다"
has .env.stub PUBLIC_BASE_URL=http://localhost:18420
for p in mail stub stub-google stub-naver stub-mcp egress turn-local; do profile "$p"; done
no_profile https
grep -q 'shop=198.51.100.17 live=http://localhost:18421 livekit=ws://localhost:7880 ' "$dir/log" || fail "localhost 주소나 가짜 가게 주소가 compose 에 가지 않았다"
# 스텁 값과 localhost 주소는 .env 에 남기지 않는다(값을 넣으면 바로 실제가 되게).
for k in MAIL_PRESET ANTHROPIC GOOGLE_CLIENT NAVER_IMAP SMS_PROVIDER IMAGE_PROVIDER MEDIA_READER_PROVIDER FINANCE_PROVIDER WALLET_PROVIDER TICKET_STORE_PROVIDER PUBLIC_BASE_URL LIVE_PUBLIC_URL LIVEKIT_PUBLIC_URL LIVE_TURN_URLS; do lacks .env "^$k"; done
row 주소 localhost
row 메일 스텁
row 모델 스텁
row Google 스텁
row 네이버 스텁
row 문자 스텁
row 그림 스텁
row 읽기 스텁
row MCP 스텁
row 서비스 스텁
grep -q 'catalog=/app/server/apps/api/dev-catalog/services.json ' "$dir/log" || fail "예시 서비스 목록이 compose 에 가지 않았다"
for k in 간편결제 티켓구매; do grep -q -- "^  $k *스텁  결제 없이 된다" "$dir/out" || fail "$k 이 결제 없이 된다고 알리지 않는다"; done
row 전화 "연습 전화"
grep -q '모델 *스텁  연습용 모델 · ' "$dir/out" || fail "쓰는 모델 이름이 없다"
grep -q 'http://localhost:18420' "$dir/out" || fail "서버 주소가 localhost 가 아니다"
grep -q 'FAKE-INVITE' "$dir/out" || fail "초대 코드가 없다"

# 값을 넣으면 그 기능만 바뀐다.
case_name=add-model
echo ANTHROPIC_API_KEY=real-model-secret >>"$dir/.env"
ok
lacks .env.stub ANTHROPIC
lacks .env.stub DEV_LLM
has .env.stub MAIL_PRESET=mailpit
has .env.stub GOOGLE_CLIENT_ID=dev-google-client
no_profile stub
grep -q 'shop= ' "$dir/log" || fail "모델이 실제인데 가짜 가게의 방화벽 예외가 남았다"
grep -q 'rm -sf stub-llm devshop' "$dir/log" || fail "남은 스텁 모델 컨테이너를 내리지 않는다"
row 모델 실제
grep -q '실제  Anthropic API · ' "$dir/out" || fail "쓰는 모델 이름이 없다"
row 메일 스텁
row MCP 스텁
profile stub-mcp
lacks out real-model-secret

case_name=add-rest
printf '%s\n' "${mail[@]}" PICKLE_DOMAIN=pickle.test GOOGLE_CLIENT_ID=real-google GOOGLE_CLIENT_SECRET=google-secret-value NAVER_IMAP_HOST=imap.naver.com MCP_SERVERS_FILE=/srv/mcp.json CONNECT_CATALOG_FILE=/srv/catalog.json IMAGE_PROVIDER=none >>"$dir/.env"
ok
for k in MAIL_ GOOGLE_ NAVER_ DEV_IMAP IMAGE_ PUBLIC_BASE_URL; do lacks .env.stub "^$k"; done
has .env PUBLIC_BASE_URL=https://api.pickle.test
has .env LIVE_PUBLIC_URL=https://live.pickle.test
profile https
for p in mail stub-google stub-naver stub-mcp turn-local; do no_profile "$p"; done
for k in 메일 모델 Google 네이버 MCP 서비스; do row "$k" 실제; done
grep -q 'catalog= ' "$dir/log" || fail "운영자의 서비스 목록을 예시로 덮는다"
row 그림 끔
row 읽기 스텁
row 주소 실제
lacks out mail-secret-value
lacks out google-secret-value

# 도메인이 있는 서버도 메일 값이 없으면 시험용 메일함으로 뜨고 알린다.
fresh public-no-mail PICKLE_DOMAIN=pickle.test
ok
has .env.stub MAIL_PRESET=mailpit
lacks .env.stub PUBLIC_BASE_URL
grep -q '가입 메일은 실제로 가지 않는다' "$dir/out" || fail "메일이 가지 않는다고 알리지 않는다"

# 연습용 모델 네 줄을 적어 둔 .env 는 그대로다.
fresh four-lines COMPOSE_PROFILES=stub ANTHROPIC_BASE_URL=http://stub-llm:8092/v1 ANTHROPIC_API_KEY=fake-dev-llm-key DEV_LLM_ALLOW=1
ok
lacks .env.stub ANTHROPIC
profile stub
grep -q 'shop=198.51.100.17 ' "$dir/log" || fail "가짜 가게 주소가 없다"
row 모델 스텁

# 구독 토큰·로컬 모델·Gemini 키도 모델 값이다.
fresh bridge
echo CLAUDE_CODE_OAUTH_TOKEN=oauth-secret-value >"$dir/.env.claude-bridge"
ok
lacks .env.stub ANTHROPIC
no_profile stub
row 모델 실제
lacks out oauth-secret-value
fresh local-model LOCAL_MODEL_URL=http://203.0.113.9:11434
ok
lacks .env.stub ANTHROPIC
lacks .env.stub USER_IDS
row 모델 실제
grep -q '로컬 qwen3.5:9b-32k · ' "$dir/out" || fail "로컬 모델 이름이 없다"
lacks out 203.0.113.9
fresh gemini GEMINI_API_KEY=gemini-secret-value
ok
lacks .env.stub ANTHROPIC
lacks .env.stub USER_IDS

# 전에 start.sh 로 띄운 서버(DB_PASSWORD 가 이미 있다)는 아무것도 스텁이 되지 않는다. 네이버는 실제 서버 그대로다.
old=(PICKLE_DOMAIN=pickle.test "${mail[@]}" DB_PASSWORD=kept PUBLIC_BASE_URL=https://api.pickle.test)
fresh deployed "${old[@]}"
echo stale >"$dir/.env.stub"
ok
has .env PICKLE_STUB=off
lacks .env '^AUTOMATIONS_ENABLED'
lacks .env '^ACCOUNT_DELETION'
lacks log 'LEDGER='
[ ! -e "$dir/.env.stub" ] || fail "스텁 값 파일이 남았다"
for k in NAVER_IMAP DEV_IMAP ANTHROPIC GOOGLE_CLIENT SMS_PROVIDER IMAGE_PROVIDER MEDIA_READER_PROVIDER FINANCE_PROVIDER WALLET_PROVIDER TICKET_STORE_PROVIDER; do lacks .env "^$k"; done
for p in mail stub stub-google stub-naver stub-mcp; do no_profile "$p"; done
lacks log 'docker-compose.stub.yml'
lacks log ' rm -sf'
row 네이버 실제
row 모델 끔
row Google 끔
row 문자 끔
row MCP 끔
row 그림 끔
row 읽기 끔
ok
has .env PICKLE_STUB=off

# 스텁을 쓰지 않는 서버는 전처럼 도메인과 메일이 있어야 뜬다.
die() { run && fail "멈춰야 한다"; grep -q -- "$1" "$dir/out" || fail "「$1」을 알리지 않는다"; }
fresh deployed-no-domain DB_PASSWORD=kept
die PICKLE_DOMAIN
fresh deployed-mailpit PICKLE_DOMAIN=pickle.test DB_PASSWORD=kept MAIL_PRESET=mailpit
die mailpit
# 메일 값을 넣다 만 것은 스텁으로 넘어가지 않는다.
fresh half-mail MAIL_USER=a@example.com MAIL_PASSWORD=x
die MAIL_PRESET
fresh half-preset MAIL_PRESET=gmail
die MAIL_USER

# 직접 끈 값과 직접 넣은 버킷 이름은 그대로 따른다.
fresh opted-out ACCOUNT_DELETION_ENABLED=0 AUTOMATIONS_ENABLED=0
ok
[ "$(grep -c '^ACCOUNT_DELETION_ENABLED=' "$dir/.env")$(grep -c '^AUTOMATIONS_ENABLED=' "$dir/.env")" = 11 ] || fail "끈 값을 다시 적었다"
lacks log 'LEDGER='
fresh own-bucket ACCOUNT_DELETION_BUCKET=my-ledger
ok
grep -q 'LEDGER=my-ledger minio' "$dir/log" || fail "직접 넣은 장부 버킷 이름을 따르지 않는다"
# start.sh 가 켠 계정 삭제는 작업 컴퓨터를 따라 꺼지고 켜진다.
fresh computer-off
ok
sed -i.bak 's/^COMPUTER_ENABLED=1$/COMPUTER_ENABLED=0/' "$dir/.env"
ok
has .env ACCOUNT_DELETION_ENABLED=0
sed -i.bak 's/^COMPUTER_ENABLED=0$/COMPUTER_ENABLED=1/' "$dir/.env"
ok
has .env ACCOUNT_DELETION_ENABLED=1
# 이미 돌던 auto 서버는 켜지 않는다.
fresh running PICKLE_STUB=auto DB_PASSWORD=kept
ok
lacks .env '^ACCOUNT_DELETION'
lacks .env '^AUTOMATIONS'

# 뜨지 못하면 api·worker 의 오류 줄을 비밀값 없이 보인다.
fresh broken
: >"$dir/log"
FAKE_UP_FAILS=1 run && fail "뜨지 못했는데 성공했다"
grep -q 'ACCOUNT_DELETION_BUCKET 이 있어야 한다' "$dir/out" || fail "오류 줄이 없다"
lacks out 'hunter2'

# Docker Desktop 도 같은 주소에 가게를 띄운다.
fresh desktop
FAKE_DOCKER_OS="Docker Desktop" ok
grep -q 'shop=198.51.100.17 ' "$dir/log" || fail "Docker Desktop 에서 가짜 가게 주소가 없다"

# 데이터까지 지우기는 이 서버 DB 의 사용자 작업 볼륨(과 그것을 쓰는 작업 컴퓨터)도 지운다.
fresh down
ok
: >"$dir/log"
FAKE_USERS="user-1 user-2" run compose down -v || fail "down -v 가 실패했다"
for line in 'docker rm -f box1' 'docker network rm pickle-net-task-1' 'docker volume rm pickle-ws-user-1'; do has log "$line"; done
lacks log 'pickle-ws-user-2'
: >"$dir/log"
FAKE_USERS=user-1 run compose down || fail "down 이 실패했다"
lacks log 'docker volume rm'
lacks log 'select id'

echo "✓ start.sh 스텁 확인 통과"
