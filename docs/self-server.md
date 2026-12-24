# 내 컴퓨터에 피클 서버 띄우기

```mermaid
flowchart LR
  phone[폰의 「피클 셀프」 앱] -- "같은 Wi-Fi · HTTPS 8443" --> proxy
  subgraph pc[내 컴퓨터의 Docker]
    proxy[TLS 프록시] --> api
    api --> db[(DB · 큐 · 파일)]
    worker --> db
  end
  worker --> model[모델: API 키 · Ollama · 연습용 · 내 구독 다리]
```

## 준비물

| 것 | 내용 |
|---|---|
| 컴퓨터 | 윈도우 10/11(macOS·Linux 도 같은 명령). [Docker Desktop](https://docs.docker.com/get-docker/) 과 [Git](https://git-scm.com/downloads) |
| 디스크 | 이미지 약 1.5GB, 여기에 빌드 중간 파일과 내 자료 |
| 메모리 | 켜 둔 서버가 약 300MB(Docker Desktop 자체와 로컬 모델은 따로) |
| 폰 | 안드로이드 8 이상 |

## 1. 받기

Docker Desktop 을 켠 뒤 터미널(윈도우는 PowerShell)에서:

```sh
git clone https://github.com/farrar142/pickle-clone.git
cd pickle-clone
```

## 2. 모델 고르기

`pickle-clone` 폴더에 이름이 `.env` 인 파일을 만들고, 아래 넷 중 **하나**를 넣는다. 윈도우는 `notepad .env` 로 만든다.

**자기 API 키** — 모든 기능. 요금은 키의 주인에게 나온다.

```
ANTHROPIC_API_KEY=sk-ant-여기에-내-키
```

**로컬 모델([Ollama](https://ollama.com/))** — 같은 컴퓨터에 Ollama 를 설치하고 `ollama pull <모델 이름>` 으로 받은 뒤, 그 이름을 적는다. 도구를 얼마나 잘 쓰는지는 모델마다 다르다.

```
LOCAL_MODEL_URL=http://ollama-host:11434
LOCAL_MODEL_MAIN=<모델 이름>
LOCAL_MODEL_LIGHT=<모델 이름>
```

**내 Claude 구독** — `claude setup-token` 의 값을 적는다. 내 구독을 나만 쓴다. [켜는 법과 쓰기 전에 볼 것](model-bridge.md).

```
COMPOSE_PROFILES=claude-bridge
CLAUDE_CODE_OAUTH_TOKEN=<값>
```

**연습용** — 키 없이 돈다. [정해 둔 말](dev-llm.md)만 알아듣는다.

```
COMPOSE_PROFILES=stub
ANTHROPIC_BASE_URL=http://dev-llm:8092/v1
ANTHROPIC_API_KEY=fake-dev-llm-key
DEV_LLM_ALLOW=1
```

`.env` 는 남에게 보내지 않는다.

## 3. 띄우기

```sh
docker compose -f compose.self.yaml up -d --build
docker compose -f compose.self.yaml logs setup
```

처음에는 몇 분 걸린다. 두 번째 명령이 두 값을 보여 준다.

```
접속 코드     XXXX-XXXX-XXXX-XXXX
인증서 지문   XXXX XXXX XXXX XXXX
```

접속 코드를 아는 사람은 이 서버의 계정에 들어올 수 있다. 화면을 공유할 때 가린다.

## 4. 폰에 앱 깔기

폰의 브라우저로 [릴리스](https://github.com/farrar142/pickle-clone/releases)를 열고, 이름이 `Android 0.1.숫자`(태그 `android-숫자`)인 것 가운데 숫자가 가장 큰 것에서 `pickle-self-….apk` 를 받아 설치한다(`PC 숫자` 릴리스는 윈도우 PC 프로그램이다). 「출처를 알 수 없는 앱」을 묻으면 그 브라우저에 허용한다.

## 5. 붙기

1. 폰과 컴퓨터를 같은 Wi-Fi 에 연결한다.
2. 컴퓨터의 주소를 확인한다. 윈도우는 `ipconfig` 의 「IPv4 주소」, macOS 는 `ipconfig getifaddr en0`, Linux 는 `hostname -I`.
3. 윈도우 방화벽이 허용 여부를 물으면 허용한다.
4. 「피클 셀프」를 열고 주소를 넣은 뒤 「연결」.
5. 앱의 지문이 `logs setup` 의 지문과 **같은지** 본다. 같으면 「같아요」. 다르면 누르지 않고 주소를 다시 확인한다.

### 서버에 닿지 않을 때

| 상황 | 방법 |
|---|---|
| 학교·회사 Wi-Fi 가 기기끼리의 접속을 막는다 | 폰 핫스팟을 켜고 컴퓨터를 거기에 연결한 뒤 주소를 다시 확인 |
| Wi-Fi 를 쓸 수 없다 | USB 로 연결하고(폰의 USB 디버깅 켜기) `adb reverse tcp:8443 tcp:8443`, 앱의 주소는 `localhost` |
| 8443 포트를 이미 쓰고 있다 | `.env` 에 `SELF_PORT=9443` 을 더하고 3번을 다시, 앱의 주소는 `주소:9443` |

집 밖에서 붙으려면 터널이나 도메인이 따로 필요하다. 접속 코드 하나로 지키는 서버라서 인터넷에 그대로 열지 않는다.

## 6. 로그인

`logs setup` 의 접속 코드를 넣고 「들어가기」. 약관, 이름과 생년월일, 피클 이름을 차례로 정하면 채팅이다.

### 이메일로 가입하기(선택)

접속 코드 대신 이메일·비밀번호로 계정을 만든다. 연습용 메일함(Mailpit)을 쓰면 가입이나 키 없이 되고, 메일은 밖으로 나가지 않는다.

1. `.env` 에 아래를 더한다. `COMPOSE_PROFILES` 는 한 줄만 읽히므로, 이미 있으면 뒤에 `,mail` 을 붙인다(예: `stub,mail`).

   ```
   LOGIN_METHODS=password,code
   COMPOSE_PROFILES=mail
   MAIL_PRESET=mailpit
   ```

2. 다시 띄우고 초대 코드를 받는다. 코드 하나로 한 사람이 가입한다.

   ```sh
   docker compose -f compose.self.yaml up -d --build
   docker compose -f compose.self.yaml run --rm api invite
   ```

3. 앱에서 초대 코드를 넣고 「이메일로 가입」. 확인 코드는 **서버 컴퓨터의** 브라우저에서 <http://localhost:8025> 를 열면 보인다.
4. 가입 끝에 나오는 복구 코드를 저장한다. 메일을 못 받을 때 쓴다.

실제 메일로 보내려면 `MAIL_PRESET` 을 `gmail`·`naver` 등으로 바꾸고 `MAIL_USER`·`MAIL_PASSWORD` 를 넣는다([값](spec/09-login.md#7-메일)). `docker compose -f compose.self.yaml run --rm api mail-test <받을 주소>` 로 어디서 막히는지 볼 수 있다. `PUBLIC_BASE_URL` 을 둔 서버는 연습용 메일함으로는 시작하지 않는다.

계정 명령: `docker compose -f compose.self.yaml run --rm api account list`(그 밖에 `recover <이메일>`, `logout <id>`).

## 쓰면서

- Firebase 를 넣지 않아도, 앱이 켜져 있으면(뒤에 있어도) 작업 끝·허락 요청 알림이 온다. 그동안 「알림을 기다리는 중」 알림이 떠 있다. 최근 앱 목록에서 지우거나 휴대폰이 앱을 끄면 오지 않고, 놓친 알림은 다시 오지 않는다(카드와 결과는 앱을 열면 보인다).
- 통화와 화면 넘겨받기는 「피클 셀프」에 없다.
- 설정(`.env`)을 바꾸면 `docker compose -f compose.self.yaml up -d` 를 다시 한다.
- 새 판: `git pull` 뒤 3번의 첫 명령.

### 작업 컴퓨터(선택)

피클이 서버 안의 격리된 브라우저를 쓰는 기능이다. `.env` 에 아래를 더한다(연습용을 함께 쓰면 `COMPOSE_PROFILES=stub,computer`). 켜는 컨테이너가 Docker 를 조종할 수 있게 되므로 필요할 때만 켠다. 이 구성에서는 아직 확인하지 않은 기능이다.

```
COMPOSE_PROFILES=computer
LAUNCHER_URL=http://launcher:8090
```

컴퓨터 이미지(약 4GB)는 일을 시작할 때 받지 않으므로 먼저 받아 둔 뒤 3번의 첫 명령을 다시 한다.

```sh
docker pull ghcr.io/farrar142/pickle-clone@sha256:10e86f7bf2dae0334b93545d3fd8c958c0b9c2d00d92a2959b8994558058d036
```

연습용 모델로는 문서를 만드는 데까지 가지 못한다. API 키나 로컬 모델을 쓴다.

## 끄기와 지우기

```sh
docker compose -f compose.self.yaml --profile "*" down      # 끄기. 자료는 남는다
docker compose -f compose.self.yaml --profile "*" down -v   # 자료·접속 코드·인증서까지 지우기
```

지운 뒤 다시 띄우면 코드와 지문이 새로 생긴다. 앱에서 로그아웃하고 「서버 바꾸기」로 다시 붙인다.

## 내 PC 잇기

[내 PC 에서 일 시키기](pc-install.md)
