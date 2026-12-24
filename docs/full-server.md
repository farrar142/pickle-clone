# 운영과 같은 구성으로 띄우기

운영 서버가 쓰는 파일 그대로(`docker-compose.prod.yml`, `docker-compose.live.yml`, `docker-compose.voice.yml`) 내 컴퓨터에 띄운다.

> 리눅스(amd64)에서 `launcher` 를 뺀 서버가 이 순서로 켜지고 `/healthz` 가 답하는 것까지 확인했다. **폰 앱을 이 서버에 잇는 것, 작업 컴퓨터, 직접 조작, 통화, 윈도우·macOS 는 아직 확인하지 못했다.** 바로 써 보려면 [README 의 설치](../README.md#설치)(`compose.self.yaml`)를 먼저 한다.

```mermaid
flowchart LR
  app["앱"] --> proxy["HTTPS 프록시"] --> api
  api --- db[("PostgreSQL")] & redis[("Redis")] & minio[("MinIO")]
  worker --- db & redis & minio
  worker --> launcher --> computer["작업 컴퓨터"]
  worker --> bridge["claude-bridge<br>claude -p"]
  api & worker --> gate["vault-gate"] --> node["vault-node<br>비밀번호 보관소"]
  proxy --> live["live · coturn<br>직접 조작"] --> computer
  proxy --> livekit["livekit · voice<br>통화"]
```

## 무엇이 필요한가

| 기능 | 더 필요한 것 |
|---|---|
| 대화, 작업 컴퓨터, 비밀번호 보관소, 내 PC | 모델 하나([키와 계정](keys.md#모델)) |
| 예약·브리핑, 네이버 메일 | `CONNECTIONS_ENABLED=1` |
| 구글 메일·일정 | Google Cloud OAuth, HTTPS 도메인 |
| 푸시 알림 | Firebase 서비스 계정, 내 `google-services.json` 으로 빌드한 앱 |
| 직접 조작 | HTTPS 도메인, 리눅스(`coturn` 이 호스트 네트워크를 쓴다) |
| 통화·연습 전화 | HTTPS 도메인, macOS [음성 게이트웨이](../voice-gateway/README.md) |

컴퓨터는 리눅스나 macOS, 윈도우는 WSL2 의 우분투. Docker, Git, `openssl` 이 있어야 한다. `claude-bridge` 와 `voice` 의 공개 이미지는 arm64(Apple Silicon 등)뿐이다.

## 1. 받기

```sh
git clone https://github.com/farrar142/pickle-clone.git
cd pickle-clone
```

## 2. 환경 파일 만들기

배포 폴더 `~/pickle-deploy` 에 비밀값을 새로 만들어 넣는다. **한 번만** 실행한다. 다시 실행하면 앞의 데이터를 읽지 못한다.

```bash
mkdir ~/pickle-deploy && cd ~/pickle-deploy && umask 077
r() { openssl rand -hex 24; }
GATE_API=$(r); GATE_WORKER=$(r); LOG_KEY=log$(openssl rand -hex 8); LOG_SECRET=$(r)
READ_KEY=read$(openssl rand -hex 8); READ_SECRET=$(r)

cat > .env <<EOF
PUBLIC_BASE_URL=http://127.0.0.1:18420
LOGIN_METHODS=code
SELF_ACCESS_CODE=$(openssl rand -hex 12)
SESSION_JWT_SECRET=$(r)
DB_USER=pickle
DB_PASSWORD=$(r)
DB_NAME=pickle
REDIS_URL=redis://redis:6379
MINIO_ROOT_USER=pickle
MINIO_ROOT_PASSWORD=$(r)
MINIO_BUCKET=pickle
VAULT_GATE_URL=http://vault-gate:8090
PC_USER_IDS=*
CONNECTIONS_ENABLED=1
ANTHROPIC_API_KEY=
EOF
echo "MINIO_KMS_SECRET_KEY=pickle:$(openssl rand -base64 32)" > .env.minio
printf 'CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID=%s\nCREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY=%s\n' "$LOG_KEY" "$LOG_SECRET" > .env.vault-node
printf 'VAULT_GATE_API_TOKEN=%s\nVAULT_GATE_WORKER_TOKEN=%s\n' "$GATE_API" "$GATE_WORKER" > .env.vault-gate
printf 'VAULT_GATE_API_TOKEN=%s\nVAULT_LOG_READ_ACCESS_KEY=%s\nVAULT_LOG_READ_SECRET_KEY=%s\n' "$GATE_API" "$READ_KEY" "$READ_SECRET" > .env.vault-api
printf 'VAULT_GATE_WORKER_TOKEN=%s\n' "$GATE_WORKER" > .env.vault-worker
touch .env.claude-bridge
cat > student.yml <<'EOF'
services:
  api:
    environment:
      SELF_ACCESS_CODE: ${SELF_ACCESS_CODE}
EOF
```

`.env` 의 `ANTHROPIC_API_KEY` 를 채운다. 로그인은 `SELF_ACCESS_CODE` 의 접속 코드로 한다. 운영 파일은 접속 코드 로그인을 막아 두어서 `student.yml` 이 내 서버에서만 연다. 코드를 아는 사람은 내 계정에 들어올 수 있으니 이 서버를 인터넷에 열지 않는다.

## 3. 띄우기

운영에 올라가 있는 판의 이미지를 받는다. `pickle-clone` 폴더에서:

```bash
SHA=$(git ls-remote origin refs/heads/production | cut -f1)
git checkout "$SHA"
export APP_IMAGE=ghcr.io/farrar142/pickle-clone:$SHA
dc() { docker compose -p pickle-clone -f docker-compose.prod.yml -f ~/pickle-deploy/student.yml --project-directory ~/pickle-deploy "$@"; }

dc --profile prefetch pull computer-image
dc up -d --wait db redis minio
dc run --rm -T vault-setup < deploy/vault-node/setup.sh
dc run --rm -T api migrate
dc up -d --wait
curl http://127.0.0.1:18420/healthz
```

`{"status":"ok"}` 이 나오면 켜진 것이다. 값을 바꾼 뒤에는 `dc up -d --wait` 를 다시 실행한다. 터미널을 새로 열었으면 `export` 와 `dc()` 줄부터 다시 실행한다.

직접 조작과 통화는 값을 채운 뒤 `dc()` 줄에 `-f docker-compose.live.yml`, `-f docker-compose.voice.yml` 을 `student.yml` 앞에 더한다.

## 내 Claude 구독으로 답하기

`claude setup-token` 의 값을 `.env.claude-bridge` 에 `CLAUDE_CODE_OAUTH_TOKEN=<값>` 으로 넣고 `.env` 에 더한다([쓰기 전에](keys.md#내-claude-구독)).

```
COMPOSE_PROFILES=claude-bridge
MODEL_BRIDGE_URL=http://claude-bridge:8093
MODEL_BRIDGE_TOKEN=<16자 이상의 임의 값>
MODEL_BRIDGE_USER_IDS=<내 사용자 id>
```

## 바깥 계정과 도메인이 필요한 기능

| 기능 | 켜는 순서 | 키 |
|---|---|---|
| 구글 메일·일정 | [메일·일정 연결](operations.md#메일일정-연결) | [Google Cloud](keys.md#google-cloud구글-메일일정-연결) |
| 푸시 알림 | `.env` 의 `FCM_SERVICE_ACCOUNT_JSON` | [Firebase](keys.md#firebase푸시-알림) |
| 직접 조작 | [직접 조작](operations.md#직접-조작) | 임의 값 |
| 통화·연습 전화 | [통화](operations.md#통화) | 임의 값 |

HTTPS 도메인은 리버스 프록시(Caddy, Nginx 등)를 `127.0.0.1:18420` 앞에 두고 `PUBLIC_BASE_URL` 을 그 주소로 바꾼다. 바깥에 열 때는 `/internal/` 을 막는다.

## 끄기

```bash
dc down
```

`-v` 를 붙이면 대화와 보관소까지 지워지고 되돌릴 수 없다.
