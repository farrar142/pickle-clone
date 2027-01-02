# 운영

## 병합

PR 은 `bash scripts/ci/merge.sh <PR 번호>` 로 병합한다. PR 검사 뒤에 main 이 앞으로 갔으면 main 을 합친 상태의 typecheck 를 통과해야 병합된다.

운영에서 켜야 하는 기능을 만드는 PR 은 확인 스크립트 `deploy/check-<기능>.sh` 를 함께 낸다(1분 안에 끝나고, 비밀값을 출력하지 않고, 실패하면 0 이 아닌 코드로 끝난다).

내 PC: 배포 기계에서 `bash deploy/check-pc.sh`. 서버 전체에서 끄려면 `.env` 에 `PC_ENABLED=0`.

## 배포 흐름

1. PR 이 main 에 병합되면 `release.yml` 이 검사를 돌리고(PR 에서 같은 내용이 통과한 검사는 건너뛴다 — `scripts/ci/checked.sh`) amd64·arm64 이미지를 `ghcr.io/farrar142/pickle-clone` 에 올린다. 모델 브리지와 음성 에이전트 이미지(arm64)는 같은 패키지에 `<sha>-bridge`·`<sha>-voice` 태그로 나란히 올린다. 스테이징만 쓰는 가짜 전화 상대(arm64)는 `<sha>-carrier` 이고, 승격은 이 이미지를 기다리지 않는다.
2. 검사와 이미지가 통과하면 `scripts/ci/promote.sh` 가 `production` 브랜치를 그 커밋으로 fast-forward 한다.
3. `production` push 로 Jenkins 가 `deploy/deploy.sh` 를 부른다: pull → db·redis·minio → 기록 버킷·계정 → 마이그레이션 → (통화를 켰으면) voice 교체 → worker 내림 → vault-gate·vault-node·api·worker·launcher(직접 조작을 켰으면 live·coturn, 통화를 켰으면 livekit·voice) 교체 → 헬스. worker 를 먼저 내리는 것은 돌던 작업을 마무리하는 동안(최대 60초) 이전 api 가 응답하게 하려는 것이다. 도는 작업이 없는데 5초 안에 닫히지 않으면 worker 는 `[worker] 종료 실패 — …` 한 줄을 남기고 종료 코드 1 로 끝난다.

종료 코드: 1 교체 전 실패(살아 있는 서비스는 그대로), 2 교체 중·뒤 실패.

## 배포 확인

개인 저장소라 배포 커밋 상태는 쓸 수 없다. 대신 둘을 본다.

- `<서버 주소>/healthz` 가 200
- `production` 브랜치 머리가 배포하려던 main 커밋과 같다: `git ls-remote origin refs/heads/production`

## extractor

`extractor`(`<SHA>-extractor` 이미지)는 첨부 PDF·문서·zip·사진을 열고 docx·xlsx·pptx·pdf 를 만든다. env 파일·볼륨·포트가 없고, worker 와 둘만 있는 `extract`(internal) 네트워크에 연결된다. 읽기 전용에 tmpfs 400MB, 메모리 1GB(tmpfs 포함), CPU 1 로 돈다. 동시에 2건을 처리하고 10건까지 기다린다. 문서 만들기는 동시에 1건이다. 뜨지 않으면 worker 는 「지금은 파일을 열 수 없어요」로 답한다.

## fetcher

`fetcher` 는 사용자가 적은 페이지 주소를 받는다. env 파일·볼륨·DB·Redis 가 없고, 아웃바운드 차단이 적용되는 두 네트워크에만 연결된다.

| 네트워크 | 연결된 서비스 | 서브넷(env) | 기본값 |
|---|---|---|---|
| `fetch-link`(internal) | worker·fetcher | `FETCHER_LINK_SUBNET` | `10.241.0.0/24` |
| `fetch-out` | fetcher | `FETCHER_SUBNET` | `10.241.1.0/24` |

- 두 서브넷은 `FETCHER_SUBNET_POOL`(기본 `10.241.0.0/22`) 안에 둔다. 컴퓨터에 이미 있는 네트워크와 겹치면 배포가 worker 를 내리기 전에 실패한다.
- 방화벽을 수동으로 적용하는 컴퓨터는 배포 뒤 `deploy/live-firewall.sh apply` 를 다시 실행한다. `egress-guard` 를 켠 컴퓨터는 컨테이너가 다시 시작하면서 적용한다.
- 확인: `bash deploy/check-automations.sh`. 통과하기 전에는 `AUTOMATIONS_ENABLED` 를 켜지 않는다.

## 되돌리기

`production` 은 앞으로만 간다(강제 push·삭제 금지). 되돌리려면 main 에 revert PR 을 병합한다. 새 커밋이 같은 흐름으로 승격·배포된다.

## 모델 브리지(임시)

모든 계정의 모델 호출을 `claude -p`(구독)로 처리하는 `claude-bridge`([요청이 오가는 순서](model-bridge.md)). 구독 주인만 쓰는 서버에서 켠다. 여러 사람이 쓰는 서버는 API 키나 로컬 모델을 쓴다.

| 키 | 두는 곳 | 값 |
|---|---|---|
| `COMPOSE_PROFILES` | `.env` | `claude-bridge` |
| `MODEL_BRIDGE_URL` | `.env` | `http://claude-bridge:8093` |
| `MODEL_BRIDGE_TOKEN` | `.env` | 16자 이상의 임의 값(worker·브리지가 함께 쓴다) |
| `CLAUDE_CODE_OAUTH_TOKEN` | `.env.claude-bridge` | `claude setup-token` 의 값 |

- 배포는 `COMPOSE_PROFILES` 에 켠 때만 이 커밋의 `<sha>-bridge` 를 받는다. 배포 기계에서 빌드하지 않는다.
- Claude Code 버전은 `server/apps/claude-bridge/Dockerfile` 의 `CLAUDE_CODE_VERSION` 이다.
- 끄기: `MODEL_BRIDGE_URL` 을 비우고 다시 배포한다.
- 브리지가 실패하면 그 요청은 실패한다. 다른 공급자로 넘어가지 않는다.

## 컴퓨터 이미지

`COMPUTER_IMAGE`(`docker-compose.prod.yml` 기본값)는 `computer-image/`(onkernel `chromium-headful` 위에 neko 설정·Chromium 정책)를 CI 가 amd64·arm64 로 빌드한 이미지의 다이제스트다. 올릴 때는 `computer-image/` 를 바꿔 push 하고, `computer-image` 워크플로가 알려 주는 다이제스트로 `computer-image/image`·compose 기본값·`.env.example` 을 같이 바꾼다. 운영 `.env` 에 값이 있으면 그것이 우선한다. 다만 `chromium-headless` 를 가리키는 값은 `deploy.sh` 가 버린다(그 이미지에는 neko 가 없다).

`deploy.sh` 는 서비스를 바꾸기 전에 이 이미지를 받는다. 받지 못하면 종료 코드 1 이고 살아 있는 서비스는 그대로다.

이미지를 되돌리려면 바꾼 PR 을 revert 한다([되돌리기](#되돌리기)). 급하면 `.env` 의 `COMPUTER_IMAGE` 에 앞의 `computer-image/image` 값을 넣고 다시 배포한다.

## 직접 조작

`.env` 에 `LIVE_PUBLIC_URL` 이 있으면 `deploy.sh` 가 `docker-compose.live.yml` 을 겹쳐 live·coturn 을 실행한다. 없으면 배포는 `docker-compose.prod.yml` 하나 그대로다.

```mermaid
flowchart LR
  app[앱] -->|HTTPS·WSS| proxy[리버스 프록시] --> live
  app -->|3478 UDP·TCP| coturn
  live --- api
  live --- redis
  live -.넘기는 동안만.-> computer[작업 컴퓨터]
  coturn <-->|UDP 61000-61099 ↔ 8081| computer
```

### 켜기 전

1. live 의 공개 도메인·TLS 를 만들고 리버스 프록시를 `127.0.0.1:18421`(`LIVE_BIND_PORT`)로 보낸다. WebSocket 을 넘긴다. api 의 공개 도메인에서는 `/internal/` 을 막는다.
2. 3478(UDP·TCP)만 외부에 연다. 릴레이 포트(61000-61099)는 열지 않는다. coturn 에 `external-ip` 는 두지 않는다.
3. 방화벽 규칙을 적용한다. 켜기 **전에** 적용한다.

   ```sh
   sudo LIVE_TURN_IP=<중계 주소> deploy/live-firewall.sh apply
   sudo LIVE_TURN_IP=<중계 주소> deploy/live-firewall.sh status
   ```

   재부팅하면 사라진다. docker 다음에 실행되는 systemd 유닛에 같은 `apply` 를 둔다.

   ```ini
   [Unit]
   After=docker.service
   Requires=docker.service
   PartOf=docker.service

   [Service]
   Type=oneshot
   RemainAfterExit=yes
   Environment=LIVE_TURN_IP=<중계 주소>
   ExecStart=<배포 폴더의 저장소>/deploy/live-firewall.sh apply

   [Install]
   WantedBy=multi-user.target docker.service
   ```

4. `.env` 를 채운다.

   | 키 | 값 |
   |---|---|
   | `LIVE_PUBLIC_URL` | `https://<live 도메인>` |
   | `LIVE_INTERNAL_TOKEN` | 임의 값(api·live 가 함께 쓴다) |
   | `LIVE_TURN_URLS` | `turn:<이름>:3478?transport=udp,turn:<이름>:3478?transport=tcp` |
   | `LIVE_TURN_SECRET` | 임의 값(api·coturn 이 함께 쓴다) |
   | `LIVE_TURN_IP` | 컨테이너에서 닿는 호스트 주소. 3478 의 공개 주소가 이 주소로 온다 |
   | `LIVE_REDIS_PASSWORD` · `LIVE_REDIS_ADMIN_PASSWORD` | 서로 다른 임의 값(영문·숫자만 — URL 에 들어간다) |
   | `LIVE_API_URL` · `LIVE_REDIS_URL` | 비워 둔다 |

5. 앱 빌드의 Secret `LIVE_URL` 에 `LIVE_PUBLIC_URL` 과 같은 값을 넣는다.

### 켜기·끄기

- 켜고 끄는 배포는 Redis 를 다시 만든다. 교체 전의 api·worker 가 잠깐 `NOAUTH` 를 받으므로 도는 작업이 없을 때 한다.
- 끄기: `LIVE_PUBLIC_URL` 을 비우고 배포한 뒤, 남은 컨테이너를 지우고 방화벽 규칙을 되돌린다.

  ```sh
  docker compose -p pickle-clone -f docker-compose.prod.yml -f docker-compose.live.yml --project-directory <배포 폴더> rm -sf live coturn
  sudo deploy/live-firewall.sh remove
  ```

## 메일·일정 연결

### 켜기 전

1. 구글 클라우드 프로젝트를 만들고 Gmail API·Calendar API 를 켠다.
2. OAuth 동의 화면: External, scope 는 `openid email` · `gmail.readonly` · `calendar.events.owned`. 게시에는 개인정보 처리방침이 필요하다. 게시 상태가 Testing 이면 등록한 테스트 사용자만 연결되고 연결이 7일마다 끊긴다. In production(검증 안 함)으로 게시한다.
3. OAuth 클라이언트(웹 애플리케이션). 승인된 리디렉션 URI 는 `{PUBLIC_BASE_URL}/connect/google/callback` 하나. HTTPS 여야 하고 IP 주소는 안 된다.
4. DB 볼륨 암호화를 확인한다. 개인정보 처리방침이 저장 암호화를 말한다.
5. `.env`: `CONNECTIONS_ENABLED=1`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `PERSONAL_DATA_PROVIDERS=bridge,local`. api 와 worker 가 함께 쓴다.

Testing 인 동안 사용자가 「액세스 차단됨」을 보면 그 구글 계정을 테스트 사용자에 등록한다.

### env

| 키 | 값 |
|---|---|
| `CONNECTIONS_ENABLED` | `1` 이면 연결·예약 기능을 켠다. 기본 꺼짐. 비밀 보관(`VAULT_GATE_URL`)이 있어야 켜진다 |
| `GOOGLE_CLIENT_ID` | OAuth 클라이언트. 비우면 구글 연결이 없다 |
| `GOOGLE_CLIENT_SECRET` | OAuth 클라이언트 비밀 |
| `GOOGLE_AUTH_URL` · `GOOGLE_TOKEN_URL` · `GOOGLE_REVOKE_URL` · `GMAIL_API_URL` · `CALENDAR_API_URL` | 비우면 구글의 주소. 테스트·스테이징은 mock Google |
| `MICROSOFT_CLIENT_ID` · `MICROSOFT_CLIENT_SECRET` | Outlook 메일·캘린더 연결의 앱 등록([keys.md](keys.md)). ID 를 비우면 Microsoft 연결이 없다 |
| `MICROSOFT_AUTH_URL` · `MICROSOFT_TOKEN_URL` · `GRAPH_API_URL` | 비우면 Microsoft 의 주소. 시험은 가짜 서버 |
| `NAVER_IMAP_HOST` | 비우면 `imap.naver.com` |
| `NAVER_IMAP_PORT` | 비우면 993 |
| `PERSONAL_DATA_PROVIDERS` | 읽는 모델이 될 수 있는 공급자. 비우면 `local` |
| `DEV_CLOCK_ALLOW` | `1` 이면 api 에 테스트용 시각 당기기를 연다. 스테이징은 기본 `1`, 운영에는 넣지 않는다 |

## MCP 서버 직접 추가

| 변수 | 값 |
|---|---|
| `MCP_USER_SERVERS` | 비우면 켠다. `0` 이면 추가·연결·도구를 끈다(더한 서버는 목록에 남고 끊을 수 있다) |
| `MCP_USER_ALLOW_HOSTS` | 시험용. 운영 compose 는 빈 값으로 고정한다 |
| `MCP_REGISTRY_URL` | 이름만 말한 서비스의 주소를 찾는 레지스트리. 적지 않으면 `https://registry.modelcontextprotocol.io`, 빈 값이면 끄고 검색 작업으로 간다. 보내는 것은 말한 이름과 로마자 표기뿐이다 |

- 금고와 `CONNECTIONS_ENABLED` 가 켜져 있어야 한다. `MCP_SERVERS_FILE` 은 비어 있어도 된다.
- 사용자가 더한 서버는 `https` 공개 주소만 받는다.

## 연결 화면의 서비스 목록

| 변수 | 값 |
|---|---|
| `CONNECT_CATALOG_FILE` | 서비스 목록 JSON 의 절대 경로. 비우면 목록이 없다 |
| `CONNECT_CATALOG_ICONS_DIR` | 아이콘 폴더의 절대 경로. 비우면 글자 원이다 |

- 둘 다 api 에만 읽기 전용으로 마운트한다. 값이 없으면 `/dev/null` 이 붙는다.
- 시작할 때 한 번 읽는다. 바꾼 뒤에는 api 를 다시 시작한다.
- 스테이징은 이미지에 든 예시 목록을 읽는다. 스텁은 `.env` 에 `CONNECT_CATALOG_FILE` 이 없으면 예시를 읽는다.
- 칸의 규칙은 [README](../README.md#연결-화면의-서비스-목록).

## 번호 연락처

`.env`: `PHONEBOOK_KEY=$(openssl rand -hex 32)`. 비우면 첫 기동 때 만들어 `appkeys` 볼륨의 `phonebook.key` 에 둔다. 바꾸거나 잃으면 저장한 연락처를 읽지 못하므로 DB 와 함께 백업한다.

## 번호 인증

`SMS_PROVIDER` 가 있으면 켠다(연락처 해시 키는 위 「번호 연락처」). 비우면 끈다.

### 스텁

업체 없이 `SMS_PROVIDER=stub` 으로 켠다. 문자를 보내지 않고 api 로그에 번호 끝 네 자리와 코드를 남긴다.

```bash
docker compose -p pickle-clone logs api | grep sms_stub
```

### 전화번호 로그인

`LOGIN_METHODS` 에 `phone` 을 더한다. 문자를 받는 나라는 `SMS_COUNTRIES` 에 국가 번호로 적는다(비우면 `82`).

### 가입 대기 신청

전화번호 로그인을 켠 서버는 초대 없이 들어온 사람의 대기 신청을 받는다. 번호 인증을 거친 것만 받고 번호는 `PHONEBOOK_KEY` 로 잠가 둔다. 계정이 만들어지거나, 같은 번호가 계정에서 확인되거나, 신청을 거두면 지운다. 남은 것은 신청한 지 `WAITLIST_KEEP_DAYS`(비우면 180)일이 지나면 worker 가 지운다.

들어올 수 있게 알리려면 신청한 순서대로 초대 링크를 문자로 보낸다. 링크는 `PUBLIC_BASE_URL` 로 만든다.

```bash
./start.sh compose run --rm api waitlist --count 10
```

`ADMIN_USERS` 를 적은 서버는 관리자 화면의 「승인」 칸에서도 보낸다. 화면과 명령 가운데 한 곳이 보내는 중이면 다른 쪽은 「보내는 중이에요」라고 하고 보내지 않는다.

`SIGNUP_COUNTRIES` 에 지역(ISO 3166-1 두 글자)을 적으면 앱은 그 밖의 지역 기기에 지원하지 않는다고 알린다. 비우면 가리지 않는다.

### 문자 업체

업체 어댑터는 아직 없다. 어댑터(`server/packages/events/src/sms.ts` 의 `SmsSender`)를 더한 뒤 순서는 아래와 같다.

1. 업체에 가입한다.
2. 발신번호를 등록한다.
3. `bash deploy/check-sms.sh` 가 보여 주는 서버 IP 를 업체에 등록한다.
4. 잔액을 채운다.
5. `.env` 에 `SMS_PROVIDER`, `SMS_API_KEY`, `SMS_API_SECRET`, `SMS_SENDER`, `SMS_SENDER_EXPIRES` 를 넣고 다시 배포한다.
6. `bash deploy/check-sms.sh .env --send <내 번호>` 로 한 통을 보내 본다.

### 상한과 계정 명령

| 항목 | 값 |
|---|---|
| `SMS_DAILY_CAP` · `SMS_MONTHLY_CAP` | 서버 전체의 하루·30일 발송 상한. 비우면 100·1000 |
| `account release-phone <번호>` | 그 번호를 인증한 계정에서 푼다 |
| `account reset-sms <id 또는 이메일>` | 그 계정과 그 계정이 요청한 번호의 발송 수를 비운다 |

### 점검

`deploy/check-sms.sh` 는 최근 24시간에 잔액 부족·업체 거절·서버 상한이 있었거나 발신번호 만료가 30일 안이면 종료 코드 1 이다. cron 예:

```
0 9 * * * cd <배포 폴더> && bash deploy/check-sms.sh .env || <알림 명령>
```

## 자동화

| 키 | 값 |
|---|---|
| `AUTOMATIONS_ENABLED` | `1` 이면 켠다(api·worker). 기본 꺼짐. `CONNECTIONS_ENABLED=1` 이어야 한다. 끄면 만들기·확인을 하지 않고 안 끝난 자동화 실행·작업을 닫는다 |
| `PAGE_FETCHER_URL` | 운영 compose 가 정한다. 없으면 웹 지켜보기를 만들지 않는다 |
| `FETCH_ALLOW_HOSTS` · `DEV_FETCH_ALLOW` | fetcher 와 worker 가 읽는다. 스테이징의 테스트용 쇼핑몰만. 운영에는 넣지 않는다 |

켜는 순서:

1. [메일·일정 연결](#메일일정-연결)을 켠다.
2. 배포한다(마이그레이션과 [`fetcher`](#fetcher) 가 함께 올라간다).
3. 아웃바운드 차단을 다시 적용하고 `bash deploy/check-automations.sh` 가 통과하는지 본다.
4. `.env` 에 `AUTOMATIONS_ENABLED=1` 을 넣고 다시 배포한다.

## 통화

`.env` 에 `LIVEKIT_PUBLIC_URL` 이 있으면 `deploy.sh` 가 `docker-compose.voice.yml` 을 겹쳐 livekit·voice(`<sha>-voice` 이미지)를 실행한다. 통화는 `CALLS_ENABLED=1` 과 아래 값이 다 있어야 켜진다.

배포는 진행 중인 통화를 기다린다. 새 `voice` 를 먼저 띄워 새 전화를 받게 하고, 옛 `voice` 는 하던 통화가 끝나면 내려간다(상한 6분, 넘으면 안내하고 닫는다). 통화가 없으면 바로 넘어간다. `livekit`·`livekit-sip` 의 이미지나 설정을 바꾸는 배포는 통화가 끊긴다.

```mermaid
flowchart LR
  app[앱] -->|WSS| proxy[리버스 프록시] -->|7880| livekit
  app -->|7882 UDP · 7881 TCP| livekit
  api --> livekit
  voice --- livekit
  voice --> gateway[mac 음성 게이트웨이]
  api --> gateway
```

### 켜기 전

1. 신호 도메인·TLS 를 만들고 리버스 프록시를 `127.0.0.1:7880`(`LIVEKIT_BIND_PORT`)으로 보낸다. WebSocket 을 넘기고 `/twirp/` 는 404 로 막는다.
2. 7882/UDP·7881/TCP 를 외부에 연다(클라우드 보안 목록과 호스트 방화벽). 7880 은 열지 않는다.
3. mac 에서 음성 게이트웨이를 실행한다([voice-gateway/README.md](../voice-gateway/README.md)).
4. `.env` 를 채운다. 연습 전화만 쓰면 `PHONE_LINE` 은 적지 않는다.

   | 키 | 값 |
   |---|---|
   | `CALLS_ENABLED` | `1` |
   | `LIVEKIT_PUBLIC_URL` | `wss://<신호 도메인>` |
   | `LIVEKIT_URL` | 비워 둔다(`ws://livekit:7880`) |
   | `LIVEKIT_API_KEY` · `LIVEKIT_API_SECRET` | 임의 값(secret 은 32자 이상, 영문·숫자) |
   | `LIVEKIT_NODE_IP` | 비워 둔다. 공인 주소를 알아내지 못하면 그 주소 |
   | `VOICE_API_URL` · `VOICE_API_TOKEN` | 게이트웨이 주소·토큰 |

   채팅의 받아쓰기도 `VOICE_API_URL` · `VOICE_API_TOKEN` 을 쓴다(`CALLS_ENABLED` 와 무관). 비워 두면 앱은 휴대폰의 음성 인식을 쓴다.

### 연습 전화

통화가 켜지면 함께 켜진다. `.env` 에 `PHONE_LINE` 을 비우면 `practice` 다. 운영 compose 는 개발용 수신 화면·대본 테스트 토큰·`say` 경로를 비운다. 포트는 통화와 같다.

### 실제 전화

`.env` 의 `PHONE_LINE` 이 `sip` 이면 `deploy.sh` 가 `sip` 프로필의 `livekit-redis`·`livekit-sip` 를 함께 올린다. 통화([켜기 전](#켜기-전-2))가 켜져 있어야 한다. 걸어 온 전화는 받지 않는다.

`livekit-sip` 는 TLS 발신에서 응답을 놓치는 것([livekit/sip#950](https://github.com/livekit/sip/issues/950))을 고친 버전(`deploy/livekit-sip`)을 쓴다. 수정이 든 정식 버전이 나오면 두 compose 의 `image` 를 `mirror.gcr.io/livekit/sip:<버전>`(다이제스트 고정)으로 되돌리고 `deploy/livekit-sip` 와 이미지 잡을 지운다.

#### 업체 콘솔

[한국AI통신](https://koreaaitel.com/docs/sip-trunk)에서 070 번호를 받는다.

| 곳 | 할 일 | `.env` |
|---|---|---|
| 전화번호 → SIP 단말 → 「Credential 추가」 | 허용 번호(ALLOWED NUMBERS)에 내 070 번호를 넣고 발급한다. 비밀번호는 이 화면에서만 보인다 | `domain` → `PHONE_SIP_HOST`, Authentication ID(`auth_id`, 발급 때 적은 USERNAME 과 같음) → `PHONE_SIP_USERNAME`, `password` → `PHONE_SIP_PASSWORD`, 클라이언트 설정의 Username(발신 번호) → `PHONE_SIP_NUMBER` |
| SIP 단말의 허용 IP | 서버의 나가는 공인 IP(권장) | |
| 부가서비스 → 통화 녹음 | 끔([통화 녹음](https://koreaaitel.com/docs/call-recording)). 켜면 업체가 통화를 저장한다 | |
| 전화번호 → 번호 상세 → 통화 녹음 | 끔 | |

SIP 업체의 음성 대역은 [네트워크 문서](https://koreaaitel.com/docs/network)에서 받아 `PHONE_SIP_MEDIA_ADDRESSES` 에 쉼표로 넣는다.

#### `.env`

| 키 | 값 |
|---|---|
| `PHONE_LINE` | `sip` |
| `PHONE_CARRIER` | `koreaaitel` |
| `PHONE_SIP_HOST` · `PHONE_SIP_USERNAME` · `PHONE_SIP_PASSWORD` | 위 발급 값 |
| `PHONE_SIP_PORT` | 비우면 5061 |
| `PHONE_SIP_NUMBER` | 내 070 번호 |
| `PHONE_SIP_PUBLIC_IP` | 서버의 공인 IP |
| `PHONE_SIP_LIVEKIT_API_KEY` · `PHONE_SIP_LIVEKIT_API_SECRET` | 임의 값. `LIVEKIT_API_KEY` 와 다르게, secret 은 32자 이상 영문·숫자 |
| `PHONE_SIP_MEDIA_ADDRESSES` | 업체의 음성 대역 |
| `PHONE_SIP_RTP_PORTS` | 비우면 `10000-10100` |
| `PHONE_NUMBER_HASH_KEY` | `openssl rand -hex 32`. 바꾸면 차단 목록이 맞지 않는다 |
| `PHONE_MONTHLY_MINUTES` · `PHONE_PER_DAY` | 비우면 월 50분, 사용자 하루 3통 |
| `PHONE_PLAN_NAME` | 업체 요금제 이름 |
| `PHONE_MAX_CONCURRENT` | 비우면 2(체험 요금제). 유료 개인 요금제는 5. 음성 게이트웨이의 `VOICE_MAX_SESSIONS` 를 앱 통화 자리(`CALLS_MAX_CONCURRENT`, 비우면 막지 않음)와의 합 이상으로 올린다 |
| `PHONE_BILLING_ANCHOR` | 업체 구독 시작 시각(예: `2027-01-05T14:00:00+09:00`). 비우면 매월 1일 |

#### 방화벽

| 방향 | 포트 | 열 곳 |
|---|---|---|
| 양방향 | RTP `PHONE_SIP_RTP_PORTS`/UDP | 업체 미디어 대역만 |
| 서버 → 업체 | 5061/TCP, RTP/UDP | |

클라우드 보안 목록에도 같은 표를 넣는다. Docker 가 게시한 포트는 호스트 방화벽의 입력 규칙을 거치지 않으므로 허용 대역은 `DOCKER-USER` 사슬에 넣는다. 배포 폴더에서 실행한다.

```bash
get() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d "\"'" | tr ',' ' '; }
ports="$(get PHONE_SIP_RTP_PORTS)"; ports="${ports:-10000-10100}"
dnat=(-m conntrack --ctstate DNAT --ctdir ORIGINAL --ctorigdstport)
sudo iptables -I DOCKER-USER -p udp "${dnat[@]}" "${ports/-/:}" -j DROP
for a in $(get PHONE_SIP_MEDIA_ADDRESSES); do sudo iptables -I DOCKER-USER -s "$a" -p udp "${dnat[@]}" "${ports/-/:}" -j RETURN; done
```

- `--ctstate DNAT` 은 게시한 포트로 들어온 연결만 잡는다. 서버가 업체로 거는 연결은 막지 않는다.
- `--ctdir ORIGINAL` 은 응답 패킷이 막히지 않게 규칙에 방향을 넣는다. 이 조건 없이 넣은 줄이 있으면 `sudo iptables -S DOCKER-USER` 로 보고 `-D` 로 지운 뒤 다시 넣는다. 새 줄만 더하면 남은 `DROP` 줄이 계속 버린다.
- 재부팅하면 사라지므로 Docker 가 뜬 뒤 다시 넣는다. 대역을 바꿀 때는 `sudo iptables -S DOCKER-USER` 로 보고 옛 줄을 `-D` 로 지운 뒤 넣는다.
- 서버에 공인 IPv6 주소가 있으면 호스트 방화벽에서도 RTP 포트를 닫는다.
- `firewall-cmd --reload` 뒤에는 `DOCKER-USER` 규칙이 사라질 수 있으니 다시 넣는다.

firewalld 의 `docker` 영역에 masquerade 가 켜져 있으면(`firewall-cmd --zone=docker --query-masquerade` 가 `yes`) 게시한 포트로 들어온 패킷의 출발 주소가 Docker 브리지의 게이트웨이로 바뀐다. 그러면 `PHONE_SIP_MEDIA_ADDRESSES` 의 허용 규칙과 맞지 않아 업체의 음성이 버려진다. 게이트웨이를 허용 주소에 더하지 않는다. 누가 보냈는지 가릴 수 없게 된다.

원래 주소는 nft 규칙으로 지킨다. 우선순위를 firewalld(110)보다 앞인 90 으로 둔다. RTP 범위는 `PHONE_SIP_RTP_PORTS` 에 맞춘다. 파일로 두고 `sudo nft -f <파일>` 로 넣으며, 다시 넣어도 줄이 겹치지 않는다. 재부팅하면 다시 넣는다.

```nft
table ip pickle_phone
delete table ip pickle_phone
table ip pickle_phone {
  chain postrouting {
    type nat hook postrouting priority 90; policy accept;
    ct status dnat meta l4proto udp ct original proto-dst 10000-10100 snat to ip saddr
  }
}
```

#### 확인

배포한 뒤 저장소 폴더에서 실행한다. 1분 안에 끝나고 전화를 걸지 않으며 `.env` 의 값을 찍지 않는다. `✗` 가 하나라도 있으면 0 이 아닌 값으로 끝난다.

```sh
sudo bash deploy/check-phone.sh <배포 폴더>/.env
```

`DOCKER-USER` 와 nft 표는 root 만 읽는다. 업체 통화 녹음은 조회할 수 없어 늘 「확인 못 함」이므로 콘솔에서 본다.

#### 체험에서 확인하는 순서

[7일 체험](https://koreaaitel.com/pricing)은 발신 10분, 동시 통화 2다. 체험 동안 `PHONE_MONTHLY_MINUTES=10` 으로 둔다. 통화마다 분을 올려 세고 하루 3통 한도가 있으므로 이틀 넘게 나눠 건다. 모두 통과하기 전에는 사용자에게 열지 않는다.

| 순서 | 확인 | 발신 분 |
|---|---|---|
| 0 | 업체 통화 녹음이 꺼져 있다. 콘솔의 과금 주기 시작 시각을 `PHONE_BILLING_ANCHOR` 에 넣는다 | 0 |
| 1 | 내 휴대전화로 건다. 발신 인증이 되고, 양방향 소리가 나며, 화면에 070 번호가 보인다 | 1 |
| 2 | 실제 ARS 에서 번호 누르기(DTMF)가 먹는다 | 2 |
| 3 | 사람 목소리의 인식과 응답 지연 | 2 |
| 4 | 음성 사서함 판별 | 1 |
| 5 | 실제 가게에서 첫 말과 침묵 처리 | 2 |
| 6 | 콘솔의 발신 분과 `check-phone.sh` 의 남은 분을 대조한다. 서버가 센 사용 분이 같거나 많다 | 0 |

남는 2분은 다시 거는 데 쓴다. 050X·15XX 로 걸 때의 요금은 걸지 않고 요금표와 업체 문의로 확인한다.

#### 개인정보 안내

- 서비스의 개인정보 처리 안내에 회선 업체를 적는다. 업체는 발신·수신 기록을 따로 보관하며, 앱에서 지워도 업체 기록은 지워지지 않는다.
- 상대의 말은 음성 인식과 모델 제공자에게 간다.
- 통화 녹음은 끈다. 상대에게는 첫 문장에서 AI 통화임을 알린다.
- 통화 소리는 남기지 않고, 로그에 번호·이름·용건·통화 글을 남기지 않는다.

#### 끄기와 차단

끄려면 `PHONE_LINE` 을 비우고 배포한 뒤 남은 컨테이너를 지운다.

```sh
docker compose -p pickle-clone -f docker-compose.prod.yml -f docker-compose.voice.yml --profile sip --project-directory <배포 폴더> rm -sf livekit-sip livekit-redis
```

전화 차단 목록(번호의 해시만 저장한다):

```sh
docker compose -f docker-compose.prod.yml run --rm worker phone-block block <번호>
docker compose -f docker-compose.prod.yml run --rm worker phone-block unblock <번호>
```

### mac 게이트웨이가 꺼졌을 때

| 때 | 사용자에게 보이는 것 |
|---|---|
| 통화를 시작 | 통화가 만들어지지 않고 「지금은 통화할 수 없어요」(`voice_unavailable`) |
| 통화 중 | 미리 만들어 둔 안내를 틀고 끊는다 |
| 연습 전화를 거는 때 | 벨이 울리지 않고 「연결 실패」 결과 말풍선 |

채팅·작업·예약은 그대로 돈다. 게이트웨이를 다시 실행하면 배포 없이 돌아온다([voice-gateway/README.md](../voice-gateway/README.md)).

### 끄기

통화와 연습 전화를 함께 끈다. `LIVEKIT_PUBLIC_URL` 을 비우고 배포한 뒤 남은 컨테이너를 지운다.

```sh
docker compose -p pickle-clone -f docker-compose.prod.yml -f docker-compose.voice.yml --project-directory <배포 폴더> rm -sf livekit voice
```

## 비밀 보관

### env 파일

배포 폴더에 둔다. `.env` 에는 노드·KMS 비밀값을 넣지 않는다.

| 파일 | 읽는 서비스 | 이름 |
|---|---|---|
| `.env.minio` | minio | `MINIO_KMS_SECRET_KEY` |
| `.env.vault-node` | vault-node, vault-setup | `CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID`(영문·숫자), `CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY` |
| `.env.vault-gate` | vault-gate | `VAULT_GATE_API_TOKEN`, `VAULT_GATE_WORKER_TOKEN`(서로 달라야 한다) |
| `.env.vault-api` | api, vault-setup | `VAULT_GATE_API_TOKEN`, `VAULT_LOG_READ_ACCESS_KEY`, `VAULT_LOG_READ_SECRET_KEY` |
| `.env.vault-worker` | worker | `VAULT_GATE_WORKER_TOKEN` |

`.env` 의 `VAULT_GATE_URL`(`http://vault-gate:8090`)이 없으면 비밀 도구·화면이 꺼진 채 돈다.

### 기록 버킷·계정

`deploy.sh` 가 배포마다 돌린다. 여러 번 돌려도 결과가 같다. 수동으로 실행할 때는 `deploy.sh` 와 같은 compose 인자에:

```sh
docker compose … run --rm -T vault-setup < deploy/vault-node/setup.sh
```

### 주의

- `.env.minio` 의 KMS 키는 한 번 켠 뒤 빼거나 바꾸지 않는다. MinIO 가 계정 목록과 기록을 읽지 못한다. 이 키를 쓰기 전의 compose 로 되돌리지 않는다.
- vault-node 는 접근을 메모리에만 둔다. 다시 만들거나 다시 시작하면 앱이 다시 열릴 때까지 접근이 없다. 이미지·설정·env 가 같으면 배포해도 그대로다.
- vault-node 에는 vault-gate 를 거쳐서만 닿는다. 노드 포트를 열거나 `vault-node`·`vault-out` 네트워크에 다른 서비스를 연결하지 않는다. `vault-out` 은 노드가 연결한 앱·메일에 요청을 보내는 길이라 바깥으로 나가는 HTTPS(443)와 메일(993·465)을 막지 않는다.

### 백업

DB, 기록 버킷(`pickle-log-0000`, `<8자리>-pickle-log-0000`), KMS 키를 함께 백업해야 의미가 있다. `appkeys` 볼륨(자동으로 만든 연락처 해시 키)도 DB 와 함께 백업한다.

## 관리자 화면

`/admin` 에서 문제 신고, 사용자, 승인, 번호 차단, 한도를 다룬다([명세](spec/24-admin.md)).

### 켜기

1. 외부 로그인(`OIDC_PROVIDERS`)이나 이메일·비밀번호 로그인이 켜져 있어야 한다. 둘 다 꺼진 서버에 `ADMIN_USERS` 가 있으면 api 가 뜨지 않는다. 전화번호로만 가입한 계정은 관리자가 될 수 없다.
2. 관리자가 될 계정으로 앱에 먼저 가입하고 계정 id 를 찾는다.

   ```sh
   docker compose -f docker-compose.prod.yml run --rm api account list
   ```

3. `.env` 의 `ADMIN_USERS` 에 id 를 쉼표로 적고 api 를 다시 띄운다(`start.sh` 서버는 `./start.sh`).

비면 `/admin` 아래의 모든 길과 `/partners/apply` 가 404 다. 관리자 쿠키는 Secure 라 https(또는 같은 기계의 `localhost`·`127.0.0.1`)로 연다.

### 관리자 빼기

`ADMIN_USERS` 에서 id 를 지우고 api 를 다시 띄운다. 요청마다 다시 보므로 들어와 있던 세션도 로그인 화면으로 간다. 하나도 남지 않으면 화면이 닫힌다.

### `STAFF_ACCESS_KEYS` 에서 옮기기

직원용 길과 `STAFF_ACCESS_KEYS` 는 없다. `.env` 에서 그 값을 지우고 직원의 계정 id 를 `ADMIN_USERS` 에 적는다. 값이 남아 있으면 api 가 뜰 때 바뀌었다고 로그로 알린다. 대화 열람 기록에는 관리자의 계정 id 가 남는다.

### 서버 명령

화면 없이 쓰는 명령은 그대로다.

| 명령 | 하는 일 |
|---|---|
| `worker suspend <계정 id> "<까닭>"` · `worker unsuspend <계정 id>` | 정지·풀기(아래 「계정 정지」) |
| `api waitlist --count <수>` | 가입 대기자에게 초대 보내기 |
| `api node /app/server/apps/api/dist/reviewMain.js list` · `… grant <id>` · `… reject <id>` | 후기 링크 검토 |
| `worker phone-block block <번호>` · `… unblock <번호>` | 전화 차단 목록 |

모두 `docker compose -f docker-compose.prod.yml run --rm` 뒤에 붙인다.

## 계정 정지

```sh
docker compose -f docker-compose.prod.yml run --rm worker suspend <계정 id> "<까닭>"
docker compose -f docker-compose.prod.yml run --rm worker unsuspend <계정 id>
```

까닭은 앱에 적은 그대로 보인다. 비우면 앱의 기본 문구가 보인다.

## 계정 삭제

기본은 꺼져 있다. 값 없이 처음 띄운 `start.sh` 서버만 켜져 있고, 장부 버킷(`pickle-deletions`)과 아래 2번의 DB 로그 설정, 3번은 `start.sh` 가 한다. 작업 컴퓨터가 필요해서, `start.sh` 가 켠 것은 `COMPUTER_ENABLED=0` 을 적으면 함께 꺼진다. 남이 가입하는 서버는 1·2·4·6번을 마저 하고, 쓰지 않으면 `ACCOUNT_DELETION_ENABLED=0` 을 적는다. 끄면 `DELETE /v1/me` 가 없고 앱에 줄이 보이지 않는다. 이미 접수한 삭제는 꺼도 worker 가 끝낸다.

### 켜기 전

1. DB·객체 백업 보관 기간을 35일 이내로 줄이고, 그보다 오래된 백업을 지운다.
2. 서버 로그 보관 기간이 30일 이내인지 확인한다.
   - Postgres 는 기본값에서 오류의 `DETAIL`(겹친 키 값 등)과 `STATEMENT` 를 로그에 남긴다. 둘을 끈다. DB 재시작은 없고 열려 있는 연결에도 적용된다.

     ```sh
     docker compose -f docker-compose.prod.yml exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
       -c "ALTER SYSTEM SET log_error_verbosity = terse" \
       -c "ALTER SYSTEM SET log_min_error_statement = panic" \
       -c "SELECT pg_reload_conf()"'
     docker compose -f docker-compose.prod.yml exec db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
       -c "SHOW log_error_verbosity" -c "SHOW log_min_error_statement"'
     ```

     두 번째 명령에 `terse` 와 `panic` 이 나오면 된 것이다. `ERROR` 줄 자체에는 잘못 들어온 입력값이 남을 수 있어 보관 기간은 그대로 지킨다.
   - 컨테이너 로그를 크기로만 돌리면 양이 적은 서비스는 30일 넘게 남는다. 컨테이너마다 첫 로그의 날짜가 30일 안인지 본다.

     ```sh
     for c in $(docker compose -p pickle-clone ps -aq); do
       echo "$(docker inspect -f '{{.Name}}' "$c") $(docker logs -t "$c" 2>&1 | head -n 1 | cut -c1-10)"
     done
     ```
3. 삭제 장부 버킷을 Object Lock 으로 만들고 90일 보존·91일 만료를 건다.

   ```sh
   mc mb --with-lock store/<장부 버킷>
   mc retention set --default COMPLIANCE 90d store/<장부 버킷>
   mc ilm rule add --expire-days 91 --noncurrent-expire-days 1 store/<장부 버킷>
   ```

4. 장부 버킷은 객체 백업에서 되살리는 대상에서 뺀다. 서버를 통째로 잃어도 남게 다른 저장소에 복제한다.
5. `.env` 에 `ACCOUNT_DELETION_ENABLED=1`, `ACCOUNT_DELETION_BUCKET=<장부 버킷>` 을 넣고 api·worker 를 다시 만든다.
   - api·worker 는 버킷이 없거나 Object Lock 기본 보존(COMPLIANCE)이 없으면 뜨지 않는다. 장부 버킷은 앱이 만들지 않는다.
   - worker 는 `MINIO_ENDPOINT`·`ACCOUNT_DELETION_BUCKET`·작업 컴퓨터 launcher(`COMPUTER_ENABLED=0` 이 아니고 `LAUNCHER_URL` 이 있다) 가운데 하나라도 없으면 뜨지 않는다.
6. `bash deploy/check-deletion.sh` 를 돌리고 cron 에 건다. 버킷·잠금과 24시간 넘게 남은 삭제를 보고, 문제면 0 이 아닌 코드로 끝난다. 아래 줄은 실패할 때만 출력해 cron 이 `MAILTO` 로 보낸다.

   ```cron
   MAILTO=<운영자 메일>
   17 * * * * out=$(bash <저장소>/deploy/check-deletion.sh 2>&1) || echo "$out"
   ```

### 복원

백업 시점 뒤에 삭제한 계정은 복원하면 되살아난다. api·worker 를 열기 전에 장부대로 다시 지운다.

```mermaid
flowchart LR
  A[api·worker·voice 멈춤] --> B[DB·객체 복원] --> C[redelete] --> D[서비스 열기]
```

```sh
# 통화를 켠 서버는 -f docker-compose.voice.yml 을 겹치고 voice 도 멈춘다
docker compose -f docker-compose.prod.yml stop api worker
docker compose -f docker-compose.prod.yml run --rm worker redelete
```

`left` 에 계정이 남으면 종료 코드가 1 이다. 원인(객체 저장소·launcher)을 고치고 다시 돌린 뒤에 연다.

장부가 0건이어도 종료 코드가 1 이다. 장부 버킷 이름과 복제를 확인하고, 삭제한 계정이 정말 없으면 `redelete --allow-empty` 로 돌린다.

`check-deletion.sh` 의 남은 삭제와 worker 로그의 `account_delete_stuck` 은 24시간 넘게 못 지운 계정이다. 1시간마다 다시 하니 객체·볼륨 삭제가 실패하는 원인을 고친다.


## 그 밖의 env

값의 뜻과 기본값은 [`.env.example`](../.env.example). 모두 `.env` 에 적는다.

| 키 | 비우면 |
|---|---|
| `USAGE_DAILY_UNITS`, `USAGE_MODEL_WEIGHTS`, `USAGE_CALL_MINUTE_UNITS` | 하루 10000000, `haiku=1,sonnet=3,opus=5`, 통화 1분 50000. 하루 양에 `0` 을 적으면 한도를 끈다 |
| `USAGE_WEEKLY_UNITS`, `USAGE_MONTHLY_UNITS`, `USAGE_YEARLY_UNITS` | 그 한도가 없다 |
| `USAGE_EVENT_ID`, `USAGE_EVENT_FROM`, `USAGE_EVENT_UNTIL`, `USAGE_EVENT_TICKETS` | 기간 행사가 없다 |
| `TICKET_PRICE_HALF`, `TICKET_PRICE_FULL` | 2300, 4600(원) |
| `PLAY_BILLING_PACKAGE`, `PLAY_BILLING_SERVICE_ACCOUNT_JSON` | 안드로이드 앱에서 티켓을 팔지 않는다 |
| `APPSTORE_KEY_ID`, `APPSTORE_ISSUER_ID`, `APPSTORE_PRIVATE_KEY`, `APPSTORE_BUNDLE_ID` | 아이폰 앱에서 티켓을 팔지 않는다 |
| `PLAY_BILLING_PRODUCT_FULL`·`_HALF`, `APPSTORE_PRODUCT_FULL`·`_HALF` | 상품 id 는 `ticket_full`, `ticket_half` |
| `APPSTORE_SANDBOX` | 운영 App Store 에 확인한다 |
| `TICKET_STORE_PROVIDER` | 시험용 스토어가 없다 |
| `WALLET_PROVIDER` | 간편결제가 없다 |
| `MIN_APP_VERSION_ANDROID`, `MIN_APP_VERSION_IOS`, `IOS_APP_DOWNLOAD_URL` | 업데이트를 요구하지 않는다 |
| `STORE_REVIEW_PROMPT` | 앱 장터의 평가 창을 요청하지 않는다 |
| `PRIVACY_EMAIL`, `PRIVACY_POLICY_URL` | 앱이 그 줄을 숨긴다 |
| `PASSKEY_ORIGINS`, `PASSKEY_RP_ID` | 패스키가 꺼진다. 도메인만 비우면 `PUBLIC_BASE_URL` 의 호스트 |
| `INTEGRITY_CHECK` | 로그인 때 기기·설치를 확인하지 않는다 |
| `NAVER_SETUP_ENABLED` | 네이버 메일 설정 맡기기가 꺼진다 |
| `FINANCE_PROVIDER`, `FILE_SCANNER_PROVIDER` | 금융 계좌 읽기가 없고, 첨부를 검사하지 않는다 |
| `PARTNER_STUB_ALLOW` | 파트너 어댑터 주소에 `stub` 을 받지 않는다 |
| `STUB_ALLOW` | 날씨·길 찾기·지도·그림·읽기·파일 검사·금융·간편결제·티켓 스토어·기기 확인의 `stub` 값을 비운 것으로 본다 |
