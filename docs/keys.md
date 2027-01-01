# 키와 계정 만들기

값은 `pickle-clone` 폴더의 `.env` 에 넣는다([셀프호스팅](../README.md#셀프호스팅)).

넣은 모델 값이 맞는지는 서버를 실행한 뒤 확인한다. 값은 출력하지 않는다.

```sh
./start.sh compose run --rm worker keys-check
```

```
됨       Anthropic API 키
안 넣음  내 Claude 구독(모델 다리)
안 넣음  로컬 모델(Ollama)
안 넣음  Gemini API 키
```

## 유출 방지

- `.env`, 서비스 계정 키 파일, `google-services.json` 은 커밋하지 않는다(`.gitignore` 에 있다). 저장소 폴더 밖에 두는 것이 가장 안전하다.
- 키를 커밋·채팅·화면 공유로 노출했으면 **지우는 것으로 끝내지 말고 바로 발급한 곳에서 폐기하고 새로 만든다.** Git 기록과 다른 사람이 받아 간 사본에는 남는다.
- 이 문서의 `…-fake-…`, `<…>` 는 자리만 채운 예시 값이다.

## 모델

아래 가운데 하나면 실제 모델이 답하고, 하나도 없으면 [스텁 모델](../README.md#스텁stub-모델)이다. `ANTHROPIC_API_KEY` 없이 로컬 모델이나 Gemini 만 넣으면 모든 계정이 그 모델을 쓴다.

### Anthropic API 키

1. [Claude Console](https://console.anthropic.com/) 에 가입하고 결제 수단(크레딧)을 등록한다. 유료다([요금](https://www.anthropic.com/pricing#api)).
2. 「API Keys」에서 「Create Key」. 값은 한 번만 보인다.
3. `.env`:

```
ANTHROPIC_API_KEY=sk-ant-fake-0000
```

`ANTHROPIC_BASE_URL` 은 같은 형식의 다른 주소(프록시)를 쓸 때만 넣는다. 조직의 워크로드 신원 연동(`AI_IDENTITY_*`, `AI_FEDERATION_RULE_ID` 등)은 넣지 않아도 된다.

### 내 Claude 구독

API 키 없이 공식 `claude -p` 로 답하게 한다. `server/apps/claude-bridge` 가 `claude -p` 를 **Anthropic Messages API 형식**의 엔드포인트(`POST /v1/messages`)로 감싼다. OpenAI 호환 주소는 아니다.

1. [Claude Code](https://code.claude.com/docs/en/setup) 를 설치하고 `claude setup-token` 으로 자기 계정에 로그인한다.
2. `.env.claude-bridge` 에 `CLAUDE_CODE_OAUTH_TOKEN=<값>` 을 넣고 `./start.sh` 를 실행한다([모델 브리지](model-bridge.md), [쓰기 전에](model-bridge.md#쓰기-전에)).

내 구독을 나만 쓰는 용도다. 여럿이 나눠 쓰는 서버에 쓰지 않는다. 약관이 이 쓰임을 허용하는지는 확인하지 못했다([Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)).

### 로컬 모델(Ollama)

키가 없다. [Ollama](https://ollama.com/download) 를 설치하고 `ollama pull <모델 이름>` 뒤 적는다. 주소는 서버의 컨테이너에서 닿는 것이어야 한다(`localhost` 는 컨테이너 자신이다).

| Ollama 가 있는 곳 | `LOCAL_MODEL_URL` |
|---|---|
| mac(Docker Desktop 과 같은 컴퓨터) | `http://host.docker.internal:11434` |
| Windows(Docker Desktop 과 같은 컴퓨터) | `http://host.docker.internal:11434` |
| Linux(서버와 같은 컴퓨터) | `http://<도커 기본 망 주소>:11434`. 주소는 `docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}'` 로 본다. Ollama 를 `OLLAMA_HOST=0.0.0.0` 으로 띄우고 11434 는 밖에 열지 않는다 |
| 다른 컴퓨터 | `http://<그 컴퓨터의 주소>:11434` |

```
LOCAL_MODEL_URL=<위의 주소>
LOCAL_MODEL_MAIN=<모델 이름>
LOCAL_MODEL_LIGHT=<모델 이름>
```

### Gemini API 키

1. [Google AI Studio](https://aistudio.google.com/apikey) 에서 키를 만든다. 무료 한도와 데이터 사용 조건은 [요금표](https://ai.google.dev/gemini-api/docs/pricing)에서 확인한다.
2. `.env`:

```
GEMINI_API_KEY=AIza-fake-0000
```

### 여럿을 넣었을 때

서버의 모든 계정이 모델 브리지, Gemini, Anthropic API, 로컬 모델, 스텁 순으로 하나를 쓴다. Gemini 의 하루 한도를 넘으면 로컬 모델로 넘어간다. 모델 브리지가 실패하면 다른 모델로 넘어가지 않는다.

## 외부 계정

값이 없으면 `start.sh` 는 Google·네이버를 가짜 서비스로 채운다(`PICKLE_STUB=auto`).

- 가짜 Google 의 동의 화면은 서버 컴퓨터의 `127.0.0.1:18494`(`STUB_GOOGLE_PORT`)에만 열린다. 에뮬레이터·USB 폰에서는 [`./scripts/adb-reverse.sh`](../README.md#도메인-없이-이-컴퓨터에서) 로 잇는다.
- 가짜 네이버 메일은 `pickle.dev@naver.com`, 애플리케이션 비밀번호 `devimappassword` 로 연결한다(공개된 시험값).

메뉴 이름은 2026-12-24 에 본 것이고, 이 절의 절차는 **처음부터 끝까지 직접 해 보지 못했다.**

### Google Cloud(구글 메일·일정 연결)

비밀번호 보관소도 함께 필요하다. Gmail·Calendar API 의 [기본 한도](https://developers.google.com/workspace/gmail/api/reference/quota)는 무료다.

1. [Google Cloud 콘솔](https://console.cloud.google.com/)에서 프로젝트를 만든다. API 를 켤 때 결제를 물으면 결제 계정이 필요하다(필요 여부는 확인하지 못했다).
2. [API 라이브러리](https://console.cloud.google.com/apis/library)에서 「Gmail API」와 「Google Calendar API」를 각각 「Enable」.
3. 「Google Auth Platform」 → 「Branding」에서 앱 이름과 연락 메일을 적는다(「Get started」).
4. 「Audience」: 「External」. 게시 상태가 「Testing」이면 「Test users」에 적은 계정만 연결되고, **연결이 7일 뒤 끊긴다**([문서](https://support.google.com/cloud/answer/15549945)). 게시(In production)하고 검증을 받지 않으면 경고 화면이 뜨고 새 사용자 수가 100명까지다.
5. 「Data Access」에서 범위를 더한다: `openid`, `email`, `https://www.googleapis.com/auth/gmail.readonly`, `https://www.googleapis.com/auth/calendar.events.owned`. 메일 읽기 범위를 여럿에게 열려면 구글의 검증이 필요하다.
    - 드라이브 연결을 켜려면(`.env` 의 `GOOGLE_DRIVE_ENABLED=1`) Google Drive API 를 켜고 `https://www.googleapis.com/auth/drive` 범위를 더한다. 여럿에게 열려면 이 범위도 구글의 검증이 필요하다.
6. 「Clients」 → 「Create client」 → 「Web application」. 「Authorized redirect URIs」에 `<서버의 https 주소>/connect/google/callback` 을 넣는다. `http` 와 숫자 IP 주소는 `localhost` 만 된다([문서](https://support.google.com/cloud/answer/15549257)).
7. 「Client secret」은 만들 때 한 번만 전부 보인다. `.env` 의 `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` 에 넣는다.

### Microsoft Entra(Outlook 메일·캘린더 연결)

비밀번호 보관소와 `CONNECTIONS_ENABLED=1` 이 함께 필요하다.

1. [Microsoft Entra 관리 센터](https://entra.microsoft.com/) → 「App registrations」 → 「New registration」.
2. 「Supported account types」: 개인 Microsoft 계정까지 받으려면 「Accounts in any organizational directory and personal Microsoft accounts」.
3. 「Redirect URI」: 플랫폼 「Web」, 값 `<서버의 https 주소>/connect/microsoft/callback`.
4. 「API permissions」 → 「Add a permission」 → 「Microsoft Graph」 → 「Delegated permissions」: `openid`, `email`, `profile`, `offline_access`, `Mail.ReadWrite`, `Mail.Send`, `Calendars.ReadWrite`, `MailboxSettings.ReadWrite`. 조직 계정은 관리자의 동의가 필요할 수 있다.
5. 「Certificates & secrets」 → 「New client secret」. 값은 만들 때 한 번만 보이고 기한이 있다.
6. `.env` 에 `MICROSOFT_CLIENT_ID`(Overview 의 「Application (client) ID」), `MICROSOFT_CLIENT_SECRET` 을 넣는다. `MICROSOFT_AUTH_URL`·`MICROSOFT_TOKEN_URL`·`GRAPH_API_URL` 은 비우면 Microsoft 의 주소다.

### Firebase(푸시 알림)

FCM 은 무료(Spark) 요금제에서 결제 수단 없이 된다([요금](https://firebase.google.com/pricing)).

1. [Firebase 콘솔](https://console.firebase.google.com/)에서 프로젝트를 만든다.
2. 「Add app」 → Android. 패키지 이름을 넣고 「Register app」(나중에 바꿀 수 없다). `google-services.json` 을 받는다([문서](https://firebase.google.com/docs/android/setup)).
3. 「Project settings」 → 「Service accounts」 → 「Generate new private key」([문서](https://firebase.google.com/docs/admin/setup)). 이 JSON 파일은 **비밀**이다. 서버는 그 내용을 `FCM_SERVICE_ACCOUNT_JSON` 으로 받는다.
4. 앱 쪽 값(`google-services.json`)의 API 키는 [공개해도 되는 식별자](https://firebase.google.com/docs/projects/api-keys)다. 지금 앱은 이 파일을 빌드에 넣기 때문에 자기 Firebase 를 쓰려면 앱을 직접 빌드해야 한다.

### 앱 안 결제(티켓)

일회성 상품 두 개(한 장, 절반)만 판다. 구독은 없다. 상품 가격은 `TICKET_PRICE_FULL`·`TICKET_PRICE_HALF` 와 맞춘다.

- Google Play: 콘솔에서 일회성 상품을 만들고, Android Publisher API 권한(주문 조회)이 있는 서비스 계정의 JSON 을 `PLAY_BILLING_SERVICE_ACCOUNT_JSON`, 패키지 이름을 `PLAY_BILLING_PACKAGE` 에 넣는다. 실시간 개발자 알림의 push 주소는 `<서버의 https 주소>/v1/usage/purchases/notify`.
- 스토어 키 없이 구매 흐름을 보려면 `TICKET_STORE_PROVIDER=stub` 과 `STUB_ALLOW=1` 을 둔다(결제 없이 티켓을 준다. `start.sh` 가 빈 설정에 채운다). 운영에는 켜지 않는다.
- 사람을 받는 서버에서는 `.env` 에 `TICKET_STORE_PROVIDER=off` 와 `WALLET_PROVIDER=off` 를 적고 `start.sh` 를 다시 실행해 티켓·간편결제 스텁을 끈다. 스텁은 결제 없이 되고, 실제 스토어 키를 넣어도 키가 없는 플랫폼의 구매는 스텁이 받는다.
- App Store: 소모성 상품을 만들고, App Store Server API 키를 `APPSTORE_KEY_ID`·`APPSTORE_ISSUER_ID`·`APPSTORE_PRIVATE_KEY`, 번들 id 를 `APPSTORE_BUNDLE_ID` 에 넣는다. Server Notifications(V2) 주소는 위와 같다.
- 상품 id 는 `ticket_full`·`ticket_half` 다. 다르게 만들었으면 `PLAY_BILLING_PRODUCT_FULL`·`_HALF`, `APPSTORE_PRODUCT_FULL`·`_HALF` 에 적는다. App Store 의 시험 계정 결제를 확인할 때만 `APPSTORE_SANDBOX=1`.

### 네이버 메일(애플리케이션 비밀번호)

서버에는 `NAVER_IMAP_HOST=imap.naver.com` 만 넣는다(`PICKLE_STUB=off` 인 서버는 넣지 않아도 실제다). 사용자가 앱의 연결 화면에서 메일 주소와 애플리케이션 비밀번호를 넣는다(비밀번호 보관소 필요).

1. [2단계 인증](https://help.naver.com/service/5640/contents/19238)을 켠다.
2. 애플리케이션 비밀번호를 만든다.
3. 네이버 메일 설정에서 IMAP 사용을 켠다.

### 메일 보내기(SMTP)

이메일 가입·로그인(`LOGIN_METHODS` 의 `password`)은 확인 코드를 메일로 보낸다. 메일 서비스에서 SMTP 자격을 받아 `.env` 에 적는다.

1. 메일 서비스에 가입하고 보내는 도메인을 등록한다.
2. 서비스가 안내하는 SPF·DKIM 레코드를 도메인의 DNS 에 더하고 확인을 받는다. 없으면 코드 메일이 스팸함에 가거나 거절된다.
3. `MAIL_PRESET`(`resend`·`sendgrid`·`ses`·`gmail`·`naver`·`custom`), 비밀번호·API 키(`MAIL_PASSWORD`), 보내는 주소(`MAIL_FROM`)를 적는다. `gmail`·`naver`·`ses` 는 `MAIL_USER` 도, `ses` 는 `MAIL_REGION` 도 적는다.

발송되는지는 `./start.sh compose run --rm api mail-test <받는 주소>` 로 본다. `MAIL_PRESET` 마다 필요한 값은 [`.env.example`](../.env.example) 에도 있다.

메일 값이 하나도 없으면 `start.sh` 가 시험용 메일함을 띄운다(`PICKLE_STUB=auto`). 메일은 외부로 발송되지 않고 `http://127.0.0.1:8025` 에서 본다. 이 화면은 인터넷에 열지 않는다. `PICKLE_STUB=off` 인 서버는 `mailpit` 을 받지 않는다.

### 외부 로그인(OIDC)

OIDC 공급자(issuer) 콘솔에서 client 를 만들고 리디렉션 URI(`<PUBLIC_BASE_URL>/auth/callback/<이름>`)를 등록한 뒤 `.env` 에 적는다. 이름은 아래 `main` 처럼 정한다. 설정 키의 전체 목록은 [명세 09 §4](spec/09-login.md).

```
OIDC_PROVIDERS=main
OIDC_MAIN_ISSUER=<issuer 주소. discovery 의 issuer 와 글자 그대로>
OIDC_MAIN_CLIENT_ID=<콘솔에서 받은 값>
OIDC_MAIN_CLIENT_SECRET=<콘솔에서 받은 값>
OIDC_MAIN_BUTTONS=main:계속하기
```

`bash deploy/check-login.sh <.env 경로>` 로 올리기 전에 확인한다. 공급자의 discovery·jwks·token·authorization·버튼 주소까지 요청해 본다. 주소나 비밀값이 틀려도 api 는 시작하고 로그인만 실패하므로 통과하지 않으면 올리지 않는다.

### 아이폰 앱

아이폰 앱을 쓸 때만 적는다. 안드로이드만 쓰는 서버는 모두 비운다.

| 키 | 값 |
|---|---|
| `IOS_TEAM_ID` · `IOS_BUNDLE_ID` | Apple Developer 의 팀 ID 와 앱의 번들 ID. 둘 다 적으면 `<PUBLIC_BASE_URL>/.well-known/apple-app-site-association` 이 나온다(Universal Links, 유료 계정) |
| `IOS_DEV_APP_SCHEME` | 개발용 앱 스킴(`-dev` 로 끝나는 이름). 유료 계정 없이 외부 OIDC 로그인·연결을 쓸 때만 적고 앱 빌드에 같은 값을 넣는다. 시험 계정만 쓰는 서버에서 켠다 |

### 통화의 LiveKit·TURN·내부 토큰

외부에서 발급받는 것이 아니다. 임의 값을 직접 정한다([직접 조작](operations.md#직접-조작), [통화](operations.md#통화)). 보관소 키는 `start.sh` 가 만든다.
