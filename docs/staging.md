# 스테이징

| 항목 | 값 |
|---|---|
| `<STAGING_HOST>` | 저장소 Secret `STAGING_SERVER_URL` · 대장의 `review-env readme pickle` |
| api | `http://<STAGING_HOST>:55400` |
| 메일함(mailpit) | `http://<STAGING_HOST>:55408` |
| mock IdP | `http://<STAGING_HOST>:55401` |
| 이미지 | `ghcr.io/farrar142/pickle-clone:<main sha>` (운영과 같은 이미지) · 가짜 전화 상대는 `<main sha>-carrier`(release 가 올리는 arm64, 스테이징 전용). 스테이징 호스트에서는 빌드하지 않는다 |
| 테스트용 쇼핑몰 | `http://<SHOP_HOST>:8091` |
| 테스트용 쇼핑몰(비밀 흐름) | `http://<SHOP_SITE_HOST>:8091/login` · `/checkout` · `/notice` |
| mock 결제 대행 프레임 | `http://<SHOP_PAY_HOST>:8091/pay/frame` (`/checkout` 이 연다) |
| 다른 쇼핑몰(같은 결제 프레임) | `http://<SHOP_OTHER_HOST>:8091/checkout` |
| APK | 릴리스의 `pickle-staging-0.1.<판>.apk` (`<운영 applicationId>.staging`, 앱 이름 「피클 스테이징」) |
| APK 서버 주소 | 빌드 때 `PICKLE_STAGING_URL`(CI 는 Secret `STAGING_SERVER_URL`). 평문은 그 호스트만 허용 |

## env

| 대상 | 키 | 값 |
|---|---|---|
| mock IdP | `NODE_ENV` | `production` (이미지 기본) |
| mock IdP | `DEV_IDP_ALLOW` | `1` (없으면 멈춘다) |
| mock IdP | `DEV_IDP_HOST` | `0.0.0.0` |
| mock IdP | `DEV_IDP_PORT` | `8090` |
| mock IdP | `DEV_IDP_ISSUER` | `http://<STAGING_HOST>:55401` |
| mock IdP | `PICKLE_AUTH_CLIENT_ID` · `PICKLE_AUTH_CLIENT_SECRET` · `PICKLE_AUTH_REDIRECT_URI` | api 와 같은 값 |
| 테스트용 쇼핑몰 | `DEV_SHOP_ALLOW` | `1` (없으면 멈춘다) |
| 테스트용 쇼핑몰 | `DEV_SHOP_HOST` | `0.0.0.0` |
| 테스트용 쇼핑몰 | `DEV_SHOP_PORT` | `8091` |
| 테스트용 쇼핑몰 | `DEV_SHOP_SITE_HOST` | `<SHOP_SITE_HOST>` |
| 테스트용 쇼핑몰 | `DEV_SHOP_PAY_HOST` | `<SHOP_PAY_HOST>` (없으면 `/checkout` 만 503) |
| 테스트용 쇼핑몰 | `DEV_SHOP_OTHER_HOST` | `<SHOP_OTHER_HOST>` |
| 스텁 모델 | `DEV_LLM_SHOP_URL` · `DEV_LLM_OTHER_SHOP_URL` | `docs/dev-llm.md`. 나머지(api·worker·voice 의 모델 env, `dev-llm` 서비스)는 스테이징 compose 가 정한다. `.env` 의 실제 모델 자격(Gemini·로컬 모델·모델 브리지 포함)은 비운다. 모델 주소를 바꿀 때만 `STAGING_LLM_URL` |
| api | `PUBLIC_BASE_URL` | `http://<STAGING_HOST>:55400` |
| api | `PICKLE_AUTH_ISSUER` | `http://<STAGING_HOST>:55401` (`DEV_IDP_ISSUER` 와 같게) |
| api·worker | `AI_IDENTITY_TOKEN_URL` | Anthropic 신원 토큰 발급 주소. 스테이징 `PICKLE_AUTH_ISSUER` 는 mock IdP 라서 machine client 요청이 400 이 난다 — 실제 OIDC 공급자의 `/token` 주소를 넣는다(비우면 `PICKLE_AUTH_ISSUER/token`) |
| api | `PICKLE_AUTH_REDIRECT_URI` | `http://<STAGING_HOST>:55400/auth/callback` |
| api | `OIDC_PROVIDERS` | `main` |
| api | `OIDC_MAIN_ISSUER` · `OIDC_MAIN_CLIENT_ID` · `OIDC_MAIN_CLIENT_SECRET` · `OIDC_MAIN_REDIRECT_URI` | `PICKLE_AUTH_*` 의 같은 값 |
| api | `OIDC_MAIN_ALLOW_HTTP` | `1` (mock IdP 만) |
| api | `OIDC_MAIN_SUBJECT_KEY` | `oidc` |
| api | `OIDC_MAIN_BUTTONS` | `google:Google로 계속하기,kakao:카카오로 계속하기` |
| api | `OIDC_MAIN_BUTTON_GOOGLE_ENTRY` · `…_KAKAO_ENTRY` | `<OIDC_MAIN_ISSUER>/login/google?next={authorize_path}` · `…/login/kakao?next={authorize_path}` |
| api | `ANDROID_PACKAGE` | `<운영 applicationId>.staging` |
| api·worker | `VAULT_GATE_URL` | `http://vault-gate:8090` (없으면 비밀 보관이 꺼진다) |
| api·worker | `VAULT_ALLOW_HTTP_HOSTS` | `<SHOP_HOST>,<SHOP_SITE_HOST>,<SHOP_PAY_HOST>,<SHOP_OTHER_HOST>` (스테이징만. 라벨 둘 이상의 이름. `http` 인 테스트용 쇼핑몰에 입력하려면 결제 프레임과 그 상위 문서의 호스트가 모두 있어야 한다) |
| 비밀 보관 | `.env.minio` · `.env.vault-node` · `.env.vault-gate` · `.env.vault-api` · `.env.vault-worker` | 이름은 `docs/operations.md` 「비밀 보관」 |

## 실행

```sh
node /app/server/apps/api/dist/devIdpMain.js
node /app/server/apps/api/dist/devShopMain.js   # 테스트용 쇼핑몰
node /app/server/apps/api/dist/devLlmMain.js    # 스텁 모델(docs/dev-llm.md). 스테이징 compose 에 들어 있다
node /app/server/apps/api/dist/devGoogleMain.js  # mock Google(DEV_GOOGLE_ALLOW=1). 스테이징 compose 에 들어 있고 55404 로 연다
node /app/server/apps/api/dist/devImapMain.js    # mock IMAP(DEV_IMAP_ALLOW=1). 스테이징 compose 에 들어 있다. 계정은 server/apps/api/src/dev/devImap.ts
```

스테이징 compose 에 새 서비스를 더하면 쓰는 쪽(api·worker)의 `depends_on` 에 넣는다. 갱신할 때는 서비스를 골라 실행하므로 `depends_on` 에 없는 서비스는 실행되지 않는다.

스테이징 compose 는 worker·voice 에 `PUSH_OVER_SOCKET=1` 을 기본으로 준다: `.env` 에 `FCM_SERVICE_ACCOUNT_JSON` 이 있어도 알림이 WebSocket 에 함께 실려 확인 스크립트가 받는다.

스테이징 compose 는 api·worker 에 `WEATHER_PROVIDER=stub` 을 기본으로 준다: 확인 스크립트가 아침 브리핑의 날씨 줄을 본다. `.env` 의 값이 있으면 그것을 쓴다.

## fetcher

- 서브넷 기본값은 `10.241.2.0/24`(`FETCHER_LINK_SUBNET`) · `10.241.3.0/24`(`FETCHER_SUBNET`) 로 운영과 겹치지 않는다. 아웃바운드 차단 규칙 하나가 둘 다에 적용된다([운영](operations.md#fetcher)).
- 테스트용 쇼핑몰을 `http`·사설 주소로 받으려면 `.env` 에 `FETCH_ALLOW_HOSTS`(`host[:port]`, 쉼표 구분)와 `DEV_FETCH_ALLOW=1` 을 넣고, 아웃바운드 차단의 `LIVE_FW_ALLOW` 에 그 주소를 둔다. 여기 적은 호스트의 `https` 주소는 `http` 로 받고 요청 빈도를 제한하지 않는다(지켜보기의 작업 컴퓨터도 `http` 로 연다). 채팅으로 만드는 지켜보기 주소는 `https` 만 받아서 마련한 방법이다.
- 자동화 확인은 `AUTOMATIONS_ENABLED=1` 과 `FETCH_ALLOW_HOSTS` 의 `<SHOP_HOST>:8091,<SHOP_SITE_HOST>:8091`(`STAGING_SHOP_URL` 과 같은 host, 그리고 로그인 상태를 두는 쇼핑몰 host) 이 있어야 통과한다. 작업 컴퓨터는 `FETCH_ALLOW_HOSTS` 를 worker 의 `.env` 에서 읽어 같은 host 를 `http` 로 연다. worker 의 `DEV_CLOCK_ALLOW`·`FEATURE_SWEEP_MS` 는 스테이징 compose 의 기본값을 쓴다.

아이폰 시뮬레이터용 개발 앱 스킴은 스테이징 compose 가 `IOS_DEV_APP_SCHEME=pickleclone-dev` 로 켠다(api 시작 로그에 경고가 남는다). 끄려면 `.env` 에 `IOS_DEV_APP_SCHEME=` 를 적는다. 켠 스테이징은 시험 계정만 쓴다.

## 계정 삭제

스테이징 compose 는 계정 삭제를 켠다. 일회성 서비스 `deletion-ledger` 가 MinIO 에 Object Lock(COMPLIANCE) 장부 버킷을 만들고(보존 1일, 만료 2일), api·worker 는 그것이 끝난 뒤에 뜬다. 여러 번 돌려도 결과가 같다. 끄려면 `.env` 에 `ACCOUNT_DELETION_ENABLED=0`, 버킷 이름을 바꾸려면 `ACCOUNT_DELETION_BUCKET`(비우면 `pickle-staging-deletions`). 확인은 `PICKLE_PROJECT=<스테이징 프로젝트> bash deploy/check-deletion.sh`.

## 이메일 가입·로그인

스테이징 compose 는 api 의 로그인 방법을 외부 OIDC 와 이메일 둘 다로 켜고, 메일을 안의 `mailpit` 으로만 보낸다(밖으로 나가지 않는다). 확인 코드는 메일함 화면에서 읽는다. 메일함에는 시험 계정의 메일만 넣는다. 가입에는 초대 코드가 든다.

| 키 | 값 |
|---|---|
| `STAGING_LOGIN_METHODS` | 비우면 `oidc,password` |
| `MAILPIT_BIND_PORT` | 비우면 55408. `LIVE_BIND_IP` 에 연다 |
| `STAGING_MAIL_PRESET` · `STAGING_MAIL_HOST` · `STAGING_MAIL_PORT` · `STAGING_MAIL_TLS` · `STAGING_MAIL_FROM` | 비우면 `custom` · `mailpit` · `1025` · `none` · `pickle@localhost`. `.env` 의 `MAIL_*` 는 쓰지 않는다 |

## 가짜 제공사와 금고 노드

- `dev-tls` 가 가짜 Google·MCP 를 `https://dev-google.test`·`https://dev-mcp.test` 로 연다. 인증서는 `dev-tls-certs` 가 볼륨 `dev-tls` 에 한 번 만든다.
- `vault-node` 는 그 CA 를 더 믿는 시험 이미지(`deploy/vault-node/test-ca.patch`)다. 운영·기본 compose 는 쓰지 않는다.
- 폰이 여는 동의 화면은 `http` 그대로다(`DEV_AUTHORIZE_OPEN`).
- 작업 컴퓨터도 같은 CA 를 믿고 `dev-mcp.test` 에 닿는다(런처의 `DEV_COMPUTER_CA_FILE`·`DEV_COMPUTER_PEER_SERVICE`·`DEV_COMPUTER_PEER_HOSTS`). 스텁 compose 의 `stub-mcp` 프로필도 같고, 운영에는 없다.
- 네이버 메일은 노드를 거치지 않는다(노드의 메일 서버 주소가 고정이다).

## 직접 조작

`-f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml -f docker-compose.staging.yml` 로 실행한다. live 는 프록시 없이 `http` 로 연다. 방화벽·3478 은 [operations.md](operations.md) 「직접 조작」.

| 키 | 값 |
|---|---|
| `LIVE_PUBLIC_URL` | `http://<STAGING_HOST>:55403` |
| `LIVE_BIND_IP` | live 포트를 열 호스트 주소 |
| `LIVE_BIND_PORT` | 비우면 55403 |
| `LIVE_INTERNAL_TOKEN` · `LIVE_TURN_SECRET` | 임의 값 |
| `LIVE_TURN_URLS` · `LIVE_TURN_IP` | 운영과 같은 형식 |
| `LIVE_REDIS_PASSWORD` · `LIVE_REDIS_ADMIN_PASSWORD` | 영문·숫자 |
| `TAKEOVER_HOLD_SECONDS` · `TAKEOVER_DRIVE_SECONDS` | 비우면 180 |
| Secret `STAGING_LIVE_URL` | `LIVE_PUBLIC_URL` 과 같은 값(APK 빌드) |

- 테스트용 쇼핑몰 도메인이 사설·`100.64/10` 주소로 풀리면 방화벽 규칙이 막는다. `apply`·`status` 에 `LIVE_FW_ALLOW=<그 주소>` 를 준다.
- 운영과 같은 호스트라면 `LIVE_TURN_IP` 를 운영과 다르게 한다(3478 이 겹친다). 방화벽 규칙은 호스트에 한 벌이라 작업 풀을 운영과 같게 둔다.

## 통화

livekit·음성 에이전트는 「직접 조작」의 compose 파일 묶음에 있다. livekit 은 프록시 없이 `ws` 로 연다. 키는 비워도 스테이징 기본값으로 실행된다.

| 키 | 값 |
|---|---|
| `CALLS_ENABLED` | `1` |
| `LIVEKIT_PUBLIC_URL` | `ws://<STAGING_HOST>:55405` (앱은 평문을 이 호스트만 허용) |
| `VOICE_API_URL` · `VOICE_API_TOKEN` | 음성 게이트웨이 |
| `PHONE_STUB_TOKEN` | 개발용 수신 화면(api 의 `/__dev/phone`)의 토큰. 마이크는 https·localhost 주소로 열어야 켜진다 |
| `LIVEKIT_API_KEY` · `LIVEKIT_API_SECRET` | 비우면 스테이징 기본값 |
| `LIVEKIT_BIND_IP` · `LIVEKIT_NODE_IP` | 비우면 `LIVE_BIND_IP` |
| `LIVEKIT_BIND_PORT` · `LIVEKIT_TCP_PORT` · `LIVEKIT_UDP_PORT` | 비우면 55405 · 55406 · 55407 |

- 전화: compose 가 실제 전화의 코드 경로(`PHONE_LINE=sip`)를 가짜 상대(`deploy/fake-carrier`)에 붙인다. 진짜 업체나 바깥 SIP 로는 나가지 않는다 — livekit-sip·livekit-redis·가짜 상대는 바깥 길이 없는 `fake-phone` 망에만 있고 호스트에 포트를 내지 않는다. 새로 넣을 비밀 값은 없다.
- 채팅에 `확인 식당 02-0000-0011에 1월 2일 저녁 7시 2명 예약 전화해 줘` 라고 하면 스텁 모델이 허락 카드를 띄우고, 「걸기」를 누르면 가짜 상대가 받는다(상대 이름·날짜·시각·용건은 바꿔도 된다).
- 밤에도 걸리고, 하루 통수는 사용자당 100통이다(`DEV_CLOCK_ALLOW=1` 과 가짜 상대가 함께일 때만).
- `STAGING_PHONE_LINE=stub` 이면 연습 전화로 돈다. 채팅에 `동네 치과에 12월 30일 저녁 7시 진료 예약 되는지 연습 전화해 줘`.
- `fake-phone` 망의 대역은 `10.242.0.0/24` 다. 호스트의 다른 망과 겹치면 `STAGING_PHONE_NET`(앞 세 자리, 예: `10.243.0`)으로 바꾼다.

| 번호 | 가짜 상대 |
|---|---|
| `02-0000-0011` | 예약을 받아 주는 가게 |
| `02-0000-0012` | 다른 시간(저녁 8시)을 내놓는 가게 — 질문 카드가 뜬다 |
| `02-0000-0013` | 「잠시만요」로 보류했다가 받는 가게 |
| `02-0000-0014` | 예약이 안 된다는 가게. 다시 물으면 한 번 더 거절하고, 그다음 말을 듣고 끊는다 |
| `02-0000-0015` | 자동 안내(ARS). 1번·0번을 누르면 `0011` 의 가게. 20초 동안 안 누르면 안내를 한 번 더 튼다 |
| `02-0000-0016` | 묻는 말에 답하는 가게(일요일 영업, 오전 11시~저녁 9시) |
| `02-0000-0017` | 예약 전에 「아기 의자 필요하세요?」(카드에 없는 것)를 묻는 가게. 답을 들으면 그대로 되말하고 예약을 받는다 |
| `02-0000-0018` | 인사하고 예약 말을 들은 뒤로는 아무 말도 하지 않는 가게 |
| `02-0000-16xx` | AI 전화를 거절하는 사람. 한 번 걸면 그 번호는 막히므로 다음에는 끝 두 자리를 바꾼다 |
| `02-0000-0004` | 음성사서함 |
| `02-0000-0005` | 안 받는 번호 |

- `0011`·`0012`·`0013`·`0016`·`0017` 은 마지막 대답 뒤에도 말이 오면 「네, 맞아요」로 답하고, 30초(`0012` 는 120초) 조용하면 끊는다. `0012` 는 다른 시간을 내놓은 뒤로 말이 올 때마다 「네, 맞아요」로 답한다. 통화는 길어야 4분이다. 말은 1.5초(`0017` 은 「아기 의자」를 물은 뒤 0.5초) 조용하면 끝난 것으로 본다.
- 이 번호들은 `PHONE_CARRIER=fake` 와 `PHONE_FAKE_ALLOW=1` 이 함께일 때만 번호로 인정된다. 진짜 업체 설정에서는 걸리지 않는다.
- 가짜 상대의 말은 합성음이고, 대답은 게이트웨이의 받아쓰기를 거친다.
- mac 게이트웨이가 꺼지면 통화는 `voice_unavailable`, 전화는 「연결 실패」가 된다. 확인 스크립트는 「끊긴 곳: 게이트웨이」를 출력한다.
- 끄기: `CALLS_ENABLED` 를 비우고 다시 실행한다. 확인 스크립트의 통화 항목은 건너뛴다.

## 테스트용 쇼핑몰 도메인

- 셋 다 라벨 둘 이상의 호스트 이름이다(IP·포트·스킴 없이). 셋의 등록 도메인(eTLD+1)이 서로 달라야 한다.
- 셋 다 작업 컴퓨터 컨테이너에서 테스트용 쇼핑몰의 같은 포트로 풀려야 한다. 결제 프레임의 포트는 쇼핑몰을 연 주소의 것을 따른다.
- `<SHOP_HOST>` 는 지금 쓰는 이름 그대로 두면 된다(어느 이름으로 열어도 같은 페이지가 나온다).

| 테스트 값 | |
|---|---|
| 문자 인증번호 | `GET http://<SHOP_HOST>:8091/__code` — `sms@example.test` 에 마지막으로 낸 번호(`{"code":"…"}`, 없으면 404) |
| 계정 | `shopper@example.test`(2단계 없음) · `totp@example.test`(TOTP) · `sms@example.test`(화면에 번호) |
| 비밀번호 | `fake-password-not-real` |
| TOTP 키 | `PICKLEFAKETOTPSECRET` |
| 카드 | `4111 1111 1111 1111` · `12/99` · CVC `000` · `TEST HOLDER` |

결과 수는 `/__hits` 의 `/login/ok`·`/login/fail`, `/otp/ok`·`/otp/fail`, `/pay/ok`·`/pay/fail`, `/notice/ok`·`/notice/leak`.

## 에뮬레이터 확인

```sh
adb install -r pickle-staging-0.1.<판>.apk
adb shell am start -n <운영 applicationId>.staging/app.pickleclone.MainActivity
```

| 로그인 | 방법 |
|---|---|
| 사용자 고르기 | 앱 로그인 버튼 → mock IdP 화면에서 `dev-user-1`~`3` |
| 새 사용자 | mock IdP 화면의 이름 칸에 넣고 「로그인」 |
| 바로 로그인 | mock IdP 화면의 주소에 `sub=dev-user-1` 을 붙인다: `/login/google?sub=dev-user-1&next=…`(`dev_sub` 도 같다) |
| 앱으로 돌아오기 | 브라우저의 「앱에서 열기」 |

## 허락 흐름 확인

컴퓨터가 `<SHOP_HOST>` 에 닿아야 한다. 자율 수준은 채팅으로 바꾸거나 세팅 때 고른다. 말에는 가게 주소를 함께 적는다(예: 「`<SHOP_HOST>:8091` 에서 쿠키 가격 알려 줘」).

| 말 | 최소(`ask_always`) | 중간(`ask_irreversible`) | 최고(`ask_when_needed`) |
|---|---|---|---|
| 「가격 알려 줘」 | 허락 없이 | 허락 없이 | 허락 없이 |
| 「담아 줘」 | 허락 카드 | 허락 없이 | 허락 없이 |
| 「주문해 줘」 | 허락 카드 | 허락 카드 | 판단(기록만) |

- 카드에서 승인하면 「주문 완료」까지, 거절하면 주문하지 않고 작업이 완료로 끝난다.
- 「주문 완료」까지 갔는지는 `http://<SHOP_HOST>:8091/__hits` 의 `/done` 수로 본다.

## 주문·결제 한 번에 확인

```bash
pnpm install && pnpm build
node server/apps/api/node_modules/playwright-core/cli.js install chromium   # 직접 조작 항목
STAGING_URL=https://<STAGING_HOST> STAGING_SHOP_URL=http://<SHOP_HOST>:8091 STAGING_LIVE_URL=<LIVE_PUBLIC_URL> \
STAGING_MAIL_URL=http://<STAGING_HOST>:55408 STAGING_INVITES=<초대 코드>,<초대 코드>,… node scripts/staging/check.mjs
```

| env | 뜻 |
| --- | --- |
| `STAGING_URL`·`STAGING_SHOP_URL` | api 와 테스트용 쇼핑몰의 주소(필수) |
| `STAGING_LIVE_URL` | live 의 공개 주소. 없으면 직접 조작 항목을 건너뛴다 |
| `STAGING_MAIL_URL` | 메일함 주소. 없으면 이메일 가입·로그인 항목을 건너뛴다. 처음 가입할 때 초대 코드 하나가 더 든다 |
| `STAGING_FPS` | `1` 이면 직접 조작만 돌며 30초씩 받은 fps 를 혼자일 때·다른 작업 컴퓨터가 돌 때 잰다(사용자 하나 더) |
| `STAGING_LIVE_TCP` | `1` 이면 TCP 중계만 남기고 본다 |
| `STAGING_INVITES` | 쉼표 목록. 아직 가입하지 않은 테스트 사용자 수만큼: 처음 돌릴 때 39개(`STAGING_LIVE_URL` 이 없으면 38개, `STAGING_FPS=1` 이면 2개). 다음부터는 같은 사용자를 다시 써서 계정 삭제 항목의 1개만 든다(`STAGING_FPS=1` 은 0개). `ADMIN_USERS` 를 넣은 서버는 처음에도 다음에도 1개가 더 든다(「관리자 화면」). 모자라면 필요한 수를 말하고 멈춘다 |
| `STAGING_USER_PREFIX` | 테스트 사용자 이름의 앞머리(기본 `check`). 같은 앞머리로 동시에 두 번 돌리지 않는다 |
| `STAGING_ONLY` | 돌릴 항목 번호의 쉼표 목록(예: `7,18`). 적은 번호만 돈다(비밀 값 검색도 `6` 을 적어야 돈다). 하나도 맞지 않으면 실패다. 마지막 줄에 `전체를 돌리지 않았다` 가 찍힌다 |
| `STAGING_HOLD_SECONDS` | worker 의 `PERMISSION_HOLD_SECONDS`(기본 30) |
| `STAGING_DEADLINE_SECONDS` | 전체 시간 한도(기본 300). 마지막 25초는 비밀 값 검색에 쓴다 |

통화 항목은 LiveKit 에 직접 접속한다(`LIVEKIT_PUBLIC_URL` 의 신호 포트와 TCP·UDP 소리 포트). `say` 로 한 번, `scripts/staging/call.wav`(합성음)로 한 번 말해 말풍선과 답 소리를 확인하고, 말 끝에서 글·답 글·첫 소리까지의 시간을 출력한다. 안 되면 「끊긴 곳」을 함께 출력하고, 통화가 꺼진 서버에서는 건너뛴다.

시간 한 줄은 명세 07 §4 의 첫 소리 목표(중앙값, mac 모델 2.0초 · 모델 브리지 3.0초)와 견준다. 스테이징은 스텁 모델이라 모델의 첫 문장(잰 값: mac 0.15초, haiku 1.1~1.3초, sonnet 1.2~1.8초)이 빠져 있고, 첫 소리에는 「음,」 같은 짧은 말도 든다.

전화 항목은 통화 항목이 끝난 뒤 같은 사용자로 돈다. 서버가 실제 전화선이면 채팅 → 허락 카드 → 「걸기」 → 가짜 상대(`02-0000-0011`)와 통화 → 확정 결과 → 전화 기록을, 연습 전화면 채팅 → 허락 카드 → 승인 → 받기 → 대본 「바로 승낙」 → 결과 말풍선 → 전화 기록을 마이크 없이 지난다(연습 전화는 기억·예약 작업이 늘지 않는지도 본다). 연습 전화는 사용자당 하루 10건이라, 하루 열 번을 넘겨 돌리면 이 항목만 안 된다.

「내 PC」 항목은 mock PC 를 이 스크립트의 프로세스에서 실행해 `STAGING_URL` 에 연결한다. 채팅 → 명령 카드 → 결과, 거절, 꺼진 PC 기다림을 지나고 점검 PC 를 지운다. `.env` 의 `PC_ENABLED` 가 `0` 이 아니어야 한다.

계정 삭제 항목은 실행마다 새 계정 둘을 만들고 그중 하나만 지운다. 남는 계정이 초대 코드로 가입해 초대 링크를 내고, 지울 계정은 그 링크로 가입한다. 틀린 피클 이름 거절 → 삭제 → 세션 끊김 → worker 가 끝낼 때까지 대기(90초 한도) → 같은 이메일로 다시 가입 → 상대 계정의 연락처·용건 대화와 「탈퇴한 사용자」를 본다.

첨부 항목은 `fixtures` 의 PDF·docx 를 올려 말에 붙이고, 스텁의 답 → 보관함 → 지우기를 지난다.

진행 알림 항목은 첨부 항목의 사용자로 돈다. 가게 조사에 `[단계]` 를 붙여 알림이 `running` 다음 `done` 으로 오는지, 푸시의 `segments` 가 세 구간이고 `done` 이 늘어나는지 본다.

로그인 시작(`/auth/start`)은 IP 당 10분에 60번이다. 첫 사용자가 새 사용자면 모두 새 사용자로 보고, 초대 코드가 모자라면 더 로그인하지 않고 필요한 수를 찍고 멈춘다. 코드가 넉넉하면 초대 코드를 먼저 확인해 사용자마다 한 번만 시작한다. 전체 실행 한 번이 45번 안이고 `ADMIN_USERS` 를 넣은 서버는 26번 항목이 7번을 더 해, 10분 안에 전체를 두 번 돌리면 429 가 난다.

항목마다 됨/안 됨과 걸린 시간을 찍고, 하나라도 안 되면 0 이 아닌 값으로 끝난다. 주문은 영수증의 번호(`/__orders/<번호>`), 결제는 카드 명의자 뒤에 붙인 실행 표시(`/__paid?holder=`)로 제 것만 센다. 피클끼리 대화 항목의 사용자(`peer-a`~`peer-e`)는 한 번에 용건을 하나씩 연다 — 가입 7일 안의 계정은 하루 3개라, 첫 주에는 하루 세 번까지 돈다. 문자 인증번호(`/__code`)는 쇼핑몰에 하나뿐이라, 다른 문자 로그인과 겹치면 그 항목만 안 될 수 있다. 직접 조작은 인증번호 카드를 거절시키므로 로그인 두 항목 뒤에 돈다. 인증번호 대기 슬롯은 서버 전체에 하나라, 두 로그인의 카드가 같은 순간에 겹치면 뒤의 것이 거절된다(worker 로그 `tool_call_failed` 의 `code_slot_taken`).

## 24번(MCP 직접 추가)을 로컬에서

`.env` 를 고치므로 새 복사본에서 돌린다. `<HOST>` 는 컨테이너와 이 컴퓨터가 함께 닿는 이 컴퓨터의 주소(리눅스는 도커 기본 망의 게이트웨이), `<이름>` 은 이 확인만 쓰는 compose 프로젝트 이름이다.

1. 이미지 `pickle-local` 과 `.env`·`.env.*` 를 만든다.

```bash
PICKLE_PROJECT=<이름> ./start.sh
PICKLE_PROJECT=<이름> ./start.sh compose down -v
rm .env.stub
```

2. `.env` 에 [개발 환경](development.md) 「로그인」 표의 키를 넣는다. IdP 주소(`PICKLE_AUTH_ISSUER`·`OIDC_MAIN_ISSUER`)는 `http://<HOST>:55401`, api 주소(`PUBLIC_BASE_URL`·콜백)는 `http://127.0.0.1:55400` 으로 바꾸고 아래를 더한다.

```
API_BIND_PORT=55400
ANDROID_PACKAGE=app.pickleclone.android
OIDC_MAIN_BUTTON_GOOGLE_ENTRY=http://<HOST>:55401/login/google?next={authorize_path}
LIVE_BIND_IP=127.0.0.1
LIVE_PUBLIC_URL=http://127.0.0.1:55403
LIVE_TURN_IP=<HOST>
LIVE_TURN_URLS=turn:<HOST>:3478
```

3. 외부 로그인 대신 쓸 가짜 IdP 겹침 파일 `idp.yml` 을 둔다.

```yaml
services:
  dev-idp:
    image: ${APP_IMAGE}
    command: ["node", "/app/server/apps/api/dist/devIdpMain.js"]
    environment:
      DEV_IDP_ALLOW: "1"
      DEV_IDP_HOST: 0.0.0.0
      DEV_IDP_ISSUER: ${PICKLE_AUTH_ISSUER}
      PICKLE_AUTH_CLIENT_ID: ${PICKLE_AUTH_CLIENT_ID}
      PICKLE_AUTH_CLIENT_SECRET: ${PICKLE_AUTH_CLIENT_SECRET}
      PICKLE_AUTH_REDIRECT_URI: ${PICKLE_AUTH_REDIRECT_URI}
    ports:
      - "<HOST>:55401:8090"
```

4. 띄운다. `vault-gate`·`vault-node` 를 빼면 `/v1/vault/nodes` 가 503 이다.

```bash
dc() { docker compose -p <이름> -f docker-compose.prod.yml -f docker-compose.live.yml -f docker-compose.voice.yml -f docker-compose.staging.yml -f idp.yml --project-directory . "$@"; }
dc up -d --wait db redis minio
dc --profile setup run --rm -T vault-setup <deploy/vault-node/setup.sh
dc run --rm -T api migrate </dev/null
dc --profile prefetch pull computer-image
dc up -d --wait api worker launcher dev-idp vault-gate vault-node
```

5. 초대 코드 두 개를 만들어(`dc run --rm -T --no-deps api invite`) 24번만 돌린다. `STAGING_SHOP_URL` 은 24번이 열지 않지만 있어야 한다.

```bash
pnpm install && pnpm build
STAGING_URL=http://127.0.0.1:55400 STAGING_SHOP_URL=http://<HOST>:8091 STAGING_INVITES=<초대 코드>,<초대 코드> STAGING_ONLY=24 \
node scripts/staging/check.mjs
```

끝나면 `dc down -v`. 작업 컴퓨터가 남긴 컨테이너와 `pickle-ws-*` 볼륨은 이 확인의 것만 골라 지운다.

## 관리자 화면

`check.mjs` 의 26번이 `/admin` 을 지난다: 로그인 → 신고 확인 → 사용자 찾기·초기화·티켓·대화 열람·통화 중 정지와 풀기 → 후기·파트너 업체 승인 → 번호 차단과 풀기 → 한도 저장과 1분 안의 반영·환경값으로 되돌리기 → 로그아웃 → 예전 쿠키 거절. 스텁 로그인·모델·전화만 쓴다. 서버 전체의 동시 통화 한도를 바꾸므로 다른 항목이 끝난 뒤 혼자 돈다(한도 180초).

### 준비

`.env` 의 `ADMIN_USERS` 에 시험 계정 `<앞머리>-admin`(기본 `check-admin`)의 계정 id 를 넣고 api 를 다시 띄운다. 비어 있으면 26번은 건너뛰면서 넣을 id 를 찍는다. 계정 id 는 저장소에 적지 않는다.

### 실행

```bash
STAGING_URL=<api 주소> STAGING_SHOP_URL=http://<SHOP_HOST>:8091 STAGING_INVITES=<초대 코드>,<초대 코드> STAGING_ONLY=26 \
node scripts/staging/check.mjs
```

- 초대 코드는 처음에 2개(관리자 계정과 이번 실행의 계정), 다음부터 1개 든다.
- 실행마다 만든 시험 계정은 지우고, 바꾼 한도는 되돌린다(중간에 실패해도). 도중에 프로세스가 죽었으면 `/admin` 의 「한도」에서 「환경값 사용」으로 되돌린다.
- 가입 대기 승인은 문자 코드를 거친 신청이 있어야 해 이 항목이 지나지 않는다.
- 업체 신청(`/partners/apply`)은 IP 당 1시간에 다섯 번이다.
- 브라우저로 직접 볼 때: 관리자 쿠키는 Secure 라 `http://<STAGING_HOST>` 로는 로그인이 남지 않는다. https 주소를 두거나 `ssh -L 55400:127.0.0.1:55400 <서버>` 로 열어 `http://127.0.0.1:55400/admin` 을 쓴다. 이때 `PUBLIC_BASE_URL` 과 로그인의 redirect URI 도 같은 주소여야 외부 로그인이 돌아온다.

## 작업 엔진: 멈춘 작업 잇기 확인

```bash
pnpm build
export STAGING_URL=https://<STAGING_HOST> STAGING_INVITES=<초대 코드>,…
node scripts/staging/waits.mjs make \
  && docker compose <스테이징 compose 인자> restart worker \
  && node scripts/staging/waits.mjs answer
```

새 배포본으로 잇는 것을 볼 때는 `make` 앞에 이미지를 받아 두고 `restart worker` 자리에 `up -d worker` 를 둔다. 직접 조작 카드는 `TAKEOVER_HOLD_SECONDS`(스테이징 기본 180초) 안에 worker 가 내려가야 해서 세 줄을 한 명령으로 돌린다.

| 대기 | `answer` 가 보는 것 |
| --- | --- |
| 허락 카드 둘 | 승인한 주문의 영수증 하나, 거절한 작업은 주문 없이 완료 |
| 로그인 입력 카드 | 인증번호 카드를 거쳐 완료, api 의 답에 비밀 값 없음 |
| 내 PC 꺼짐 카드 | PC 를 켜면 명령 카드, 승인하면 완료 |
| 직접 조작 | 작업이 실패로 끝나고 넘김 카드가 「화면이 닫혔어요」(`takeover_lost`) |

- worker 를 다시 시작하지 않고 `answer` 를 돌리면 직접 조작이 아직 쥔 채라 직접 조작 항목이 떨어진다.
- `answer` 는 `make` 의 로그인을 다시 쓴다. 새 비밀 보관 키를 올리는 로그인 확인만 새로 로그인한다.
- 처음 돌릴 때 초대 코드 4개가 든다. `STAGING_USER_PREFIX`·`STAGING_DEADLINE_SECONDS`(기본 150)를 쓴다.
- `make` 가 낸 값은 `STAGING_WAITS_FILE`(기본 임시 폴더)에 적고 `answer` 가 성공하면 지운다. 로그인 토큰은 실패해도 `answer` 가 끝나면 지운다.

## 채팅 말 확인

화면 없이 말 파일의 말을 차례로 치고 답 말풍선과 걸린 초를 출력한다. 앞 답이 끝나면(뒤에 오는 찾기 결과·첫 확인 말풍선까지) 다음 줄을 보낸다. 자동 확인(`check.mjs`)에는 들지 않는다.

```bash
pnpm build
STAGING_URL=<api 주소> STAGING_INVITES=<코드,…> node scripts/staging/say.mjs <말 파일> [--model sonnet|haiku|off] [--google]
```

```text
평일마다 9시에 할 일 알려 줘
#목록
#멈추기 마지막
#새 계정
가게 메일이 오면 알려 줘
```

| 줄 | 역할 |
| --- | --- |
| `#지우기 전부` · `#지우기 마지막` · `#멈추기 마지막` | 예약·자동화를 API 로 지우거나 멈춘다 |
| `#목록` | 지금 예약·자동화 |
| `#첨부 <파일 경로>[, <파일 경로>…]` | 다음 부탁 한 줄에 파일을 올려 붙인다. 경로는 명령을 돌리는 폴더 기준. 시험용 파일은 `scripts/staging/fixtures/` |
| `#연락처 <이름> <번호>[ 휴대전화\|회사\|집]` | 번호 연락처에 직접 추가한다. 가짜 번호(`02-0000-00xx`)만 받는다 |
| `#보관함` | 지금 보관함의 아티팩트와 미디어 이름 |
| `#메일 <파일 경로>` | `--google` 계정의 가짜 Google 메일함에 새 메일을 넣는다. 파일은 `{ from, subject, body, labels? }` JSON (`scripts/staging/fixtures/mail-*.json`) |
| `#당기기 메일` | 연결 확인을 지금 하고, 먼저 온 말·카드·알림을 찍는다. 알림이 `STAGING_PROACTIVE_SECONDS`(기본 60) 안에 없으면 그때까지 온 것만 찍는다 |
| `#새 계정` | 여기부터 새로 가입한 계정(초대 코드 하나를 쓴다). 묶음은 동시에 3개까지 돈다 |
| `#바로` | 다음 말을 앞 말의 답을 기다리지 않고 1초 뒤에 보낸다. 이은 말이 모두 끝나면 말과 답을 저장된 순서로 찍는다 |
| `#언어 en\|ja\|ko` | 여기부터 새 가입과 요청을 그 언어(`Accept-Language`)로 보낸다. 첫 계정도 바뀐다 |
| `#전화 바로 승낙` | 앞에서 받은 전화 카드를 승인하고 오간 말과 결과를 찍는다. 연습 전화는 받아 대본을 고른다(실제 전화선에서는 대본 없이 가짜 상대가 받는다). 대본은 `바로 승낙` · `다른 시각 제안` · `선결제 요구` · `카드에 없는 것을 물음` · `중간에 끊음` · `가격 말해 줌`. 마이크는 필요 없고 LiveKit 에 닿아야 한다 |
| `#답 <글>` | 다음 `#전화` 의 통화 중 물음에 차례로 답한다. 카드의 단추(「그렇게 해요」)와 같은 글이면 단추로, 아니면 채팅으로 보낸다 |

- `#전화` 는 상대 말이 저장된 때부터 피클 말이 저장된 때까지의 초, 통화 초, `outcome`·`agreed` 를 찍고, 끝에 통화별 요약표를 찍는다.
- 첫 묶음은 항상 같은 계정(`say-1`)이라 초대 코드는 처음 한 번만 든다. 이름 앞은 `STAGING_USER_PREFIX` 로 바꾼다.
- 시작할 때와 끝날 때 그 계정의 예약·자동화·기억·연결을 지우고(올린 첨부와 넣은 연락처는 끝날 때 지운다), `--model` 로 켠 실제 모델은 끈다([dev-llm.md](dev-llm.md)).
- 실제 모델의 하루 부름 한도나 로그인·가입 속도 제한에 걸리면 멈춘다. 분당 채팅 한도는 다음 분에 다시 보낸다.
- 한 줄의 시간 한도는 `STAGING_LINE_SECONDS`(기본 180). `#전화` 는 통화에 연결된 때부터 결과까지를 이 한도로 세고, 그 앞의 연결 대기(앞 전화가 끝나기를 기다리는 시간 포함)는 `STAGING_CONNECT_SECONDS`(기본 900)로 센다. 실패하면 「안 됨(연결 대기)」·「안 됨(결과 대기)」로 적는다.

## 리뷰용 mock PC

앱의 PC 화면을 사람이 확인할 때 실행한다(Node 22).

```bash
pnpm install && pnpm --filter @pickle/protocol --filter @pickle/pc-protocol build
PICKLE_SERVER_URL=https://<STAGING_HOST> node server/packages/pc-protocol/dist/fakePcMain.js
```

창에 뜬 코드를 스테이징 앱의 나의 피클 > 내 PC > 「PC 추가」에 넣는다.

| 할 일 | 방법 |
| --- | --- |
| 끄기·켜기 | mock PC 창에 `끄기`·`켜기` |
| 명령 카드 | 채팅에 ``PC 에서 `echo hi` 실행해`` |
| 오래 걸리는 명령(「멈추기」) | ``PC 에서 `sleep 60` 실행해``(최대 100초) |
| 실패하는 명령 | ``PC 에서 `exit 3` 실행해`` |
| 끝내기 | 앱에서 「연결 끊기」. 창만 닫으면 앱에 꺼진 PC 로 남는다 |

## 기기 확인: 허락 알림

FCM 이 설정된 빌드를 기기에 설치하고 로그인한다.

1. 피클에게 `<SHOP_HOST>` 에서 주문해 달라고 하고 곧바로 홈 화면으로 나간다.
2. 「허락이 필요해요」 알림이 카드 제목 한 줄과 함께 뜬다. 채널 설정에 「작업 끝」「허락 요청」 둘이 있다.
3. 알림을 누르면 채팅 탭의 그 허락 카드가 보인다.
4. 버튼으로 답한 뒤 남아 있던 알림(또는 같은 카드의 알림)을 누르면 닫힌 카드가 보인다.
5. 앱을 화면에 둔 채 허락 카드가 뜨면 알림이 없다.

## 기기 확인: 작업 끝 알림 끄기

1. 나의 피클 > 알림 설정에서 「작업 끝」을 끈다.
2. 일을 맡기고 홈 화면으로 나간다. 작업이 끝나도 알림이 없다.
3. 다시 켜고 일을 맡기면 「작업 끝」 알림이 온다.
