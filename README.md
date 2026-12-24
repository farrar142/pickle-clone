# pickle-clone

폰에서 말로 부탁하면 AI 비서 「피클」이 대신 일하는 서비스를 따라 만든 학습용 프로젝트다. 안드로이드 앱(Kotlin), 서버(TypeScript), 윈도우 PC 프로그램과 크롬 확장이 한 저장소에 있고, 내 컴퓨터에 서버를 띄워 내 폰으로 써 볼 수 있다.

<p>
  <img src="docs/design/screenshots/app-chat.png" width="240" alt="부탁한 일이 작업 카드로 진행되는 채팅 화면">
  <img src="docs/design/screenshots/app-permission.png" width="240" alt="주문 전에 뜨는 허락 카드">
  <img src="docs/design/screenshots/app-autonomy.png" width="240" alt="어디까지 알아서 할지 고르는 권한 설정 화면">
</p>

화면의 이름·가게·금액은 지어낸 것이다.

- [내 서비스로 만들기](#내-서비스로-만들기)
- [할 수 있는 일](#할-수-있는-일)
- [아키텍처](#아키텍처)
- [설치](#설치)
- [사용 방법](#사용-방법)
- [주의](#주의)
- [코드 읽는 순서](#코드-읽는-순서)

## 내 서비스로 만들기

| 순서 | 할 일 |
|---|---|
| 1. 포크 | GitHub 에서 「Fork」한 뒤 내 저장소를 `git clone` 한다 |
| 2. 내 컴퓨터에 띄우기 | [설치](#설치) |
| 3. 고치기 | [코드 읽는 순서](#코드-읽는-순서)대로 읽고, 고친 뒤 `docker compose -f compose.self.yaml up -d --build` |
| 4. 배포하기 | [내 서버로 운영하기](docs/full-server.md): 내 도메인, `main` 에 합치면 자동 배포. 앱의 메일 가입이 아직 없어 도메인 구성에는 로그인할 수 없다 |
| 5. 내 앱 | 포크의 Actions 를 켜면 앱을 바꾼 `main` 마다 「Releases」에 APK 가 올라온다(고정 debug 키 서명, 포크에서는 확인하지 않았다) |
| 6. 포트폴리오로 내기 | 아래 |

내기 전에:

- 원본 저장소 링크와 [LICENSE](LICENSE)(MIT)의 저작권 표시를 남긴다.
- 내가 바꾼 것을 따로 적는다. 커밋 비교 주소(`https://github.com/farrar142/pickle-clone/compare/main...<내 계정>:main`)를 함께 적으면 원본과 갈린다.
- 비밀값이 커밋에 없는지 본다: `bash scripts/ci/check_public.sh`. 한 번 올라간 값은 지우지 말고 발급한 곳에서 폐기한다.
- 남이 쓰게 열기 전에 모델 요금의 상한을 모델 제공자 콘솔에 건다.

## 할 수 있는 일

「셀프 서버」는 아래 [설치](#설치)대로 내 컴퓨터에 띄운 가벼운 서버다. 코드를 고쳐 다시 띄우거나 도메인으로 여는 법은 [내 서버로 운영하기](docs/full-server.md).

| 일 | 셀프 서버에서 | 비고 |
|---|---|---|
| 대화하기 | 됨 | 연습용 모델은 정해 둔 말만 알아듣는다 |
| 내 Claude 구독으로 답하기 | 됨 | API 키 없이 공식 `claude` 를 거친다([모델 다리](docs/model-bridge.md)) |
| 어디까지 알아서 할지 정하기 | 됨 | 말로도, 「권한 설정」 화면에서도 |
| 내 윈도우 PC 에서 일 시키기(명령·파일·크롬) | PC 프로그램을 깔면 됨 | [내 PC](docs/pc-install.md) |
| 격리된 브라우저로 웹 일하기, 결과 문서를 「보관함」에 남기기 | 됨 | [작업 컴퓨터](docs/self-server.md#작업-컴퓨터)(AI 가 브라우저를 여는 격리된 컨테이너). 리눅스에서 확인했고 Docker Desktop 에서는 아직 확인하지 않았다 |
| 비밀번호 보관함(로그인·카드·비밀 정보) | 됨 | [비밀번호 보관](docs/self-server.md#비밀번호-보관). 지어낸 값으로 시험한다 |
| 캡차 같은 단계를 직접 하기 | 안 됨 | |
| 예약한 작업, 아침 브리핑, 둘러보기 | 됨 | 연습용 모델은 [정해 둔 말](docs/self-server.md#예약브리핑둘러보기)만 알아듣는다 |
| 구글·네이버 메일과 일정 연결 | 됨 | [연결](docs/self-server.md#구글네이버-메일과-일정). 가짜 Google 로 확인했고 실제 계정으로는 확인하지 않았다. 읽기와 일정 추가까지이고 메일 보내기는 없다 |
| 피클끼리 부탁 주고받기 | 안 됨 | 셀프 서버는 계정이 하나라 상대가 없다 |
| 피클과 통화, 전화 대행 | 안 됨 | 코드에도 전화 대행은 **연습 전화**뿐이고 진짜 전화 회선은 없다 |
| 푸시 알림 | 안 됨 | 카드와 결과는 앱을 열면 보인다 |

아직 없는 것: 아이폰 앱, 진짜 전화 걸기, 앱의 「나의 피클」에 「준비 중」으로 적힌 것(사용량 한도, 화면 및 디자인, 홈 화면 위젯, 언어 등).

개발·시험 환경에는 실제 사이트 대신 쓰는 **가짜 가게**와 가짜 로그인·가짜 모델이 있다. 결제도 바깥 요청도 일어나지 않는다([개발 문서](docs/development.md)).

## 아키텍처

```mermaid
flowchart LR
  app["안드로이드 앱"] <-->|"HTTPS · WebSocket"| api["API 서버"]
  api <--> redis[("Redis<br>작업 큐 · 알림")]
  redis <--> worker["작업자<br>에이전트 루프"]
  api --> db[("PostgreSQL")]
  worker --> db
  worker --> minio[("MinIO<br>결과 파일")]
  worker <--> model["언어 모델"]
  worker <--> bridge["모델 다리<br>claude -p"]
  bridge <--> model
  worker -->|"만들기 · 지우기"| launcher["실행기"]
  launcher --> box["작업 컴퓨터<br>일마다 새 컨테이너"]
  worker -->|"브라우저 조작"| box
  worker -->|"채우기 요청"| vault["비밀번호 보관소"]
  api <-->|"WebSocket"| pc["내 PC 프로그램 · 크롬 확장"]
```

### 부탁 하나가 처리되는 순서

```mermaid
sequenceDiagram
  participant U as 앱
  participant A as API 서버
  participant W as 작업자
  participant M as 모델
  participant C as 작업 컴퓨터

  U->>A: 「차 1개 주문해 줘」
  A->>A: 저장하고 대화 큐에 넣기
  A->>W: 큐에서 꺼내기
  W->>M: 최근 대화 + 쓸 수 있는 도구
  alt 도구 없이 답할 수 있음
    W-->>U: 피클의 말풍선
  else 컴퓨터를 써야 함
    W-->>U: 작업 카드
    W->>C: 새 컨테이너에서 브라우저 열기
    loop 일이 끝날 때까지
      W->>M: 지금 화면
      M-->>W: 다음 동작
      W->>C: 누르기 · 입력
      W-->>U: 진행 상황
    end
    W-->>U: 허락 카드 (주문하기 전에)
    U->>A: 「주문해 주세요」
    A->>W: 하던 일 이어 가기
    W->>C: 주문
    W-->>U: 결과
  end
```

작업자와 앱 사이의 소식은 DB 에 기록한 뒤 Redis 를 거쳐 API 서버가 WebSocket 으로 보낸다. 더 자세한 그림(전체 구성, 허락, 비밀번호 넣기)은 [docs/diagrams](docs/diagrams/README.md)에 있다.

### 구성 요소

| 폴더 | 하는 일 | 쓴 기술 |
|---|---|---|
| `android/` | 앱. 서버가 내려 주는 카드를 해석해 그린다 | Kotlin, Jetpack Compose |
| `server/apps/api` | 로그인, 메시지 받기, 실시간 전송 | TypeScript, Fastify, WebSocket |
| `server/apps/worker` | 대화와 작업 처리, 모델 호출 | BullMQ, Vercel AI SDK |
| `server/apps/launcher` | 작업 컴퓨터 컨테이너 만들기·지우기 | Docker API |
| `server/apps/live` | 작업 컴퓨터 화면을 폰으로 보내기 | neko, WebRTC |
| `server/apps/vault-gate` | 비밀번호 보관소 앞의 문지기 | TypeScript |
| `server/apps/claude-bridge` | 공식 `claude -p` 를 Anthropic Messages API 꼴의 주소로 감싼다(OpenAI 호환 아님) | TypeScript, Claude Code |
| `server/packages/` | 서버가 함께 쓰는 코드(DB, 에이전트, 브라우저 조작, 규약 등) | Drizzle, Playwright |
| `computer-image/` | 작업 컴퓨터 이미지 | Chromium |
| `pc/agent`, `pc/extension` | 내 PC 프로그램과 크롬 확장 | TypeScript, Chrome 확장 |
| `voice-gateway/` | 음성 인식과 합성(Apple silicon) | Python, Whisper, Qwen3-TTS |
| `schema/` | 서버와 앱이 함께 지키는 카드·이벤트 형식 | JSON Schema |
| `deploy/`, `compose*.yaml`, `docker-compose*.yml` | 띄우고 배포하기 | Docker Compose |

### 왜 이렇게 했나

| 설계 | 까닭 | 명세 |
|---|---|---|
| 격리된 컴퓨터 | AI 가 여는 웹 페이지는 믿을 수 없다. 일마다 새 컨테이너를 만들고, Docker 를 다루는 권한은 실행기에만 둔다 | [01](docs/spec/01-first-slice.md) |
| 허락 | 주문·전송처럼 되돌리기 힘든 일은 사람이 마지막에 정한다. 기다리는 동안 일은 멈춰 있고 나중에 눌러도 이어 간다 | [02](docs/spec/02-autonomy.md) |
| 비밀번호 보관함 | 비밀번호는 모델에게 보여 주지 않는다. 폰에서 암호화하고, 쓸 때 브라우저의 입력칸에만 채운다 | [03](docs/spec/03-vault.md) |
| 갈아 끼우는 어댑터 | 모델·보관소·메일·음성 같은 바깥 것을 인터페이스 뒤에 두어, 시험에서는 가짜를 끼우고 나중에 다른 것으로 바꾼다 | [03 §13](docs/spec/03-vault.md#13-어댑터), [06 §12](docs/spec/06-proactive.md#12-어댑터), [07 §14](docs/spec/07-calls.md#14-어댑터) |
| 내 PC | 서버의 빈 컴퓨터에는 내 파일도 로그인도 없다. 판단은 서버가 하고, 실행과 「허락이 필요한가」 판정은 PC 가 한다 | [08](docs/spec/08-my-pc.md) |

## 설치

### 준비물

| 것 | 내용 |
|---|---|
| 컴퓨터 | 윈도우 10/11 또는 macOS. [Docker Desktop](https://docs.docker.com/get-docker/), [Git](https://git-scm.com/downloads) |
| 메모리 | 서버 컨테이너가 약 400MB. Docker Desktop, 로컬 모델, 작업 컴퓨터(일 하나에 최대 1.5GB)는 따로. 모자라면 [끈다](docs/self-server.md#작업-컴퓨터) |
| 디스크 | 서버 이미지 약 1.5GB와 빌드 중간 파일. 작업 컴퓨터 이미지 약 4GB |
| 폰 | 안드로이드 8 이상 폰이나 에뮬레이터 |
| 모델 | 아래 넷 중 하나 |

### 준비할 키와 계정

셀프 서버는 **키 없이** 연습용 모델이나 로컬 모델로 된다. 발급 순서는 [키와 계정 만들기](docs/keys.md).

| 이름 | 무엇에 | 비용 | 쓰는 구성 |
|---|---|---|---|
| [Anthropic API 키](docs/keys.md#anthropic-api-키) | 모델 | 유료 | 둘 다 |
| [로컬 모델(Ollama)](docs/keys.md#로컬-모델ollama) | 모델 | 무료 | 둘 다 |
| [내 Claude 구독](docs/keys.md#내-claude-구독) | 모델(`claude -p` 를 Anthropic Messages API 꼴로 감싼 다리) | 구독료 | 둘 다 |
| [Gemini API 키](docs/keys.md#gemini-api-키) | 모델 | 무료 한도 있음 | 운영과 같은 구성 |
| [Google Cloud OAuth](docs/keys.md#google-cloud구글-메일일정-연결) | 구글 메일·일정 | API 기본 한도 무료 | 둘 다 |
| [Firebase](docs/keys.md#firebase푸시-알림) | 푸시 알림 | 무료 | 운영과 같은 구성 |
| [네이버 애플리케이션 비밀번호](docs/keys.md#네이버-메일애플리케이션-비밀번호) | 네이버 메일 | 무료 | 둘 다 |

### 1. 받기

Docker Desktop 을 켠 뒤 터미널(윈도우는 PowerShell)에서:

```sh
git clone https://github.com/farrar142/pickle-clone.git
cd pickle-clone
```

### 2. 모델 고르기

`pickle-clone` 폴더에 `.env` 파일을 만든다(윈도우 `notepad .env`, macOS `nano .env` 로 열고 `Ctrl+O`, Enter, `Ctrl+X` 로 저장하고 나온다). 처음에는 **연습용**으로 끝까지 해 보고 바꾸는 것이 쉽다.

**연습용**(무료, 키 없음). [정해 둔 말](docs/dev-llm.md)만 알아듣는다.

```
COMPOSE_PROFILES=stub
ANTHROPIC_BASE_URL=http://dev-llm:8092/v1
ANTHROPIC_API_KEY=fake-dev-llm-key
DEV_LLM_ALLOW=1
```

**로컬 모델**(무료, [Ollama](https://ollama.com/)). Ollama 를 깔고 `ollama pull <모델 이름>` 으로 받은 뒤 적는다. `ollama-host` 는 컨테이너에서 내 컴퓨터를 가리키는 이름이라 그대로 둔다. `MAIN` 과 `LIGHT` 에 같은 모델을 적어도 된다. 얼마나 잘하는지는 모델과 컴퓨터에 달렸다.

```
LOCAL_MODEL_URL=http://ollama-host:11434
LOCAL_MODEL_MAIN=<모델 이름>
LOCAL_MODEL_LIGHT=<모델 이름>
```

**Anthropic API 키**(유료). 요금은 키의 주인에게 나온다.

```
ANTHROPIC_API_KEY=<내 키>
```

**내 Claude 구독으로**(Pro·Max 등 구독 필요). [Claude Code](https://code.claude.com/docs/en/setup) 의 `claude setup-token` 으로 자기 계정에 로그인해 만든 값을 적는다. 사용량은 내 구독 한도에서 나간다.

```
COMPOSE_PROFILES=claude-bridge
CLAUDE_CODE_OAUTH_TOKEN=<setup-token 이 보여 준 값>
```

내 구독을 나만 쓰는 용도다. 여럿이 나눠 쓰거나 남에게 여는 데 쓰지 않는다. 약관이 이 쓰임을 허용하는지는 확인하지 못했으니 [쓰기 전에](docs/model-bridge.md#쓰기-전에)를 먼저 읽는다.

모델을 바꿀 때는 `.env` 의 앞 줄들을 지우고 새 줄만 적은 뒤 3번의 첫 명령을 다시 실행한다. `.env` 는 남에게 보내지 않는다.

### 3. 서버 띄우기

```sh
docker compose -f compose.self.yaml up -d --build
docker compose -f compose.self.yaml logs setup
```

처음에는 몇 분 걸린다. 두 번째 명령이 **접속 코드**와 **인증서 지문**(폰이 내 서버가 맞는지 대조하는 문자열)을 보여 준다. 아직 안 보이면 잠시 뒤 다시 실행한다. 접속 코드를 아는 사람은 내 계정에 들어올 수 있으니 화면을 공유할 때 가린다.

### 4. 앱 깔기

[릴리스](https://github.com/farrar142/pickle-clone/releases)에서 이름이 `Android 0.1.숫자` 인 것(태그 `android-숫자`) 가운데 숫자가 가장 큰 것을 고르고, `pickle-self-….apk` 를 받는다. `PC 숫자` 릴리스는 윈도우 PC 프로그램이다.

- **폰**: 폰의 브라우저로 받아 설치한다. 「출처를 알 수 없는 앱」을 물으면 그 브라우저에 허용한다.
- **에뮬레이터**: [Android Studio](https://developer.android.com/studio) 의 Device Manager 에서 만들어 켠다. 컴퓨터로 받은 APK 파일을 에뮬레이터 화면에 끌어다 놓는다.

### 5. 연결하기

**폰**

1. 폰과 컴퓨터를 같은 Wi-Fi 에 연결한다.
2. 컴퓨터의 주소를 확인한다. 윈도우는 `ipconfig` 의 「IPv4 주소」, macOS 는 `ipconfig getifaddr en0`.
3. 윈도우 방화벽 창이 뜨면 허용한다(서버는 8443 포트를 쓴다). 앱에는 2번에서 확인한 숫자 주소만 넣는다.

**에뮬레이터, 또는 USB 로 연결한 폰**(폰은 USB 디버깅을 켠다): `adb reverse tcp:8443 tcp:8443` 을 실행하고, 주소는 `localhost` 를 쓴다. [`adb`](https://developer.android.com/tools/adb)(컴퓨터에서 안드로이드 기기를 다루는 명령)는 Android Studio 와 함께 깔린 `platform-tools` 폴더에 있다(윈도우 `%LOCALAPPDATA%\Android\Sdk\platform-tools`, macOS `~/Library/Android/sdk/platform-tools`).

그다음 「피클 셀프」를 열어 주소를 넣고 「연결」. 앱에 뜬 지문이 `logs setup` 의 지문과 **같을 때만** 「같아요」를 누른다.

### 6. 로그인

`logs setup` 의 접속 코드를 넣고 「들어가기」. 약관, 이름과 생년월일, 피클 이름을 차례로 정하면 채팅이 열린다. 생년월일은 지어낸 값이어도 된다.

막히면 [내 컴퓨터에 피클 서버 띄우기](docs/self-server.md)에 상황별 방법, 끄기와 지우기가 있다.

## 사용 방법

### 첫 부탁

채팅이 열리면 피클이 「어디까지 알아서 해도 될까요」를 묻는다. 하나를 고른 뒤 적어 본다.

| 해 볼 것 | 적는 말 | 필요한 것 |
|---|---|---|
| 인사 | `안녕` | |
| 허락 수준 바꾸기 | `매번 허락받아` | |
| 조사해서 문서로 | `주말에 갈 만한 실내 전시 3곳 조사해서 문서로 정리해 줘` | API 키나 로컬 모델, [작업 컴퓨터](docs/self-server.md#작업-컴퓨터) |

### 허락 카드와 자율 수준

되돌리기 힘든 일 앞에서 피클은 카드를 띄우고 멈춘다. 버튼을 누르거나 채팅으로 답한다. 묻는 수준은 「나의 피클」 → 「권한 설정」에서 고른다.

| 수준 | 묻는 때 |
|---|---|
| 매번 허락 받기 | 사이트를 바꾸거나 무언가 보내기 전마다 |
| 되돌리기 힘든 일만 허락 받기 | 주문·결제·전송·삭제 전 |
| 필요할 때만 허락 받기 | 곤란해질 수 있다고 피클이 판단할 때 |

쳐 볼 말: `앞으로 주문 전에는 꼭 물어봐`

### 내 PC

윈도우 PC 에 작은 프로그램과 크롬 확장을 깔면 그 PC 에서 일을 시킬 수 있다. 설치는 [docs/pc-install.md](docs/pc-install.md).

쳐 볼 말(백틱까지 그대로): ``PC 에서 `Get-Date` 실행해``

### 셀프 서버에는 없는 기능

아래는 코드와 명세에 있지만 셀프 서버에서는 동작하지 않는다.

| 기능 | 명세 속 예시 말 | 명세 |
|---|---|---|
| 비밀번호 보관함 | `이 쇼핑몰에 로그인해 줘` | [03](docs/spec/03-vault.md) |
| 예약 | `매일 아침 9시에 오늘 날씨 알려 줘` | [06](docs/spec/06-proactive.md) |
| 피클끼리 부탁 | `민트한테 토요일 저녁에 시간 되는지 물어봐` (「민트」는 연락처의 별명) | [05](docs/spec/05-pickle-talk.md) |
| 통화·연습 전화 | `확인 치과에 내일 저녁 7시 진료 되는지 연습 전화해 줘`. 통화는 입력칸이 비어 있을 때 보이는 통화 단추를 누른다 | [07](docs/spec/07-calls.md) |

## 주의

- 학습용으로 따라 만든 것이다. 원래 서비스와 그 회사와는 관계가 없다.
- **서버를 인터넷에 그대로 열지 않는다.** 접속 코드 하나로 지키는 서버다. 같은 Wi-Fi 나 USB 로만 쓴다.
- **진짜 비밀번호·카드 번호로 시험하지 않는다.** 지어낸 값을 쓴다.
- 대화와, PC 에서 읽은 파일 내용은 고른 모델 제공자에게 전달된다.
- 작업 컴퓨터를 켜면 컨테이너 하나가 Docker 를 조종할 수 있게 된다. 필요할 때만 켠다.

## 코드 읽는 순서

1. [`compose.self.yaml`](compose.self.yaml): 무엇이 함께 뜨는지
2. `server/apps/api`: 앱의 메시지가 들어오는 곳
3. `server/apps/worker`: 대화 차례(`turn.ts`)에서 작업(`task.ts`)으로
4. `server/packages/agent`: 모델에게 주는 지시와 도구
5. `android/app`: 화면
6. `pc/agent`: PC 에서의 판정과 실행

명세는 만든 순서대로다.

| 번호 | 다루는 것 |
|---|---|
| [01](docs/spec/01-first-slice.md) | 가입부터 채팅, 작업 카드, 결과 문서까지 |
| [02](docs/spec/02-autonomy.md) | 자율 수준과 허락 카드 |
| [03](docs/spec/03-vault.md) | 비밀 보관 |
| [04](docs/spec/04-live-view.md) | 브라우저 직접 조작 |
| [05](docs/spec/05-pickle-talk.md) | 피클끼리 대화 |
| [06](docs/spec/06-proactive.md) | 연결, 예약, 브리핑, 둘러보기 |
| [07](docs/spec/07-calls.md) | 통화와 전화 대행(연습) |
| [08](docs/spec/08-my-pc.md) | 내 윈도우 PC |

고치고 시험해 보려면 [개발 문서](docs/development.md).

## 라이선스

[MIT](LICENSE). 함께 들어 있는 남의 것은 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
