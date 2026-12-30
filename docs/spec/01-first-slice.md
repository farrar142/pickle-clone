# 첫 조각 명세 — 초대 코드에서 작업 카드·결과 md 까지

목표는 「최대한 똑같고 빠르게」 피클을 따라 만드는 것이다. 화면 문구·흐름은 `captures/phone/feature-map.md` 관찰(로컬 전용)을, 기술 구조는 `docs/research/pickle-architecture.md` 를 따른다. 결정 목록에 없는 곳은 「열린 질문」에 모았다.

## 1. 사용자 이야기

1. 초대받은 사용자가 Android 앱에서 초대 코드를 입력한다. 이미 가입한 사람은 「이미 가입했어요」로 코드 없이 로그인한다.
2. Google 또는 Kakao 버튼을 고르면 외부 OIDC 로그인으로 넘어간다. 로그인은 서버가 중개하고, 앱은 일회용 티켓으로 세션을 받는다.
3. 약관에 동의하고 이름·생년월일을 입력한다.
4. 피클 이름을 짓는다.
5. 「○○를 세팅하는 중이에요」 화면 뒤에 채팅 첫 화면이 열리고, 피클이 자기소개를 하며 자율 수준 3택을 묻는다. 고른 값은 저장만 한다.
6. 채팅으로 피클과 대화한다. 가벼운 말은 말풍선으로 바로 답이 온다.
7. 브라우저가 필요한 일(예: 「이번 주말 서울 실내 데이트 코스 3개 조사해서 보관함에 문서로 정리해줘」)을 맡기면 채팅 안에 작업 카드가 생기고, 현재 단계 한 줄과 경과 시간이 실시간으로 바뀐다. 그동안 다른 얘기를 해도 피클이 답한다.
8. 작업이 끝나면 채팅에 요약과 파일 카드(MD)가 오고, 카드를 누르면 렌더된 문서가 시트로 열린다. 시트에서 닫기·파일에 저장·공유를 할 수 있다.
9. 보관함 > 아티팩트 탭에 결과 md 가 쌓이고, 목록에서도 md 보기로 열 수 있다.
10. 작업이 끝났을 때 앱이 화면에 없으면 푸시 알림(FCM)이 온다. 알림을 누르면 앱이 열려 해당 채팅으로 간다.
11. 사용자는 GitHub Release 의 서명된 APK 를 폰에 직접 설치해 쓴다.

## 2. 화면 흐름

```mermaid
flowchart LR
  A[초대 코드<br/>또는 「이미 가입했어요」] --> B[로그인 버튼<br/>Google · Kakao]
  B --> B2[외부 OIDC<br/>Custom Tabs]
  B2 --> C[약관]
  C --> D[이름·생년월일]
  D --> E[피클 이름]
  E --> F[세팅 중]
  F --> G[채팅<br/>자기소개 + 자율 수준 3택]
  G --> H[채팅<br/>대화·일 맡김]
  H --> I[작업 카드<br/>단계 실시간]
  I --> J[결과 요약 + 파일 카드]
  J --> K[md 보기 시트]
  L[보관함 > 아티팩트] --> K
```

하단 탭은 피클과 같이 5개 자리(채팅·둘러보기·연락처·보관함·나의 피클)를 둔다. 채팅·보관함만 기능이 있고, 둘러보기·연락처·나의 피클은 빈 상태 화면이다(내용은 뒤 조각).

### 화면별 내용

| 화면 | 내용 |
|---|---|
| 초대 코드 | 코드 입력 칸, 확인 버튼, 아래에 「이미 가입했어요」 버튼. 틀린 코드·쓴 코드는 오류 문구. 한 번이라도 로그인했던 기기는 세션이 없으면 이 화면 대신 로그인 화면부터 연다(초대 링크로 열면 이 화면) |
| 로그인 | Google·Kakao 버튼(네이티브). 누르면 Custom Tabs 로 외부 OIDC 를 연다. 끝나면 App Link 로 앱에 돌아온다. 티켓 없이 돌아오거나 오류 코드가 오면 이 화면으로 되돌리고 오류 문구(`invite_required` 는 초대 코드 화면으로) |
| 약관 | 약관 본문과 동의 체크, 다음 |
| 이름·생년월일 | 이름, 생년월일 입력 |
| 피클 이름 | 피클 이름 입력 |
| 세팅 중 | 「{피클 이름}를 세팅하는 중이에요」 한 줄과 진행 표시. 서버가 세팅을 마치면(`pickle.ready`, 놓쳤으면 `/v1/me` 의 `pickle.readyAt`) 채팅으로 넘어간다 |
| 채팅 첫 화면 | 피클 자기소개 말풍선들, 자율 수준 3택 카드 |
| 채팅 | 피클 이름 아래 상태 줄(「생각 중...」 → 「웹 둘러보는 중」 → 「입력 중…」, 작업 중엔 작업 제목), 말풍선, 작업 카드, 파일 카드, 하단 입력창 |
| 작업 카드 | 제목(이모지+제목), 현재 단계 한 줄과 그 옆 경과 시간(· 0:23), 「그동안 다른 얘기 하셔도 돼요」. 끝나면 「완료 · 방금」 |
| md 보기 시트 | 렌더된 문서, 닫기·파일에 저장·공유 |
| 둘러보기·연락처·나의 피클 | 탭 제목만 있는 빈 상태 화면 |
| 보관함 | 「아티팩트」「미디어」 두 탭. 아티팩트에 파일 카드 목록과 항목별 「더 보기」 메뉴, 비었을 때 「아직 생성한 문서가 없어요」. 미디어는 뒤 조각이라 빈 상태만 |

자기소개 말풍선(관찰 캡처 04 문구에서 첫 조각에 있는 기능만 남김):

- 안녕하세요! 저는 단순한 어시스턴트가 아니라, 직접 일을 처리하는 {이름}님의 에이전트예요.
- 저는 저만의 컴퓨터가 있어서, 웹에서 조사하고 문서로 정리하는 일을 할 수 있어요.
- 본격적으로 일을 맡기시기 전에, 제가 어디까지 알아서 해도 될까요?

전화·결제·앱 연결을 말하던 관찰 문구는 뒤 조각에서 해당 기능과 함께 되살린다.

자율 수준 3택 문구(관찰 캡처 04):

- 매번 허락 받기: 부탁하신 일만 하고, 사이트를 바꾸거나 무언가 보내기 전에 먼저 허락을 받을게요.
- 되돌리기 힘든 일만 허락 받기: 웹 조사나 문서 정리 정도는 알아서 하고, 전화나 결제는 먼저 허락을 받을게요.
- 필요할 때만 허락 받기: 스스로 판단하고, 허락이 필요하다고 생각할 때만 여쭤볼게요.

고르면 피클이 확인 말풍선으로 답한다(관찰 캡처 10의 「좋아요! 앞으로 …」 꼴). 이 값은 `pickles.autonomy` 에 저장만 하고 에이전트 동작에는 아직 쓰지 않는다.

## 3. 구성도

```mermaid
flowchart TB
  subgraph phone[Android 앱 Kotlin Compose]
    shell[네이티브 뼈대<br/>로그인·온보딩·채팅·탭]
    interp[번들 해석기<br/>bundle·binding·expression·vocabulary]
    wv[격리 WebView<br/>md 보기]
    shell --> interp
    shell --> wv
  end

  subgraph oracle[oracle 호스트 arm64]
    npm[NPMplus<br/>pickle.example.com]
    subgraph compose[docker compose pickle-clone]
      api[api<br/>HTTP + WebSocket]
      worker[worker<br/>대화 차례 · 컴퓨터 작업<br/>Vercel AI SDK 루프]
      launcher[launcher<br/>docker.sock 보유]
      pg[(Postgres)]
      rd[(Redis<br/>BullMQ · pub/sub)]
      minio[(MinIO)]
    end
    comp[피클 컴퓨터<br/>kernel-images 컨테이너<br/>작업마다 · 전용 네트워크 · /workspace 볼륨]
  end

  fcm[FCM]
  auth[외부 OIDC<br/>auth.example.com]
  llm[Anthropic API]

  phone -- HTTPS·WSS --> npm --> api
  phone -. Custom Tabs .-> auth
  auth -- 콜백 --> api
  api --> pg
  api --> rd
  api --> minio
  worker --> pg
  worker --> rd
  worker --> minio
  worker -- 만들기·지우기 id 만 --> launcher
  launcher -- docker.sock --> comp
  worker -- Playwright connectOverCDP 9222 --> comp
  worker --> llm
  api --> fcm
  fcm -.-> phone
```

### 로그인 순서

```mermaid
sequenceDiagram
  participant App as 앱
  participant CT as Custom Tabs
  participant S as 서버(기밀 클라이언트)
  participant A as 외부 OIDC
  opt 처음 가입
    App->>S: POST /v1/invites/check {code}
    S-->>App: {inviteToken}
  end
  Note over App: app_verifier 를 만들고 SHA-256 을 app_challenge 로
  App->>CT: GET /auth/start?provider&app_challenge[&invite_token]
  CT->>S: /auth/start
  S-->>CT: 302 → auth.example.com/login/{provider}?next=/authorize?… (state·PKCE·nonce 와 app_challenge 를 서버 보관)
  CT->>A: 로그인(Google·Kakao)
  A-->>CT: 302 → /auth/callback?code&state
  CT->>S: /auth/callback
  S->>A: 코드 교환(client_secret)
  A-->>S: id_token (EdDSA)
  Note over S: jose 로 JWKS 검증. 아는 신원 → 로그인 / 모르는 신원 + 초대 → 가입·초대 소모 / 모르는 신원 + 초대 없음 → error=invite_required
  S-->>CT: 302 → https://pickle.example.com/app/ticket?t=티켓 (또는 ?error=코드)
  CT-->>App: App Link 로 앱 열림 (안 잡히면 /app/ticket 페이지의 「앱에서 열기」)
  App->>S: POST /v1/auth/ticket/redeem {ticket, app_verifier, device}
  S-->>App: {accessToken, refreshToken, user}
```

### 대화·작업 실행 순서

```mermaid
sequenceDiagram
  participant App as 앱
  participant API as api
  participant W as worker
  participant L as launcher
  participant K as kernel-images 컨테이너
  participant M as Anthropic
  participant S as MinIO
  App->>API: WS message.send {clientId, text}
  API->>API: messages 저장, events 기록(커밋 뒤 Redis publish)
  API->>W: BullMQ chat 큐(사용자별 직렬)
  API-->>App: message.ack, message.created
  W->>M: 최근 대화 이력 + 진행 중 작업 + 도구
  alt 컴퓨터 도구 없이 답함
    W-->>App: message.created(피클 말풍선) (pg·Redis 로)
  else 첫 컴퓨터 도구를 부르려 함
    W->>W: 대화 차례 종료, computer 큐에 작업 넘김(이력·대기 호출 포함)
    W-->>App: card.created (준비하는 중)
    Note over W: 컴퓨터 칸(동시 2)을 얻을 때까지 queued
    W->>L: create(taskId, userId)
    L->>K: 전용 네트워크·/workspace 볼륨·mem_limit 1.5g 로 컨테이너 생성
    W->>K: connectOverCDP 9222
    loop 에이전트 루프(Vercel AI SDK)
      W->>M: 메시지 + 도구
      M-->>W: 도구 호출
      W->>K: Playwright 동작 / 파일 쓰기
      W-->>App: task_steps·events 기록 → card.patch (단계 추가)
    end
    W->>K: 결과 md 읽기
    W->>S: putObject
    W-->>App: artifact.created, message.created(요약 + 파일 카드), card.patch(완료)
    W->>L: delete(taskId)
  end
```

worker 는 api 를 부르지 않고 Postgres·Redis 에 직접 쓴다. api 는 Redis 구독으로 받아 WebSocket 으로 내보낸다.

## 4. 저장소 구조

단일 저장소(`farrar142/pickle-clone`) 모노레포.

```
pickle-clone/
├── server/                      # TypeScript (Node.js)
│   ├── apps/
│   │   ├── api/                 # HTTP·WebSocket 서버, 인증 중개, 이벤트 송신
│   │   ├── worker/              # BullMQ 작업자: 대화 차례, 컴퓨터 작업, 에이전트 루프
│   │   └── launcher/            # 컴퓨터 컨테이너 수명 전담(docker.sock 을 쥔 유일한 곳)
│   ├── packages/
│   │   ├── db/                  # Drizzle 스키마·마이그레이션
│   │   ├── protocol/            # API·WS 이벤트 타입, 서버 주도 UI 스키마에서 생성한 타입
│   │   ├── agent/               # 도구 정의, 단계 기록, 모델 라우터
│   │   ├── computer/            # launcher 클라이언트, CDP 연결
│   │   └── bundles/             # 서버 번들 원본(작업 카드 등)
│   └── Dockerfile               # api·worker·launcher 공용 이미지
├── android/                     # Kotlin, Jetpack Compose
│   ├── app/                     # 뼈대: 로그인·온보딩·채팅·보관함·탭
│   ├── protocol/                # 서버 와이어 타입(kotlinx.serialization), Ktor WebSocket 클라이언트
│   ├── interpreter/             # bundle·binding·expression·vocabulary (QuickJS 자리 포함)
│   └── storage/                 # 로컬 저장(세션 토큰 등)
├── schema/                      # 서버 주도 UI 규약 v1 JSON Schema + 공용 시험 데이터
│   ├── ui-bundle.v1.schema.json
│   ├── events.v1.schema.json
│   └── fixtures/                # 서버·앱이 같이 읽는 번들·식·이벤트 예제
├── deploy/
│   └── deploy.sh                # Jenkins 가 부르는 배포 스크립트
├── scripts/ci/                  # changed.sh · promote.sh · image_inputs.sh 등
├── .github/workflows/           # pr-check.yml · release.yml
├── docs/
│   ├── research/
│   └── spec/
├── docker-compose.prod.yml
├── compose.yaml                 # 로컬 개발(Postgres·Redis·MinIO)
├── Jenkinsfile
└── .env.example
```

- 서버는 Fastify, pnpm 워크스페이스, WebSocket 은 `ws`.
- Android `applicationId` 는 릴리스에서 Actions 비밀 `PICKLE_APPLICATION_ID` 로 넣는다(저장소 기본값 `app.pickleclone.android`).
- 앱 패키지는 피클 앱의 `app · protocol · storage · interpreter(bundle·binding·expression·vocabulary)` 갈래(조사 §4.2)를 따른다.
- `schema/` 가 서버·앱의 공통 계약이다. 서버는 이 스키마로 번들을 만들 때 검증하고, 앱은 같은 `fixtures/` 로 해석기를 시험한다.

## 5. 서버 API

기본 주소 `https://pickle.example.com`. JSON, UTF-8. 인증이 필요한 요청은 `Authorization: Bearer <accessToken>`. 오류는 `{ "error": { "code": "...", "message": "..." } }` 꼴. 사용자 소유 자원(`cards`·`artifacts`·`messages`)은 항상 요청한 사용자의 `user_id` 와 맞는지 확인하고, 아니면 404 를 준다.

### 인증

| 메서드·경로 | 요청 | 응답 | 비고 |
|---|---|---|---|
| `POST /v1/invites/check` | `{code}` | `{inviteToken}` | 인증 없음. IP·기기당 시도 횟수를 제한한다. 토큰은 일회성·짧은 수명 |
| `GET /auth/start` | 쿼리 `provider`(`google`\|`kakao`), `app_challenge`, `invite_token?` | 302 | `https://auth.example.com/login/{google\|kakao}?next=<URL 인코딩한 /authorize?…>` 로. `next` 는 같은 출처만 받는다(외부 OIDC 에 공급자 지정 인자가 없어 로그인 경로로 공급자를 고른다). state·PKCE·nonce·`app_challenge` 는 서버가 보관 |
| `GET /auth/callback` | 쿼리 `code`, `state` | 302 | 코드 교환·id_token 검증 뒤 신원으로 분기: 아는 신원 → 로그인(초대 소모 안 함) / 모르는 신원 + 유효한 초대 → 가입·초대 소모 / 모르는 신원 + 초대 없음 → `error=invite_required`. 가입했지만 세션을 한 번도 받지 못한 계정의 초대 코드는 확인·시작을 다시 받고, 그 계정만 들어온다. 성공이면 `/app/ticket?t=` , 실패(`access_denied`·`state_expired`·`invite_required`·`server_error`)는 `/app/ticket?error=` 로 보낸다 |
| `GET /app/ticket` | 쿼리 `t` 또는 `error` | HTML | App Link 가 앱을 못 잡았을 때 브라우저에 뜨는 페이지. 티켓을 쓰지 않고 「앱에서 열기」(안드로이드는 intent URI, 아이폰은 [13](13-multiplatform.md#서버에-더할-것)) 버튼만 둔다 |
| `GET /.well-known/assetlinks.json` | — | JSON | App Link 검증 |
| `GET /.well-known/apple-app-site-association` | — | JSON | 아이폰 Universal Link([13](13-multiplatform.md#서버에-더할-것)) |
| `POST /v1/auth/ticket/redeem` | `{ticket, appVerifier, device:{id, model, appVersion}}` | `{accessToken, refreshToken, user}` | 티켓은 1회·5분. `appVerifier` 의 해시가 `app_challenge` 와 같아야 한다 |
| `POST /v1/auth/refresh` | `{refreshToken}` | `{accessToken, refreshToken}` | 갱신 토큰 회전. 직전 토큰은 몇 초 동안 한 번 더 받는다(동시 갱신 대비) |
| `POST /v1/auth/logout` | — | 204 | 이 기기 세션 폐기, 그 기기의 `fcm_token` 삭제 |

### 온보딩

`users.onboarding_step` 값과 순서: `terms → profile → pickle_name → setting → autonomy → done`. 가입(콜백)이 끝나면 `terms` 다. 각 호출은 현재 단계가 맞을 때만 받고, 어긋나면 409 와 현재 단계를 돌려준다.

| 메서드·경로 | 요구하는 단계 | 요청 | 하는 일 |
|---|---|---|---|
| `GET /v1/me` | — | — | `{user, pickle:{name, autonomy, readyAt}, onboardingStep}`. 앱은 시작할 때와 세팅 중 화면에서 본다 |
| `POST /v1/onboarding/terms` | `terms` | `{termsVersion}` | 동의 기록 → `profile` |
| `POST /v1/onboarding/profile` | `profile` | `{name, birthDate}` | → `pickle_name` |
| `POST /v1/onboarding/pickle-name` | `pickle_name` | `{name}` | 피클 레코드 생성 → `setting`, 세팅 작업을 큐에 넣는다 |

세팅(worker): 사용자 `/workspace` 볼륨 생성, 자기소개 말풍선들과 자율 수준 3택(`choice`) 메시지 삽입, `pickles.ready_at` 기록 → `autonomy`, `pickle.ready` 이벤트. 첫 자율 수준은 WebSocket `choice.select` 로 고른다(저장 → `done`). 나의 피클 권한 설정은 뒤 조각이다(`02-autonomy.md`, 거기서 수준을 바꾸는 다른 길도 `done` 으로 넘긴다).

### 채팅·작업·보관함

| 메서드·경로 | 응답 | 비고 |
|---|---|---|
| `GET /v1/messages?before=<seq>&limit=<n>` | `{messages:[…], lastEventId, serverTime}` | 과거 말풍선. 카드 메시지는 번들 참조와 현재 상태(`state`)·반영한 `eventSeq` 를 같이 싣는다 |
| `GET /v1/cards/{cardId}` | `{taskId, bundleRef, state, eventSeq}` | 카드 하나(알림에서 열 때 등) |
| `GET /v1/bundles/{name}` | 번들 JSON | `ETag`·`If-None-Match`. 이름에 버전 포함(`task-card@1`) |
| `GET /v1/artifacts?cursor=<c>` | `{items:[…], next}` | 보관함 목록(최신 순) |
| `GET /v1/artifacts/{id}` | 메타 | |
| `GET /v1/artifacts/{id}/render` | HTML | md 를 서버에서 HTML 로 변환·정화한 문서. CSP 헤더 포함(스크립트·외부 요청 금지) |
| `GET /v1/artifacts/{id}/download` | 원본 md | 첨부 응답(저장·공유) |
| `POST /v1/devices/push-token` | `{fcmToken}` → 204 | 기기별 FCM 토큰 등록·갱신 |
| `POST /v1/devices/app-version` | `{appVersion}` → 204 | 앱이 서버에 붙을 때 그 기기의 앱 버전 갱신 |
| `GET /healthz` | 200 | 컴포즈 헬스체크 |

## 6. WebSocket

`GET /v1/ws?after=<마지막 이벤트 번호>` 업그레이드. 인증은 `Authorization` 헤더. 앱의 ping 간격은 20초. NPMplus 는 WebSocket 이 이미 켜져 있고 읽기 제한이 60초라 20초 ping 이면 된다.

앱은 처음 열 때 `GET /v1/messages` 를 받고 그 응답의 `lastEventId` 를 `after` 로 쓴다. 그 뒤로는 마지막으로 처리한 이벤트 번호를 쓴다.

### 봉투

```json
{ "id": 1042, "type": "card.patch", "ts": "2026-12-21T04:00:00Z", "payload": { } }
```

- `id` 는 사용자별 순번이다. 이벤트를 쓰는 트랜잭션 안에서 `UPDATE users SET last_event_seq = last_event_seq + 1 … RETURNING` 으로 잡아 사용자 단위로 직렬화하므로 번호 순서와 커밋 순서가 같다. Redis publish 는 커밋 뒤에 한다.
- 재접속 순서: 서버가 Redis 구독을 먼저 시작 → DB 에서 `after` 이후 이벤트 조회·전송 → 구독으로 들어온 이벤트는 `id` 로 중복 제거.
- 앱은 카드 상태 스냅샷의 `eventSeq` 이하 `card.patch` 를 버린다.
- 일시적인 `status.changed` 는 `id` 가 없고 `events` 에 남기지 않는다. 재생 대상이 아니다.
- 앱 → 서버 메시지는 `id` 가 없고 `clientId` 로 중복을 막는다.

### 연결·인증

- 서버는 연결 직후 `hello` 를 보낸다: `{lastEventId, serverTime, status}`(현재 상태 줄 포함).
- 연결 중 액세스 토큰이 만료되면 서버가 코드 4401 로 닫는다. 앱은 갱신(앱 안에서 동시에 하나만, single-flight) 뒤 마지막 이벤트 번호로 재접속한다.
- WS 가 끊긴 동안 쓴 말은 앱이 보관했다가 재접속 뒤 같은 `clientId` 로 다시 보낸다.
- 앱이 뒤에 갔다가 돌아오면 어느 탭이든 지금 연결을 버리고(다시 붙기 대기가 남았어도 기다리지 않는다) 마지막 이벤트 번호로 바로 붙는다. 살아 있는 듯 죽은 연결은 ping 만으로는 늦게 알아챈다.

### 앱 → 서버

| type | payload | 설명 |
|---|---|---|
| `message.send` | `{clientId, text}` | 채팅 전송. 같은 `clientId` 의 재전송은 같은 `message.ack` 를 다시 준다 |
| `choice.select` | `{messageId, choiceId}` | 자율 수준 3택 같은 선택 카드 응답 |

### 서버 → 앱

| type | payload | 설명 |
|---|---|---|
| `hello` | `{lastEventId, serverTime, status}` | 연결 직후 |
| `message.created` | `{message}` | 말풍선(사용자·피클). `message.kind`: `text`\|`card`\|`file`\|`choice` |
| `message.ack` | `{clientId, messageId}` | 전송 확인 |
| `status.changed` | `{text\|null}` | 피클 이름 아래 상태 줄(「생각 중...」 등, 작업 중엔 작업 제목). 없으면 `null`. 재생 안 함 |
| `pickle.ready` | `{}` | 세팅 끝 |
| `card.created` | `{cardId, messageId, bundleRef, state}` | 작업 카드 생성(말풍선 자리에 붙음) |
| `card.patch` | `{cardId, ops:[…]}` | 카드 상태에 RFC 6902 JSON Patch 적용 |
| `artifact.created` | `{artifact}` | 보관함에 파일 추가 |

작업 단계는 카드 상태의 `steps` 배열에 `add` 연산으로 붙고, 현재 단계 줄·상태·완료 시각도 `replace` 연산으로 바뀐다. 단계 자체는 `task_steps` 에도 남는다(§9).

## 7. 데이터베이스 개요(Postgres, Drizzle)

| 표 | 주요 열 | 설명 |
|---|---|---|
| `users` | id, name, birth_date, terms_version, terms_agreed_at, onboarding_step, last_event_seq, created_at | 사용자 |
| `auth_identities` | id, user_id, provider, subject, email | 외부 OIDC 의 `sub` 와 연결 |
| `invites` | id, code_hash, created_by, used_by, used_at, created_at | 초대 코드. 소모는 `UPDATE … SET used_by=… WHERE id=… AND used_by IS NULL` 조건부로 |
| `auth_flows` | state, nonce, code_verifier, app_challenge, invite_id, expires_at | 로그인 진행 중 값 |
| `auth_tickets` | id, user_id, app_challenge, expires_at, used_at | App Link 일회용 티켓(5분) |
| `devices` | id, user_id, model, app_version, fcm_token, last_seen_at | 기기 |
| `sessions` | id, user_id, device_id, refresh_hash, prev_refresh_hash, expires_at, revoked_at | 앱 세션 |
| `pickles` | id, user_id, name, autonomy, ready_at | 사용자당 피클 하나 |
| `messages` | id, user_id, client_id, role(`user`\|`pickle`), kind, body(json), created_at | 채팅 말풍선. `unique(user_id, client_id)` |
| `tasks` | id, user_id, message_id, title, status, error_code, queued_at, started_at, finished_at | 컴퓨터 작업 |
| `task_steps` | id, task_id, seq, tool, label, input(json), output_ref, started_at, ended_at | 단계 기록 |
| `cards` | id, task_id, message_id, bundle_ref, state(json), event_seq | 작업 카드(서버 번들 + 상태) |
| `artifacts` | id, user_id, task_id, name, mime, size, object_key, created_at | 보관함 파일(MinIO 객체 참조) |
| `events` | user_id, seq, type, payload(json), created_at | WebSocket 재생용 이벤트 기록. 기본키 (user_id, seq) |

MinIO 객체 키는 `users/{userId}/tasks/{taskId}/{정리한 파일명}`. 사용자별 Docker 볼륨 이름은 `pickle-ws-{userId}`.

## 8. 대화 차례와 작업

채팅은 대화로 이어지고, 브라우저 같은 컴퓨터가 필요한 일에서만 작업과 컨테이너가 뜬다(피클 방식).

- **대화 차례(turn)**: 사용자가 보낸 모든 메시지는 사용자별 직렬 큐(`chat`)에서 하나씩 돈다. 에이전트에는 최근 대화 이력(앞서 한 말, 진행 중 작업의 제목·현재 단계 포함)을 넣는다. 컨테이너 없이 시작하고, 컴퓨터 도구 없이 답이 나오면 말풍선으로 끝난다(작업·카드 없음).
- **작업(task)**: 에이전트가 처음 컴퓨터 도구(`browser_*`·`file_write`)를 부르려 할 때 대화 차례는 거기서 끝나고, 이력과 대기 중인 도구 호출을 담은 작업이 `computer` 큐로 넘어간다. 그때 카드가 생긴다(「준비하는 중」). 사용자가 다시 말하면 새 대화 차례가 돌아 진행 중 작업을 알고 답한다.
- **컴퓨터 칸**: `computer` 큐의 동시 실행은 2. 넘치면 `queued` 로 BullMQ 에서 기다린다. 한 사용자의 컴퓨터 작업은 동시에 하나만 돌린다. 작업을 시작할 때 launcher 의 칸이 다 차 있으면(`busy`) 실패가 아니다: 작업은 `queued`(재개는 허락 대기)로 돌아가고 job 을 2초 뒤로 미뤄 자리를 내준다. 처음 미룬 뒤 15분이 지나면 `computer_unavailable` 로 닫는다.

```mermaid
stateDiagram-v2
  [*] --> turn: message.send
  turn --> [*]: 컴퓨터 없이 답함
  turn --> queued: 첫 컴퓨터 도구 → 작업 생성
  queued --> provisioning: 칸을 얻음
  queued --> failed: 대기 상한 초과
  provisioning --> running: 컨테이너·CDP 준비
  provisioning --> failed: 컨테이너 실패
  provisioning --> queued: 칸이 다 참·worker 죽음
  running --> succeeded: 최종 답(+ md 보관)
  running --> failed: 모델·브라우저 오류·상한 초과·멈춤·중단
  succeeded --> [*]
  failed --> [*]
```

- 컨테이너는 작업이 끝나면(성공·실패) 바로 내린다. 단계가 5분 동안 없으면 멈춘 것으로 보고 `failed(error_code=stalled)` 로 닫고 내린다(결정 「끝나거나 유휴 5분 뒤 내림」의 읽기: 끝나면 바로 내리고, 5분 무활동은 멈춤으로 실패 처리). 첫 단계를 적기 전에는 한도가 짧다(붙기 1분, 누르기·입력이 아닌 첫 도구 1분). 넘으면 컨테이너를 새로 띄워 작업마다 한 번만 다시 하고, 또 멈추면 「하지 못했어요」로 닫는다. 로그의 `at` 이 멈춘 자리다.
- **모델 호출의 한도**: 모델 호출은 스트림으로 받는다. 첫 조각까지 15초(가벼운 모델 5초), 조각 사이 30초(가벼운 모델 10초) 동안 아무것도 없거나 끝 표시 없이 닫히면 끊고 같은 호출을 다시 한다(모두 3번). 도구는 다 받은 응답에서만 실행한다. 부르는 쪽의 한도(대화 차례 60초·작업의 5분)가 먼저 오면 다시 하지 않는다.
  - 세 번 모두 안 되면 작업은 `failed(error_code=model_timeout)` 이고, 사이트에서 누르거나 입력한 것(허락 답이 있었으면 그 뒤의 것)이 없으면 「주문이나 전송은 하지 않았어요」, 있으면 「일부는 이미 실행됐을 수 있으니 확인」을 말한다. 대화 차례가 답을 못 받으면(세 번 또는 60초) 「주문이나 전송은 하지 않았어요」를 말한다.
  - 호출마다 `model_call` 로그 한 줄: 걸린 시간·첫 조각까지의 시간·요청 번호·시도 횟수와 시도별 보낸 때·응답 머리·끊은 까닭. 말·도구 입력은 남기지 않는다.
- 카드 문구: `queued`·`provisioning` 은 「준비하는 중」, `running` 은 현재 단계 줄, `succeeded` 는 「완료 · 방금」, `failed` 는 「실패」.
- 성공은 최종 답 말풍선이 있으면 성립한다. 결과 md 가 없어도 된다(관찰 1처럼 답만 하는 일).
- BullMQ `attempts` 는 1 이다. 에이전트 작업은 재시도하지 않는다.

### worker 중단·배포

- worker 는 SIGTERM 을 받으면 새 작업을 받지 않는다.
- worker 는 작업을 돌리는 동안 단계마다 `tasks.heartbeat_at` 을 갱신한다. 시작 때(그리고 1분마다) 정리: 라벨 `pickle.task` 가 붙은 컨테이너(launcher 의 `list()`)와 전용 네트워크 가운데 활성 작업이 아닌 것을 지우고, `provisioning`·`running` 으로 남았는데 소식이 10분(멈춤 한도의 두 배) 넘게 없는 작업은 `failed(error_code=interrupted)` 로 닫으며 카드를 패치하고 안내 말풍선을 남긴다. 소식이 최근인 작업은 다른 worker 가 돌리는 것이라 건드리지 않는다.
- 죽은 worker 의 job 이 BullMQ 의 stalled 로 돌아와 사용자 컴퓨터 잠금을 얻으면 10분을 기다리지 않는다(잠금을 얻었으면 그 작업을 돌리는 job 이 없다). 컨테이너를 지우고, `provisioning` 이면 시작 전 상태로 되돌려 다시 하고, `running` 이면 주문·결제가 나갔을 수 있어 `failed(interrupted)` 로 닫는다.

## 9. 에이전트

### 루프

Vercel AI SDK 의 도구 루프를 BullMQ 작업자가 돌린다. 작업자 하나당 작업 하나. 모델 라우터 계층을 두고 Anthropic 으로 시작한다. 주 에이전트·브라우저는 Sonnet, 가벼운 일은 Haiku(첫 조각에서는 작업 카드 제목만). 공급사 추가는 나중에 설정으로 한다. 완료 요약은 주 에이전트의 마지막 답이다.

시스템 프롬프트 요지: 사용자 대신 일하는 피클이다, 결과는 `/workspace/tasks/{taskId}/` 아래 md 로 쓴다, 예약·결제는 하지 않는다(첫 조각엔 해당 도구가 없다), 입력 언어를 따라 답한다.

### 도구

브라우저는 kernel-images 컨테이너의 CDP(9222)에 Playwright `connectOverCDP` 로 붙는다.

| 도구 | 입력 | 하는 일 |
|---|---|---|
| `browser_open` | `url` | 페이지를 연다. 검색은 이 도구로 Naver 검색 URL(`https://search.naver.com/search.naver?query=…`)을 열어 한다. 사이트가 접근을 막으면(401·403·429) 그 페이지의 열기·읽기는 도구 실패이고, 모델에는 상태 번호 없이 말로 알린다 |
| `browser_click` | `ref` | 클릭. `ref` 는 `browser_read` 결과의 접근성 트리 노드 참조(Playwright aria snapshot 의 ref) |
| `browser_type` | `ref`, `text`, `submit?` | 입력 |
| `browser_read` | `scope?` | 페이지의 접근성 트리를 `ref` 와 함께 읽는다 |
| `browser_screenshot` | — | 스크린샷(모델에 이미지로 돌려줌) |
| `file_write` | `path`, `content`, `append`(선택) | 컨테이너 `/workspace` 에 파일을 쓴다(결과 md). `append: true` 면 같은 작업에서 앞서 쓴 내용 뒤에 이어 쓴다(긴 문서를 한 응답 출력 상한 안에서 나눠 쓰는 길). 컨테이너 `/fs` API 로 쓴다. 결정 목록의 도구 5종에 더한 것 |

`file_write` 의 `path` 는 `/workspace/tasks/{taskId}/` 아래로 정규화해 검증한다(상위 경로·절대 경로·심볼릭 링크 탈출 거부). 파일명은 허용 문자(한글·영문·일본어 가나와 한자·숫자·`-_.`)만 남기고 거른다.

### 결과 파일

작업 동안 `file_write` 로 쓴 `.md` 는 모두 단계 기록에서 모아 아티팩트로 올린다(MinIO 복사 + `artifacts` 한 줄). 하나도 없으면 아티팩트 없이 끝난다. 작업이 실패로 끝나도 그때까지 쓴 `.md` 는 올리고, 실패 안내에 남긴 수를 적는다.

### 단계 기록 꼴

도구 호출마다 `task_steps` 한 줄을 쓰고 카드에 보낸다.

```json
{
  "seq": 7,
  "tool": "browser_open",
  "label": "popga.co.kr 페이지를 읽었어요",
  "input": { "url": "https://popga.co.kr/..." },
  "startedAt": "2026-12-21T04:00:12Z",
  "endedAt": "2026-12-21T04:00:19Z",
  "status": "done"
}
```

- `label` 은 카드의 현재 단계 줄에 그대로 나온다. 관찰한 틀: 열기·읽기는 「{사이트} 페이지를 읽었어요」(실패하면 「… 열지 못했어요」), 검색은 「“{검색어}” 검색을 했어요」, 파일 쓰기는 「`{파일명}` 파일을 썼어요」(실패하면 「… 쓰지 못했어요」), 그 밖의 도구 단계는 영어 문장. `browser_open` 의 URL 이 Naver 검색 주소이면 label 을 검색 문구(「“{검색어}” 검색을 했어요」)로 바꿔 쓴다.
- 스크린샷·접근성 트리 원문은 MinIO 에 두고 `output_ref` 로 가리킨다(DB 에 큰 값을 넣지 않는다).

### 피클 컴퓨터

- 작업마다 `computer-image/`(`onkernel/kernel-images` 의 `chromium-headful` 위에 neko 설정·Chromium 정책) 컨테이너(브라우저 + `/fs` + `/process`)를 띄운다. amd64·arm64 로 굽고 `docker-compose.prod.yml` 이 다이제스트로 고정한 값을 기본값으로 둔다. 라이브 뷰는 [04](04-live-view.md).
- `/workspace` 는 사용자별 Docker 볼륨을 붙인다. 작업 폴더는 `/workspace/tasks/{taskId}/`.
- 컨테이너 한 개의 `mem_limit` 은 1.5g. 동시 2개.
- 컨테이너에는 비밀 환경 변수를 하나도 넘기지 않는다.

#### launcher

`docker.sock` 을 쥐는 곳은 작은 `launcher` 서비스 하나뿐이다. launcher 는 바깥 네트워크에도 컴퓨터 네트워크에도 붙지 않고, worker 와만 내부 네트워크로 이어진다. worker 에는 docker 권한이 없다.

| 호출 | 입력 | 하는 일 |
|---|---|---|
| `create` | `taskId`, `userId` | 작업 전용 네트워크 `pickle-net-{taskId}` 를 만들고, 고정 이미지로 컨테이너를 만든다. worker 컨테이너를 그 네트워크에 붙인다. `{host, cdpPort, apiPort}` 반환 |
| `delete` | `taskId` | 컨테이너·네트워크를 지운다(worker 를 네트워크에서 뗀다) |
| `list` | — | 라벨 `pickle.task` 가 붙은 컨테이너·네트워크 |

입력은 id 뿐이다. 이미지 다이제스트, `mem_limit`, 공유 메모리 크기, 볼륨 이름, 라벨 `pickle.task={taskId}`, 네트워크 설정(호스트 포트 없음, 특권 없음)은 launcher 안에 고정한다.

#### 네트워크 격리

- 작업마다 전용 네트워크라서 다른 사용자의 컨테이너 CDP 9222·`/fs`·`/process` 에 닿지 않는다.
- 작업 컴퓨터의 loopback 접근 제한은 컨테이너 안에서 건다. 브라우저의 통신은 모두 컨테이너 안의 proxy(`packages/computer/container/gate.cjs`)를 지나고, proxy 는 컨테이너 자신과 바로 붙은 망에 잇지 않는다. launcher 가 컨테이너의 시작 프로그램으로 건다.
- 브라우저는 웹 페이지 내용에 조종되므로 SSRF 를 전제한다. 컴퓨터 네트워크의 송신은 공인 인터넷만 허용한다. oracle 호스트의 `DOCKER-USER` 체인에서 사설 대역(RFC1918)·`100.64.0.0/10`·`169.254.0.0/16`·호스트 주소를 막는다. 네트워크는 서브넷 풀 `10.240.0.0/16` 에서 작업별 `/24` 로 만들어 규칙이 그 풀에 걸린다. `DOCKER-USER` 송신 차단은 대장이 넣고 인터넷 송신만 연다.
- launcher 는 GHCR 의 정해진 이미지만 정해진 옵션으로 띄운다. 동시 2개 × 1.5GB 이하. 끝나거나 시간 초과된 작업의 컨테이너와 네트워크는 반드시 지운다. 컨테이너와 네트워크 모두에 `pickle.task` 라벨을 붙인다.

## 10. 서버 주도 UI 규약 v1

피클의 3갈래를 따른다. 뼈대(채팅·로그인·탭)는 네이티브 Compose, 조각은 서버 번들을 해석하고, 산출물은 격리 WebView. 첫 조각에서 번들로 그리는 것은 작업 카드 하나이고, md 보기는 격리 WebView 다.

### 번들

JSON 문서. `schema/ui-bundle.v1.schema.json` 으로 검증한다.

```json
{
  "schema": 1,
  "name": "task-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      { "type": "Text", "text": "{{ state.title }}", "style": "title" },
      { "type": "Row", "visible": "state.status == 'running'", "children": [
        { "type": "Text", "text": "{{ state.currentLabel }}" },
        { "type": "Text", "text": "· {{ fmtElapsed(state.startedAt, now) }}", "style": "caption" }
      ]},
      { "type": "Text", "text": "준비하는 중", "visible": "state.status == 'queued' || state.status == 'provisioning'" },
      { "type": "Text", "text": "그동안 다른 얘기 하셔도 돼요", "style": "caption", "visible": "state.status == 'running'" },
      { "type": "Text", "text": "완료 · {{ fmtAgo(state.finishedAt, now) }}", "visible": "state.status == 'succeeded'" },
      { "type": "Text", "text": "실패", "visible": "state.status == 'failed'" }
    ]
  }
}
```

- 번들은 틀이고 데이터는 상태(`state`)다. 번들은 앱이 `ETag` 로 캐시하고, 카드 상태는 `card.created`·`card.patch` 로 바뀐다.
- 앱은 모르는 `schema` 번호나 모르는 `type` 을 만나면 그 노드를 그리지 않고 건너뛴다(`fallback` 노드가 있으면 그것을 그린다).

### 바인딩과 식

- 문자열 속성(`text` 등) 안의 `{{ 식 }}` 은 값으로 치환된다. 속성 값이 문자열 전체가 `{{ … }}` 이면 문자열이 아닌 원래 타입을 유지한다.
- `visible` 과 `forEach` 의 값은 식 전체이고 `{{ }}` 를 쓰지 않는다.
- 노드 속성: `visible`(식이 참일 때만 그림), `forEach`/`as`(배열을 돌며 `children` 반복).
- 범위(scope): `state`(카드 상태), `now`(현재 시각), `item`·`index`(`forEach` 안).

문법:

```
expr     = ternary
ternary  = or [ "?" expr ":" expr ]
or       = and { "||" and }
and      = eq { "&&" eq }
eq       = rel { ( "==" | "!=" ) rel }
rel      = add { ( "<" | "<=" | ">" | ">=" ) add }
add      = unary { "+" unary }
unary    = "!" unary | primary
primary  = literal | path | call | "(" expr ")"
path     = ident { "." ident | "[" expr "]" }
call     = ident "(" [ expr { "," expr } ] ")"
literal  = string | number | "true" | "false" | "null"
string   = "'" { char | "\\'" | "\\\\" } "'"
```

규칙(서버 TS 와 앱 Kotlin 해석기가 같이 따른다):

- 없는 경로(배열 범위 밖 포함)는 `null` 이다. 오류가 아니다.
- 거짓 값: `false`, `null`, `""`, `0`. 나머지는 참.
- `==`·`!=` 는 타입이 다르면 같지 않다. `null == null` 은 참. `<` 류는 두 값이 모두 숫자이거나 모두 문자열일 때만 비교하고 아니면 거짓.
- `+` 는 둘 다 숫자면 덧셈, 아니면 문자열 이음(`null` 은 빈 문자열).
- 시간 값은 ISO 8601 UTC 문자열이고 `now` 도 같은 꼴이다. 앱은 `hello` 의 `serverTime` 과 폰 시계의 차이로 `now` 를 보정한다.
- 함수에 `null` 이 들어가면 `fmt*` 는 빈 문자열, `count`·`last` 는 `0`·`null` 을 돌려준다.
- 문법·타입 오류가 나면 해당 노드(식을 쓴 속성이 `visible` 이면 노드 전체)를 그리지 않는다. 앱은 죽지 않는다.
- 우선순위는 위 문법의 순서(위가 낮음)다.

| 종류 | 함수 |
|---|---|
| 목록 | `count(array)`, `last(array)` |
| 시간·크기 | `fmtElapsed(from, to)`(`0:23`), `fmtAgo(time, now)`(「방금」「3분 전」), `fmtBytes(n)` |

- 부작용·반복·사용자 정의 함수는 없다. 식은 서버가 번들을 낼 때 문법 검사를 하고, 앱은 같은 문법을 해석한다. `schema/fixtures/` 에 위 경계(없는 경로, `null` 비교, 숫자·문자열 `+`, 우선순위, 시간 보정, 오류 노드 숨김)를 넣는다.
- JS 샌드박스(QuickJS)용으로 번들 최상위에 `scripts` 자리를 예약해 두지만, 첫 조각에서는 앱이 실행하지 않는다. 있으면 무시한다.

### 어휘(첫 조각 컴포넌트)

| type | 속성 | 설명 |
|---|---|---|
| `Column` | `children`, `spacing?` | 세로 배치 |
| `Row` | `children`, `spacing?`, `align?` | 가로 배치 |
| `Card` | `children`, `onTap?` | 둥근 카드 |
| `Text` | `text`, `style`(`title`\|`body`\|`caption`) | 글 |
| `Icon` | `emoji` | 이모지 아이콘 |
| `Spacer` | `size` | 간격 |
| `Divider` | — | 구분선 |
| `Progress` | `indeterminate` | 진행 표시 |
| `FileCard` | `name`, `mime`, `size`, `onTap` | 파일 카드(MD) |

### 동작(`onTap`)

| action | 인자 | 설명 |
|---|---|---|
| `openArtifact` | `artifactId` | md 보기 시트를 연다 |

네이티브 뼈대의 파일 카드(채팅 결과)와 보관함 목록도 같은 시트를 연다.

### md 보기

서버가 md 를 HTML 로 바꾸고 정화한다. 앱이 `/render` 를 Bearer 로 받아 HTML 문자열을 `loadDataWithBaseURL("https://artifact-host.invalid/", …)` 로 격리 WebView 에 연다. JS 를 끄고, 네트워크 요청을 막고, 링크는 Custom Tabs 로 연다. 시트에는 닫기·파일에 저장(`CreateDocument`, 원본은 `/download`)·공유(`ACTION_SEND`, FileProvider) 버튼. 보관함 항목의 「더 보기」 메뉴에서도 같은 저장·공유를 한다.

## 11. 운영

### compose 구성(`docker-compose.prod.yml`)

| 서비스 | 이미지 | mem_limit | 비고 |
|---|---|---|---|
| `api` | `${APP_IMAGE}` command `api` | 512m | `127.0.0.1:18420:8080` 하나만 바깥에 연다 |
| `worker` | `${APP_IMAGE}` command `worker` | 768m | docker 권한 없음. launcher 에만 이어진다 |
| `launcher` | `${APP_IMAGE}` command `launcher` | 128m | `docker.sock` 마운트는 여기뿐. worker 와만 내부 네트워크로 이어진다 |
| `db` | Postgres | 512m | 볼륨 `pgdata` |
| `redis` | Redis | 256m | BullMQ·pub/sub. `maxmemory-policy noeviction`, AOF 켬. 볼륨 `redisdata` |
| `minio` | MinIO | 512m | 볼륨 `miniodata`. 바깥에 열지 않는다 |
| (작업마다) 컴퓨터 | `onkernel/kernel-images` | 1.5g | 동시 2개 = 3g. launcher 가 만들고 지운다. 목록 밖 |

- 바깥에 열리는 것은 `127.0.0.1:18420` 하나다. 0.0.0.0 에 바인드하지 않는다. NPMplus 가 `pickle.example.com` 을 여기로 보낸다(WebSocket 지원 켬).
- 이미지는 GitHub Actions 가 arm64(와 amd64)로 구워 `ghcr.io/farrar142/pickle-clone` 으로 올린다. oracle 에서는 빌드하지 않고 받아서 띄우기만 한다.
- kernel-images 이미지도 배포 스크립트가 미리 받아 둔다(작업 시작 때 받지 않는다).
- 배포 순서(`deploy/deploy.sh`): `pull` → `db`·`redis`·`minio` 올림 → 마이그레이션 → `api`·`worker`·`launcher` 교체 → 헬스. 종료 코드는 1 교체 전 실패, 2 교체 중·뒤 실패다. 교체된 worker 는 시작 때 §8 정리를 한다.

### `.env.example` 키 이름(값 없음)

```
# 앱
APP_IMAGE=
PUBLIC_BASE_URL=
API_BIND_PORT=18420

# App Link 가 가리키는 앱의 applicationId. oidc 로그인을 켠 서버는 비워 두고는 API 가 뜨지 않는다
ANDROID_PACKAGE=

# 로그인·세션
PICKLE_AUTH_ISSUER=
PICKLE_AUTH_CLIENT_ID=
PICKLE_AUTH_CLIENT_SECRET=
PICKLE_AUTH_REDIRECT_URI=
SESSION_JWT_SECRET=
ACCESS_TOKEN_TTL_SECONDS=
REFRESH_TOKEN_TTL_SECONDS=
AUTH_TICKET_TTL_SECONDS=300
INVITE_TOKEN_TTL_SECONDS=
INVITE_CHECK_MAX_ATTEMPTS=10
INVITE_CHECK_WINDOW_SECONDS=600
# 초대 링크(/join, 명세 05 §12) 페이지의 APK 받는 곳. 비우면 GitHub 릴리스의 최신 판
APP_DOWNLOAD_URL=
REFRESH_GRACE_SECONDS=10
AUTH_FLOW_TTL_SECONDS=600
# assetlinks.json 에는 릴리스 키와 저장소의 고정 debug 키 지문이 기본으로 들어간다. 그 밖에 더할 지문(쉼표로 구분)
ASSETLINKS_EXTRA_SHA256=
# 이 주소에서 온 연결의 X-Forwarded-For 만 믿는다(쉼표 목록, loopback·uniquelocal 같은 이름 가능)
TRUSTED_PROXIES=loopback,uniquelocal

# DB·큐·저장소
DB_USER=
DB_PASSWORD=
DB_NAME=
REDIS_URL=
MINIO_ENDPOINT=
MINIO_ROOT_USER=
MINIO_ROOT_PASSWORD=
MINIO_BUCKET=

# 에이전트·컴퓨터
# 아래 페더레이션 칸이 모두 있으면 워크로드 신원 연동(발급자는 PICKLE_AUTH_ISSUER 의 /token), 없으면 ANTHROPIC_API_KEY. 자격이 없으면 대화에 안내 말풍선만 나간다.
ANTHROPIC_API_KEY=
ANTHROPIC_BASE_URL=
AI_IDENTITY_CLIENT_ID=
AI_IDENTITY_CLIENT_SECRET=
# 신원 발급자 token 주소. 비우면 PICKLE_AUTH_ISSUER 의 /token.
AI_IDENTITY_TOKEN_URL=
AI_IDENTITY_SCOPE=inference
AI_IDENTITY_RESOURCE=
AI_FEDERATION_RULE_ID=
AI_ORGANIZATION_ID=
AI_SERVICE_ACCOUNT_ID=
AI_WORKSPACE_ID=
MODEL_MAIN=
MODEL_LIGHT=
LAUNCHER_URL=
COMPUTER_ENABLED=
COMPUTER_IMAGE=ghcr.io/farrar142/pickle-clone@sha256:10e86f7bf2dae0334b93545d3fd8c958c0b9c2d00d92a2959b8994558058d036
COMPUTER_MEM_LIMIT=1536m
COMPUTER_CPUS=1
COMPUTER_MAX_CONCURRENT=2
COMPUTER_IDLE_SECONDS=300
COMPUTER_NETWORK_SUBNET_POOL=10.240.0.0/16

# 푸시
FCM_SERVICE_ACCOUNT_JSON=

# 개발·시험(운영에는 필요 없음). 로컬 compose.yaml 과 통합 시험이 읽는다
DB_HOST=127.0.0.1
DB_PORT=45432
TEST_DATABASE_URL=postgres://pickle:pickle@127.0.0.1:45432/postgres
DEV_PROJECT_NAME=pickle-dev
DEV_DB_PORT=45432
DEV_REDIS_PORT=46379
DEV_MINIO_PORT=49000
DEV_MINIO_CONSOLE_PORT=49001
DEV_IDP_PORT=8090
STUB_SHOP_IP=
```

Anthropic 자격은 두 방식 중 하나다. `AI_IDENTITY_CLIENT_ID`·`AI_IDENTITY_CLIENT_SECRET`(외부 OIDC 기계 클라이언트, `AI_IDENTITY_TOKEN_URL` 기본 `<PICKLE_AUTH_ISSUER>/token`·`AI_IDENTITY_SCOPE` 기본 `inference`·`AI_IDENTITY_RESOURCE` 기본 `https://api.anthropic.com` 은 선택)·`AI_FEDERATION_RULE_ID`·`AI_ORGANIZATION_ID`(필수, `AI_SERVICE_ACCOUNT_ID`·`AI_WORKSPACE_ID` 는 선택)와 (`AI_IDENTITY_TOKEN_URL` 또는 `PICKLE_AUTH_ISSUER`)가 모두 있으면 워크로드 신원 연동이다: 발급자 `/token`(`AI_IDENTITY_TOKEN_URL` 이 있으면 그 주소)에 `client_credentials`(`resource=https://api.anthropic.com`)로 JWT 를 받아 `https://api.anthropic.com/v1/oauth/token` 에서 액세스 토큰으로 교환하고(교환마다 새 JWT), `Authorization: Bearer` 로 부르며 401 이면 한 번 다시 교환한다. 일부만 있으면 자격 없음으로 보고 안내 말풍선이 나간다. 없으면 `ANTHROPIC_API_KEY`(`x-api-key`). `ANTHROPIC_API_KEY`·`AI_IDENTITY_CLIENT_SECRET`·`PICKLE_AUTH_CLIENT_SECRET` 등 비밀은 컴퓨터 컨테이너에 넘기지 않는다.

### CI/CD 파일

| 파일 | 내용 |
|---|---|
| `.github/workflows/pr-check.yml` | PR(→main) 검사 10분 안. 문서만 바뀌면 건너뜀. `changed.sh` 로 서버 잡·앱 잡을 나눠 바뀐 쪽만 돌린다. 서버 린트·타입·시험, 앱 린트·JVM 시험, 공개 저장소 검사 |
| `.github/workflows/release.yml` | main push → 검사 ∥ 이미지(amd64·arm64 `ubuntu-24.04-arm` 나란히 → 한 태그로 묶기) ∥ APK 서명·GitHub Release(Secrets `ANDROID_KEYSTORE_BASE64`·`ANDROID_KEYSTORE_PASSWORD`·`ANDROID_KEY_ALIAS`·`ANDROID_KEY_PASSWORD`, `GOOGLE_SERVICES_JSON_BASE64` 를 풀어 `google-services.json` 으로 씀) → production 승격(fast-forward) |
| `scripts/ci/*.sh` | `changed.sh`(바뀐 부분 판단) · `image_inputs.sh`(같은 입력 이미지 재사용) · `promote.sh` · `check_public.sh` 등 |
| `server/Dockerfile` | api·worker·launcher 공용 이미지(arm64 포함) |
| `docker-compose.prod.yml` | §11 표 |
| `compose.yaml` | 로컬 개발용 Postgres·Redis·MinIO |
| `Jenkinsfile` | production 브랜치 push 로만 돈다. `deployFromBranch` 로 `deploy/deploy.sh` 호출 |
| `deploy/deploy.sh` | 이미지 받기·마이그레이션·교체·헬스 |
| `.env.example` | 위 키 이름 |

우리 쪽 몫은 위 파일들이고, Jenkins 잡·웹훅·ruleset·운영 `.env`(`env-set.sh`)는 대장 몫이다. oracle 호스트 규칙(`DOCKER-USER` 송신 차단)과 APK 서명 키스토어 보관, GitHub Secrets 등록도 대장 몫이다. 저장소가 공개라 `google-services.json` 은 커밋하지 않고 `.gitignore` 에 넣는다. 개발 빌드는 FCM 없이 돈다. 서버의 FCM 은 운영 `.env` 의 `FCM_SERVICE_ACCOUNT_JSON` 을 쓴다. `assetlinks.json` 의 SHA-256 지문은 대장이 키를 만든 뒤 알려 주며, 그때까지 자리표시자로 둔다. 스테이징은 두지 않는다(필요하면 oracle-tokyo, `pickle-staging.example.com`).

### 푸시(FCM)

작업이 끝나면(성공·실패) 서버는 항상 FCM 데이터 메시지를 보낸다. 앱이 전경이면 알림 표시를 생략하고, 아니면 「작업 끝」 알림을 띄운다(작업 제목과 결과 한 줄). 실패했거나 결과 줄이 「하지 못했어요」로 시작하면 알림 제목이 「하지 못했어요」이고, 작업 제목은 윗줄에 두며 본문에서는 그 말을 뗀다. 알림 채널과 설정의 이름은 「작업 끝」 그대로다. 누르면 앱이 열려 해당 채팅으로 간다. 앱이 앞에 있고 채팅 화면에 그 작업의 끝난 카드나 결과 말풍선(`body.taskCardId`)이 보이면 그 작업의 「작업 끝」·「하지 못했어요」 알림을 거둔다. 보지 않은 작업의 알림은 남긴다. 알림 권한(Android 13+ `POST_NOTIFICATIONS`)은 이 기기에서 처음 말을 보내는 순간 요청한다(서버의 작업 생성을 기다리지 않는다. 채팅 화면이 열리는 것만으로는 묻지 않는다. 답하지 않고 앱을 나갔다 오면 한 번 더 묻고, 거절한 사람에게는 다시 묻지 않는다). 첫 조각의 푸시는 이것 하나다.

### 앱 배포

`release.yml` 이 서명된 APK 를 GitHub Release 에 올린다. 폰에는 직접 설치한다. Play 스토어·Play Integrity·인증서 고정은 뒤로 한다.

## 12. 시험 방침

| 층 | 무엇을 | 어디서 |
|---|---|---|
| 단위(서버, vitest) | 식 해석기(§10 경계 포함), 번들 스키마 검증, 작업 상태 기계, 이벤트 순번·재생 따라잡기, 단계 `label` 만들기, 초대 코드 만료·소모, `file_write` 경로 정규화·탈출 거부 | PR 검사(서버 잡) |
| 인증 부정 경로 | state·nonce 불일치, 티켓 재사용·만료, `appVerifier` 불일치, 같은 초대 코드 동시 소모, 갱신 토큰 동시 사용, `invite_required`, 순서를 어긴 온보딩 호출 | PR 검사(서버 잡) |
| 통합(서버) | 실제 Postgres·Redis·MinIO(서비스 컨테이너)에 대해: 로그인 중개(가짜 인가 서버), WebSocket 재접속·재생·4401 재접속, 서로 다른 프로세스가 같은 사용자 이벤트를 동시에 쓸 때의 순번 순서, BullMQ 동시 2개와 대기, 결과 md → MinIO·`artifacts`, worker 재시작 정리(launcher 를 목으로) | PR 검사(서버 잡) |
| 에이전트 루프 | AI SDK 의 목(mock) 모델로 도구 호출 순서를 고정해: 대화 차례 → 작업 넘김, 도구 없이 끝나는 답, 작업 중 새 말에 대한 답, 단계 기록·카드 갱신, 실패·멈춤 경로. 도구는 CI 에서 띄운 평범한 Chromium 에 CDP 로 붙고, 페이지는 로컬 고정 사이트 | PR 검사(서버 잡) |
| 앱 단위(JVM) | 번들 파싱, 식, 바인딩, 어휘 해석을 `schema/fixtures/` 로 시험. 서버가 같은 fixtures 를 검증 | PR 검사(앱 잡) |
| 앱 화면 | 작업 카드·파일 카드·채팅의 Compose UI 시험(Robolectric 류) | PR 검사(앱 잡) |
| 계약 | `schema/` 의 스키마·fixtures 가 서버 타입·앱 타입과 어긋나지 않는지 | PR 검사 |
| 컴퓨터 스모크 | 실제 kernel-images 컨테이너를 띄워 CDP 연결·파일 쓰기·종료. 컴퓨터 A 에서 컴퓨터 B 의 9222 에 닿지 않음, 컴퓨터에서 `169.254.169.254`·`100.x`·사설 대역에 닿지 않음. arm64 이미지라 `ubuntu-24.04-arm` 러너 | 수동 실행 워크플로(10분 한도 밖) |
| 실제 모델 | 실제 Anthropic 으로 「데이트 코스 조사」 한 건 돌려 단계·결과 md 확인 | 손으로, 배포 전 |
| 기기 | 폰에 APK 를 깔아 초대 코드·Google·Kakao 버튼을 실제로 눌러 로그인(`/login/{google\|kakao}?next=` 경로 확인)·로그아웃 뒤 재로그인·FCM 알림까지 | 손으로, 배포 뒤 |

- 시험 하나마다 시간 한도를 건다. 고정 sleep 대신 사건(이벤트·상태)을 기다린다.
- 실제 LLM·실제 외부 OIDC·FCM 은 PR 검사에서 부르지 않는다.

## 13. 범위 밖(뒤 조각)

- 온보딩: 대기열, 초대 딥링크, 목소리 고르기, 주소록 연결, 맡길 일 추천 카드, 연결 앱 카드
- 탭: 둘러보기, 연락처, 나의 피클(사용량 한도·티켓·공개 범위·권한 설정·계정 보호·알림·화면 설정·위젯·언어·고객 지원), 메뉴(탭 순서·미니앱 만들기·추가 대화), 피클 프로필(한 일·예약한 작업·함께한 추억)
- 보관함의 미디어 내용, 문서·대시보드 「만들기」
- 능동형(예약·정시 작업, 안부·아침 준비), 진행형 알림
- 피클끼리 대화, 정보 공개 범위 필터, 회신 카드·선택 버튼
- 비밀 보관(credential-enclave, 앱 기기 키·위임 흐름, MinIO Object Lock 사용 기록), 결제 수단
- 전화 대행(스텁)과 목소리·음성 대화
- 자율 수준의 동작 반영(허락 요청 UI)
- 일일 사용량 한도·티켓
- 서버 주도 UI 의 JS 샌드박스(QuickJS) 실행, 미니앱
- 인증서 고정, 서명 환경 문서, Play 스토어·Play Integrity
- 모델 공급사 추가, 스테이징 환경
- 작업 취소, 작업 재시도 화면

## 14. 확정한 기본값

결정 목록에 없던 곳에 피클클론이 정한 값이다.

- Android `applicationId` 는 릴리스에서 Actions 비밀 `PICKLE_APPLICATION_ID` 로 넣는다(저장소 기본값 `app.pickleclone.android`).
- 서버는 Fastify, pnpm 워크스페이스, WebSocket 은 `ws`.
- 컴퓨터 이미지는 `computer-image/` 로 구운 것을 다이제스트로 고정한다(`COMPUTER_IMAGE` 기본값).
- 「유휴 5분」: 작업이 끝나면 바로 내리고, 단계가 5분 없으면 멈춘 것으로 보고 실패 처리한다.
- 검색은 `browser_open` 으로 Naver 검색 URL 을 열고, 단계 label 을 검색 문구로 바꾼다.
- 진행형 알림은 뒤 조각이다.
- 하단 탭은 피클과 같이 5개 자리를 두고, 채팅·보관함만 기능이 있다.
- `file_write` 도구를 결정 목록의 도구 5종에 더한다(컨테이너 `/fs` API).
- 초대 코드는 관리 스크립트로 발급한다. 10자 이상 무작위, 한 사람이 한 번, 만료 없음.
- 액세스·갱신 토큰·초대 토큰 수명은 구현 때 보수적인 값으로 정해 `.env` 키로 둔다(티켓은 5분).
- 작업 상한(최대 단계 수·최대 시간·`queued` 대기 상한)과 실패 문구는 구현 때 정해 `.env` 로 둔다. 재시도는 하지 않는다(`attempts=1`).
- Haiku 는 첫 조각에서 작업 카드 제목에만 쓴다.
- 알림 권한은 이 기기에서 처음 말을 보낼 때 요청한다.
- 자기소개는 첫 조각에 있는 기능만 말한다(§2).
- 결과 md·사용자 볼륨은 첫 조각에 삭제·보존 기간을 두지 않는다.
- 약관 본문은 임시 문서로 둔다.
- 한 사용자의 컴퓨터 작업은 동시에 하나(둘째는 대기).

## 15. 열린 질문

3. **Anthropic 연결 방식**: 두 방식(워크로드 신원 연동·API 키)을 모두 구현했고 `.env` 에 어느 칸이 있느냐로 고른다(§11). 운영에서 쓸 방식과 규칙·서비스 계정 발급은 바깥 몫이다.
