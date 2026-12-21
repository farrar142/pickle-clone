# 첫 조각 명세 — 초대 코드에서 작업 카드·결과 md 까지

목표는 「최대한 똑같고 빠르게」 피클을 따라 만드는 것이다. 화면 문구·흐름은 `captures/phone/feature-map.md` 관찰(로컬 전용)을, 기술 구조는 `docs/research/pickle-architecture.md` 를 따른다. 결정 목록에 없는 곳은 「열린 질문」에 모았다.

## 1. 사용자 이야기

1. 초대받은 사용자가 Android 앱에서 초대 코드를 입력한다.
2. Sandcorp-Auth(Google·Kakao)로 로그인한다. 로그인은 서버가 중개하고, 앱은 일회용 티켓으로 세션을 받는다.
3. 약관에 동의하고 이름·생년월일을 입력한다.
4. 피클 이름을 짓는다.
5. 「○○를 세팅하는 중이에요」 화면 뒤에 채팅 첫 화면이 열리고, 피클이 자기소개를 하며 자율 수준 3택을 묻는다. 고른 값은 저장만 한다.
6. 채팅으로 일을 맡긴다(예: 「이번 주말 서울 실내 데이트 코스 3개 조사해서 보관함에 문서로 정리해줘」).
7. 채팅 안에 작업 카드가 생기고, 현재 단계 한 줄과 경과 시간이 실시간으로 바뀐다. 그동안 다른 얘기를 해도 된다.
8. 작업이 끝나면 채팅에 요약과 파일 카드(MD)가 오고, 카드를 누르면 렌더된 문서가 시트로 열린다.
9. 보관함 > 아티팩트 탭에 결과 md 가 쌓이고, 목록에서도 md 보기로 열 수 있다.
10. 앱이 꺼져 있으면 작업이 끝났을 때 푸시 알림(FCM)이 온다. 알림을 누르면 앱이 열려 해당 채팅으로 간다.
11. 사용자는 GitHub Release 의 서명된 APK 를 폰에 직접 설치해 쓴다.

## 2. 화면 흐름

```mermaid
flowchart LR
  A[초대 코드] --> B[Sandcorp-Auth 로그인<br/>Custom Tabs]
  B --> C[약관]
  C --> D[이름·생년월일]
  D --> E[피클 이름]
  E --> F[세팅 중]
  F --> G[채팅<br/>자기소개 + 자율 수준 3택]
  G --> H[채팅<br/>일 맡김]
  H --> I[작업 카드<br/>단계 실시간]
  I --> J[결과 요약 + 파일 카드]
  J --> K[md 보기 시트]
  L[보관함 > 아티팩트] --> K
```

하단 탭은 채팅·보관함 둘만 연다. 둘러보기·연락처·나의 피클은 뒤 조각이다(§13).

### 화면별 문구

| 화면 | 내용 |
|---|---|
| 초대 코드 | 코드 입력 칸과 확인 버튼. 틀린 코드·이미 쓴 코드는 오류 문구 |
| 로그인 | Custom Tabs 로 Sandcorp-Auth 를 연다. 끝나면 App Link 로 앱에 돌아온다 |
| 약관 | 약관 본문과 동의 체크, 다음 |
| 이름·생년월일 | 이름, 생년월일 입력 |
| 피클 이름 | 피클 이름 입력 |
| 세팅 중 | 「{피클 이름}를 세팅하는 중이에요」 한 줄과 진행 표시. 서버가 준비를 마치면(`pickle.ready`) 채팅으로 넘어간다 |
| 채팅 첫 화면 | 피클 자기소개 말풍선들, 자율 수준 3택 카드 |
| 채팅 | 피클 이름 아래 상태 줄(「생각 중...」 → 「웹 둘러보는 중」 → 「입력 중…」), 말풍선, 작업 카드, 파일 카드, 하단 입력창 |
| 작업 카드 | 제목(이모지+제목), 현재 단계 한 줄 + 경과 시간(· 0:23), 「그동안 다른 얘기 하셔도 돼요」. 끝나면 「완료 · 방금」 |
| md 보기 시트 | 렌더된 문서, 닫기 |
| 보관함 | 「아티팩트」 목록(파일 카드). 비었을 때 「아직 생성한 문서가 없어요」 |

자율 수준 3택 문구(관찰 캡처 04):

- 매번 허락 받기: 부탁하신 일만 하고, 모든 작업 전에 먼저 허락을 받을게요.
- 되돌리기 힘든 일만 허락 받기: 메일 확인 정도는 알아서 하고, 전화나 결제는 먼저 허락을 받을게요.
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
    npm[NPMplus<br/>pickle.sandcorp.co.kr]
    subgraph compose[docker compose pickle-clone]
      api[api<br/>HTTP + WebSocket]
      worker[worker<br/>BullMQ 작업자 · Vercel AI SDK 루프]
      pg[(Postgres)]
      rd[(Redis<br/>BullMQ · pub/sub)]
      minio[(MinIO)]
    end
    comp[피클 컴퓨터<br/>kernel-images 컨테이너<br/>작업마다 · /workspace 볼륨]
  end

  fcm[FCM]
  auth[Sandcorp-Auth<br/>auth.sandcorp.co.kr]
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
  worker -- Playwright connectOverCDP 9222 --> comp
  worker -- 컨테이너 생성·삭제 --> comp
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
  participant A as Sandcorp-Auth
  App->>S: POST /v1/invites/check {code}
  S-->>App: {inviteToken}
  App->>CT: GET /auth/start?invite_token&provider
  CT->>S: /auth/start
  S-->>CT: 302 → auth 인가 엔드포인트 (state·PKCE·nonce 서버 보관)
  CT->>A: 로그인(Google·Kakao)
  A-->>CT: 302 → /auth/callback?code&state
  CT->>S: /auth/callback
  S->>A: 코드 교환(client_secret)
  A-->>S: id_token (EdDSA)
  Note over S: jose 로 JWKS 검증, 사용자 조회·생성, 초대 코드 소모
  S-->>CT: 302 → https://pickle.sandcorp.co.kr/app/ticket?t=티켓 (App Link)
  CT-->>App: App Link 로 앱 열림
  App->>S: POST /v1/auth/ticket/redeem {ticket, device}
  S-->>App: {accessToken, refreshToken, user}
```

### 작업 실행 순서

```mermaid
sequenceDiagram
  participant App as 앱
  participant API as api
  participant Q as BullMQ
  participant W as worker
  participant K as kernel-images 컨테이너
  participant L as Anthropic
  participant M as MinIO
  App->>API: WS message.send {clientId, text}
  API->>API: messages·tasks 저장, events 기록
  API->>Q: add(task)
  API-->>App: message.created(사용자 말풍선), status.changed
  Q->>W: 작업 꺼냄
  W->>K: 컨테이너 생성 (/workspace 볼륨, mem_limit 1.5g)
  W->>K: connectOverCDP 9222
  loop 에이전트 루프(Vercel AI SDK)
    W->>L: 메시지 + 도구
    L-->>W: 도구 호출
    W->>K: Playwright 동작 / 파일 쓰기
    W->>API: task_steps 저장, events 기록, Redis publish
    API-->>App: card.patch (단계 추가)
  end
  W->>K: 결과 md 읽기
  W->>M: putObject
  W->>API: artifacts 저장, events: message.created(요약 + 파일 카드)
  W->>K: 컨테이너 삭제
  API-->>App: WS 이벤트 (연결 없으면 FCM)
```

## 4. 저장소 구조

단일 저장소(`farrar142/pickle-clone`) 모노레포.

```
pickle-clone/
├── server/                      # TypeScript (Node.js)
│   ├── apps/
│   │   ├── api/                 # HTTP·WebSocket 서버, 인증 중개, 이벤트 송신
│   │   └── worker/              # BullMQ 작업자, 에이전트 루프, 컴퓨터 수명
│   ├── packages/
│   │   ├── db/                  # Drizzle 스키마·마이그레이션
│   │   ├── protocol/            # API·WS 이벤트 타입, 서버 주도 UI 스키마에서 생성한 타입
│   │   ├── agent/               # 도구 정의, 단계 기록, 모델 라우터
│   │   ├── computer/            # kernel-images 컨테이너 수명, CDP 연결
│   │   └── bundles/             # 서버 번들 원본(작업 카드 등)
│   └── Dockerfile               # api·worker 공용 이미지
├── android/                     # Kotlin, Jetpack Compose
│   ├── app/                     # 뼈대: 로그인·온보딩·채팅·보관함·탭
│   ├── protocol/                # 서버 와이어 타입(kotlinx.serialization), OkHttp WebSocket 클라이언트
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

- 앱 패키지는 피클 앱의 `app · protocol · storage · interpreter(bundle·binding·expression·vocabulary)` 갈래(조사 §4.2)를 따른다.
- `schema/` 가 서버·앱의 공통 계약이다. 서버는 이 스키마로 번들을 만들 때 검증하고, 앱은 같은 `fixtures/` 로 해석기를 시험한다.

## 5. 서버 API

기본 주소 `https://pickle.sandcorp.co.kr`. JSON, UTF-8. 인증이 필요한 요청은 `Authorization: Bearer <accessToken>`. 오류는 `{ "error": { "code": "...", "message": "..." } }` 꼴.

### 인증·온보딩

| 메서드·경로 | 요청 | 응답 | 비고 |
|---|---|---|---|
| `POST /v1/invites/check` | `{code}` | `{inviteToken}` | 서버가 발급한 코드인지·안 쓴 코드인지 확인. 토큰은 일회성, 짧은 수명 |
| `GET /auth/start` | 쿼리 `invite_token`, `provider`(`google`\|`kakao`) | 302 | Sandcorp-Auth 인가 엔드포인트로. state·PKCE·nonce 는 서버가 보관 |
| `GET /auth/callback` | 쿼리 `code`, `state` | 302 | 코드 교환, id_token 검증, 사용자 조회·생성, 초대 코드 소모, App Link 로 티켓 전달 |
| `POST /v1/auth/ticket/redeem` | `{ticket, device:{id, model, appVersion}}` | `{accessToken, refreshToken, user}` | 티켓은 일회용·단기 |
| `POST /v1/auth/refresh` | `{refreshToken}` | `{accessToken, refreshToken}` | 갱신 토큰 회전 |
| `POST /v1/auth/logout` | — | 204 | 이 기기 세션 폐기 |
| `GET /v1/me` | — | `{user, pickle, onboardingStep}` | 앱이 시작할 때 어느 단계인지 안다 |
| `POST /v1/onboarding/terms` | `{termsVersion}` | `{onboardingStep}` | |
| `POST /v1/onboarding/profile` | `{name, birthDate}` | `{onboardingStep}` | |
| `POST /v1/onboarding/pickle-name` | `{name}` | `{onboardingStep}` | 피클 레코드를 만들고 세팅을 시작 |
| `PUT /v1/pickle/autonomy` | `{level}` | 204 | `level`: `ask_always`\|`ask_irreversible`\|`ask_when_needed`. 저장만 |

### 채팅·작업·보관함

| 메서드·경로 | 응답 | 비고 |
|---|---|---|
| `GET /v1/messages?before=<id>&limit=<n>` | `{messages:[…]}` | 과거 말풍선·카드 참조. 실시간은 WebSocket |
| `GET /v1/cards/{cardId}` | `{bundleRef, state}` | 카드의 번들 참조와 현재 상태 |
| `GET /v1/bundles/{name}` | 번들 JSON | `ETag`·`If-None-Match`. 이름에 버전 포함(`task-card@1`) |
| `GET /v1/artifacts?cursor=<c>` | `{items:[…], next}` | 보관함 목록(최신 순) |
| `GET /v1/artifacts/{id}` | 메타 | |
| `GET /v1/artifacts/{id}/render` | HTML | md 를 서버에서 HTML 로 변환·정화한 문서(격리 WebView 용) |
| `GET /v1/artifacts/{id}/download` | 원본 md | 첨부 응답 |
| `POST /v1/devices/push-token` | `{fcmToken}` → 204 | 기기별 FCM 토큰 등록·갱신 |
| `GET /healthz` | 200 | 컴포즈 헬스체크 |

## 6. WebSocket

`GET /v1/ws?after=<마지막 이벤트 번호>` 업그레이드. 인증은 `Authorization` 헤더. OkHttp `pingInterval` 로 연결을 유지한다. 한 연결에 채팅·작업 단계·카드 갱신이 모두 흐른다.

### 봉투

```json
{ "id": 1042, "type": "card.patch", "ts": "2026-12-21T04:00:00Z", "payload": { } }
```

- 서버 → 앱 이벤트는 사용자별로 `id` 가 증가하는 번호를 가진다(`events` 표). 재접속 때 `after` 보다 큰 이벤트를 순서대로 다시 보내고 실시간으로 이어간다.
- 앱 → 서버 메시지는 `id` 가 없고 `clientId` 로 중복을 막는다.

### 앱 → 서버

| type | payload | 설명 |
|---|---|---|
| `message.send` | `{clientId, text}` | 채팅 전송 |
| `choice.select` | `{messageId, choiceId}` | 자율 수준 3택 같은 선택 카드 응답 |

### 서버 → 앱

| type | payload | 설명 |
|---|---|---|
| `hello` | `{lastEventId}` | 연결 직후. 앱이 따라잡을 상한 |
| `message.created` | `{message}` | 말풍선(사용자·피클). `message.kind`: `text`\|`card`\|`file`\|`choice` |
| `message.ack` | `{clientId, messageId}` | 전송 확인 |
| `status.changed` | `{text\|null}` | 피클 이름 아래 상태 줄(「생각 중...」 등). 없으면 `null` |
| `pickle.ready` | `{}` | 세팅 끝 |
| `card.created` | `{cardId, messageId, bundleRef, state}` | 작업 카드 생성(말풍선 자리에 붙음) |
| `card.patch` | `{cardId, ops:[…]}` | 카드 상태에 RFC 6902 JSON Patch 적용 |
| `artifact.created` | `{artifact}` | 보관함에 파일 추가 |

작업 단계는 카드 상태의 `steps` 배열에 `add` 연산으로 붙고, 현재 단계 줄·상태·완료 시각도 `replace` 연산으로 바뀐다. 단계 자체는 `task_steps` 에도 남는다(§9).

## 7. 데이터베이스 개요(Postgres, Drizzle)

| 표 | 주요 열 | 설명 |
|---|---|---|
| `users` | id, name, birth_date, terms_version, terms_agreed_at, onboarding_step, created_at | 사용자 |
| `auth_identities` | id, user_id, provider, subject, email | Sandcorp-Auth `sub` 와 연결 |
| `invites` | id, code_hash, created_by, used_by, used_at, created_at | 초대 코드 |
| `auth_flows` | state, nonce, code_verifier, invite_id, expires_at | 로그인 진행 중 값 |
| `auth_tickets` | id, user_id, expires_at, used_at | App Link 일회용 티켓 |
| `devices` | id, user_id, model, app_version, fcm_token, last_seen_at | 기기 |
| `sessions` | id, user_id, device_id, refresh_hash, expires_at, revoked_at | 앱 세션 |
| `pickles` | id, user_id, name, autonomy, ready_at | 사용자당 피클 하나 |
| `messages` | id, user_id, role(`user`\|`pickle`), kind, body(json), created_at | 채팅 말풍선 |
| `tasks` | id, user_id, message_id, title, status, error_code, queued_at, started_at, finished_at | 작업 |
| `task_steps` | id, task_id, seq, tool, label, input(json), output_ref, started_at, ended_at | 단계 기록 |
| `cards` | id, task_id, message_id, bundle_ref, state(json) | 작업 카드(서버 번들 + 상태) |
| `artifacts` | id, user_id, task_id, name, mime, size, object_key, created_at | 보관함 파일(MinIO 객체 참조) |
| `events` | id(bigserial), user_id, type, payload(json), created_at | WebSocket 재생용 이벤트 기록 |

MinIO 객체 키는 `users/{userId}/tasks/{taskId}/{파일명}`. 사용자별 Docker 볼륨 이름은 `pickle-ws-{userId}`.

## 8. 작업 상태 기계

```mermaid
stateDiagram-v2
  [*] --> queued: message.send
  queued --> provisioning: 작업자가 꺼냄(동시 2개)
  provisioning --> running: 컨테이너·CDP 준비
  provisioning --> failed: 컨테이너 실패
  running --> succeeded: 결과 md 보관
  running --> failed: 모델·브라우저 오류·상한 초과
  succeeded --> [*]
  failed --> [*]
```

- 동시 실행은 2개. 넘치면 `queued` 로 BullMQ 에서 기다린다.
- 컨테이너는 작업이 끝나거나(성공·실패), 단계가 5분 동안 없을 때(유휴) 내린다.
- 카드 문구: `queued`·`provisioning` 은 「준비하는 중」, `running` 은 현재 단계 줄, `succeeded` 는 「완료 · 방금」, `failed` 는 「실패」.
- 작업 카드는 에이전트가 처음 도구를 부를 때 채팅 안에 생긴다. 도구 없이 답할 수 있는 말은 말풍선으로만 답한다(관찰: 긴 작업만 카드로 승격).

## 9. 에이전트

### 루프

Vercel AI SDK 의 도구 루프를 BullMQ 작업자가 돌린다. 작업자 하나당 작업 하나. 모델 라우터 계층을 두고 Anthropic 으로 시작한다. 주 에이전트·브라우저는 Sonnet, 가벼운 일은 Haiku. 공급사 추가는 나중에 설정으로 한다.

시스템 프롬프트 요지: 사용자 대신 일하는 피클이다, 결과는 `/workspace/tasks/{taskId}/` 아래 md 로 쓴다, 예약·결제는 하지 않는다(첫 조각엔 해당 도구가 없다), 입력 언어를 따라 답한다.

### 도구

브라우저는 kernel-images 컨테이너의 CDP(9222)에 Playwright `connectOverCDP` 로 붙는다.

| 도구 | 입력 | 하는 일 |
|---|---|---|
| `browser_open` | `url` | 페이지를 연다 |
| `browser_click` | `target`(접근성 트리의 참조) | 클릭 |
| `browser_type` | `target`, `text`, `submit?` | 입력 |
| `browser_read` | `scope?` | 페이지의 접근성 트리를 읽는다 |
| `browser_screenshot` | — | 스크린샷(모델에 이미지로 돌려줌) |
| `file_write` | `path`, `content` | 컨테이너 `/workspace` 에 파일을 쓴다(결과 md) |

`file_write` 는 결정 목록의 도구 5종에 없지만 결과 md 를 쓰려면 필요해서 넣었다(열린 질문 6).

### 단계 기록 꼴

도구 호출마다 `task_steps` 한 줄을 쓰고 카드에 보낸다.

```json
{
  "seq": 7,
  "tool": "browser_open",
  "label": "popga.co.kr를 읽었어요",
  "input": { "url": "https://popga.co.kr/..." },
  "startedAt": "2026-12-21T04:00:12Z",
  "endedAt": "2026-12-21T04:00:19Z",
  "status": "done"
}
```

- `label` 은 카드의 현재 단계 줄에 그대로 나온다. 관찰한 틀: 열기·읽기는 「{사이트}를 읽었어요」, 검색은 「“{검색어}”을 검색했어요」, 파일 쓰기는 「`{파일명}` 파일을 썼어요」, 그 밖의 도구 단계는 영어 문장.
- 스크린샷·접근성 트리 원문은 MinIO 에 두고 `output_ref` 로 가리킨다(DB 에 큰 값을 넣지 않는다).

### 피클 컴퓨터

- 작업마다 `onkernel/kernel-images` 컨테이너(브라우저 + `/fs` + `/process`)를 띄운다. arm64 이미지.
- `/workspace` 는 사용자별 Docker 볼륨을 붙인다. 작업 폴더는 `/workspace/tasks/{taskId}/`.
- 작업이 끝나면 결과 md 를 컨테이너에서 읽어 MinIO 로 복사하고 `artifacts` 에 한 줄을 쓴다.
- 컨테이너는 전용 Docker 네트워크에만 붙고 호스트 포트를 열지 않는다. 작업자가 컨테이너 주소로 CDP·API 에 붙는다.
- 컨테이너 한 개의 `mem_limit` 은 1.5g. 동시 2개.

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
      { "type": "Row", "children": [
        { "type": "Text", "text": "{{ state.title }}", "style": "title" },
        { "type": "Text", "text": "{{ state.status == 'running' ? '· ' + fmtElapsed(state.startedAt, now) : '' }}", "style": "caption" }
      ]},
      { "type": "Text", "text": "{{ state.currentLabel }}", "visible": "state.status == 'running'" },
      { "type": "Text", "text": "그동안 다른 얘기 하셔도 돼요", "style": "caption", "visible": "state.status == 'running'" },
      { "type": "Text", "text": "완료 · {{ fmtAgo(state.finishedAt, now) }}", "visible": "state.status == 'succeeded'" }
    ]
  }
}
```

- 번들은 틀이고 데이터는 상태(`state`)다. 번들은 앱이 `ETag` 로 캐시하고, 카드 상태는 `card.created`·`card.patch` 로 바뀐다.
- 앱은 모르는 `schema` 번호나 모르는 `type` 을 만나면 그 노드를 그리지 않고 건너뛴다(`fallback` 노드가 있으면 그것을 그린다).

### 바인딩과 식

- 바인딩: 문자열 안의 `{{ 식 }}` 은 값으로 치환된다. 속성 값이 문자열 전체가 `{{ … }}` 이면 문자열이 아닌 원래 타입을 유지한다.
- 노드 속성:
  - `visible` — 식이 참일 때만 그린다.
  - `forEach`/`as` — 배열을 돌며 `children` 을 반복한다.
- 범위(scope): `state`(카드 상태), `now`(현재 시각, 초 단위로 다시 계산), `item`·`index`(`forEach` 안).
- 식 어휘(v1):

| 종류 | 항목 |
|---|---|
| 값 | 문자열, 숫자, `true`·`false`·`null`, 경로(`state.steps[0].label`) |
| 연산 | `== != < <= > >=`, `&& \|\| !`, `+`(문자열 이음·덧셈), `? :` |
| 함수 | `count(array)`, `last(array)`, `fmtElapsed(from, to)`(`0:23`), `fmtAgo(time, now)`(「방금」「3분 전」), `fmtBytes(n)` |

- 부작용·반복·사용자 정의 함수는 없다. 식은 서버가 번들을 낼 때 문법 검사를 하고, 앱은 같은 문법을 해석한다.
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

서버가 md 를 HTML 로 바꾸고 정화한다. 앱은 격리 WebView 에서 이 HTML 만 연다. JS 를 끄고, 네트워크 요청을 막고, 링크는 Custom Tabs 로 연다. 시트에는 닫기 버튼.

## 11. 운영

### compose 구성(`docker-compose.prod.yml`)

| 서비스 | 이미지 | mem_limit | 비고 |
|---|---|---|---|
| `api` | `${APP_IMAGE}` command `api` | 512m | `127.0.0.1:18420:8080` 하나만 바깥에 연다 |
| `worker` | `${APP_IMAGE}` command `worker` | 768m | 컴퓨터(브라우저 컨테이너) 생성·삭제 권한이 필요하다(열린 질문 4) |
| `db` | Postgres | 512m | 볼륨 `pgdata` |
| `redis` | Redis | 256m | BullMQ·pub/sub. 볼륨 `redisdata` |
| `minio` | MinIO | 512m | 볼륨 `miniodata`. 바깥에 열지 않는다 |
| (작업마다) 컴퓨터 | `onkernel/kernel-images` | 1.5g | 동시 2개 = 3g. 작업자가 만들고 지운다. 목록 밖 |

- 바깥에 열리는 것은 `127.0.0.1:18420` 하나다. 0.0.0.0 에 바인드하지 않는다. NPMplus 가 `pickle.sandcorp.co.kr` 을 여기로 보낸다.
- 이미지는 GitHub Actions 가 arm64(와 amd64)로 구워 `ghcr.io/farrar142/pickle-clone` 으로 올린다. oracle 에서는 빌드하지 않고 받아서 띄우기만 한다.
- kernel-images 이미지도 배포 스크립트가 미리 받아 둔다(작업 시작 때 받지 않는다).
- 배포 순서(`deploy/deploy.sh`): `pull` → `db`·`redis`·`minio` 올림 → 마이그레이션 → `api`·`worker` 교체 → 헬스. 종료 코드 규약은 sandcorp-ax 와 같다(1 교체 전 실패, 2 교체 중·뒤 실패).

### `.env.example` 키 이름(값 없음)

```
# 앱
APP_IMAGE=
PUBLIC_BASE_URL=
API_BIND_PORT=18420

# 로그인
PICKLE_AUTH_ISSUER=
PICKLE_AUTH_CLIENT_ID=
PICKLE_AUTH_CLIENT_SECRET=
PICKLE_AUTH_REDIRECT_URI=
SESSION_JWT_SECRET=

# DB·큐·저장소
DB_USER=
DB_PASSWORD=
DB_NAME=
REDIS_URL=
MINIO_ROOT_USER=
MINIO_ROOT_PASSWORD=
MINIO_BUCKET=

# 에이전트
ANTHROPIC_API_KEY=
MODEL_MAIN=
MODEL_LIGHT=
COMPUTER_IMAGE=
COMPUTER_MEM_LIMIT=1536m
COMPUTER_MAX_CONCURRENT=2
COMPUTER_IDLE_SECONDS=300

# 푸시
FCM_SERVICE_ACCOUNT_JSON=
```

`ANTHROPIC_API_KEY` 는 대장이 대표에게 묻는 중인 「워크로드 신원 연동 대 API 키」 결정에 따라 바뀔 수 있다(열린 질문 3).

### CI/CD 파일

| 파일 | 내용 |
|---|---|
| `.github/workflows/pr-check.yml` | PR(→main) 검사 10분 안. 문서만 바뀌면 건너뜀. 서버 린트·타입·시험, 앱 린트·JVM 시험, 공개 저장소 검사 |
| `.github/workflows/release.yml` | main push → 검사 ∥ 이미지(amd64·arm64 `ubuntu-24.04-arm` 나란히 → 한 태그로 묶기) ∥ APK 서명·GitHub Release → production 승격(fast-forward) |
| `scripts/ci/*.sh` | `changed.sh`(바뀐 부분 판단) · `image_inputs.sh`(같은 입력 이미지 재사용) · `promote.sh` · `check_public.sh` 등 sandcorp-ax 에서 가져와 맞춘다 |
| `server/Dockerfile` | api·worker 공용 이미지(arm64 포함) |
| `docker-compose.prod.yml` | §11 표 |
| `compose.yaml` | 로컬 개발용 Postgres·Redis·MinIO |
| `Jenkinsfile` | production 브랜치 push 로만 돈다. `sandcorpDeploy` 로 `deploy/deploy.sh` 호출 |
| `deploy/deploy.sh` | 이미지 받기·마이그레이션·교체·헬스 |
| `.env.example` | 위 키 이름 |

우리 쪽 몫은 위 파일들이고, Jenkins 잡·웹훅·ruleset·운영 `.env`(`env-set.sh`)는 대장 몫이다. 스테이징은 두지 않는다(필요하면 oracle-tokyo, `pickle-staging.sandcorp.co.kr`).

### 푸시(FCM)

작업이 끝났을 때 사용자의 WebSocket 연결이 없으면 FCM 으로 「작업 끝」 알림을 보낸다. 알림에 작업 제목과 결과 한 줄. 누르면 앱이 열려 해당 채팅으로 간다. 첫 조각의 푸시는 이것 하나다.

### 앱 배포

`release.yml` 이 서명된 APK 를 GitHub Release 에 올린다. 폰에는 직접 설치한다. Play 스토어·Play Integrity·인증서 고정은 뒤로 한다.

## 12. 시험 방침

| 층 | 무엇을 | 어디서 |
|---|---|---|
| 단위(서버, vitest) | 식 해석기, 번들 스키마 검증, 작업 상태 기계, 이벤트 번호·재생 따라잡기, 단계 `label` 만들기, 초대 코드·티켓 만료·소모 | PR 검사 |
| 통합(서버) | 실제 Postgres·Redis·MinIO(서비스 컨테이너)에 대해: 로그인 중개(가짜 인가 서버), WebSocket 재접속·재생, BullMQ 동시 2개와 대기, 결과 md → MinIO·`artifacts` | PR 검사 |
| 에이전트 루프 | AI SDK 의 목(mock) 모델로 도구 호출 순서를 고정해, 단계 기록·카드 갱신·실패 경로·유휴 종료를 확인. 도구는 CI 에서 띄운 평범한 Chromium 에 CDP 로 붙고, 페이지는 로컬 고정 사이트 | PR 검사 |
| 앱 단위(JVM) | 번들 파싱, 식, 바인딩, 어휘 해석을 `schema/fixtures/` 로 시험. 서버가 같은 fixtures 를 검증 | PR 검사 |
| 앱 화면 | 작업 카드·파일 카드·채팅의 Compose UI 시험(Robolectric 류) | PR 검사 |
| 계약 | `schema/` 의 스키마·fixtures 가 서버 타입·앱 타입과 어긋나지 않는지 | PR 검사 |
| 컴퓨터 스모크 | 실제 kernel-images 컨테이너를 띄워 CDP 연결·파일 쓰기·종료를 확인 | 수동 실행 워크플로(10분 한도 밖) |
| 실제 모델 | 실제 Anthropic 으로 「데이트 코스 조사」 한 건 돌려 단계·결과 md 확인 | 손으로, 배포 전 |
| 기기 | 폰에 APK 를 깔아 초대 코드부터 FCM 알림까지 | 손으로, 배포 뒤 |

- 시험 하나마다 시간 한도를 건다. 고정 sleep 대신 사건(이벤트·상태)을 기다린다.
- 실제 LLM·실제 Sandcorp-Auth·FCM 은 PR 검사에서 부르지 않는다.

## 13. 범위 밖(뒤 조각)

- 온보딩: 대기열, 초대 딥링크, 목소리 고르기, 주소록 연결, 맡길 일 추천 카드, 연결 앱 카드
- 탭: 둘러보기, 연락처, 나의 피클(사용량 한도·티켓·공개 범위·권한 설정·계정 보호·알림·화면 설정·위젯·언어·고객 지원), 메뉴(탭 순서·미니앱 만들기·추가 대화), 피클 프로필(한 일·예약한 작업·함께한 추억)
- 보관함의 미디어 탭, 문서·대시보드 「만들기」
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

## 14. 열린 질문

결정 목록에 없어서 명세가 정하지 못했거나, 명세가 기본값을 가정한 곳이다. 구현 전에 답이 필요한 것을 앞에 둔다.

**구현 전에 답이 필요하다**

1. **앱 식별자**: Android `applicationId`, App Link 검증용 `assetlinks.json` 에 쓸 서명 인증서 지문. 서명 키스토어를 누가 만들고 어디에 보관하나(GitHub Secrets 로 대장에게 받는지).
2. **Firebase 프로젝트**: FCM 을 쓸 Firebase 프로젝트·서비스 계정 키를 누가 만들고 `FCM_SERVICE_ACCOUNT_JSON` 을 어떻게 주나.
3. **Anthropic 연결 방식**: 워크로드 신원 연동 대 API 키(대장이 대표에게 묻는 중). 답에 따라 `.env.example` 의 `ANTHROPIC_API_KEY` 가 바뀐다.
4. **작업자의 컨테이너 생성 권한**: 작업자가 kernel-images 컨테이너를 만들려면 Docker 엔진 API 가 필요하다. 호스트 `docker.sock` 을 작업자에 마운트하면 사실상 호스트 권한이다. 소켓 프록시(허용 호출 제한) 같은 방식을 쓸지, oracle 호스트 규칙상 가능한지 대장과 정해야 한다.
5. **kernel-images 판**: 쓸 이미지 태그·다이제스트, 컨테이너 실행 옵션(공유 메모리 크기·권한), 라이브 뷰 포트 노출 여부(첫 조각은 안 씀으로 가정).

**명세가 가정한 것(뒤집으면 영향이 작다)**

6. **`file_write` 도구**: 결정 목록의 도구는 열기·클릭·입력·읽기·스크린샷이다. 결과 md 를 쓰는 도구가 필요해 하나 더했다. 컨테이너 `/fs` API 를 쓰는 것으로 가정한다.
7. **작업 카드 승격 규칙**: 에이전트가 처음 도구를 부를 때 카드가 생긴다고 가정했다(관찰: 긴 작업만 카드). 도구 없이 끝나는 답은 말풍선만.
8. **초대 코드 발급**: 서버가 발급한다는 결정만 있다. 발급 수단(관리 스크립트인지 API 인지), 코드 하나당 한 사람인지, 만료가 있는지를 정하지 않았다. 명세는 「관리 스크립트로 발급, 한 사람이 한 번, 만료 없음」으로 가정한다.
9. **재로그인 경로**: 이미 가입한 사람이 새 기기에서 로그인할 때 초대 코드를 다시 입력하는지. 가정: 로그인 화면에 「이미 가입했어요」 경로를 두고, 가입 안 된 계정이면 초대 코드를 요구한다.
10. **세션 토큰 값**: 액세스 토큰·갱신 토큰 수명, 티켓 수명 등. 구현 때 보수적인 값으로 정하고 `.env` 로 뺀다.
11. **작업 상한**: 한 작업의 최대 단계 수·최대 시간·BullMQ 재시도 횟수·실패 때 사용자에게 보이는 문구.
12. **Haiku 의 첫 조각 용도**: 가벼운 일에 Haiku 를 쓴다고 했다. 첫 조각에서는 작업 제목(이모지+제목)과 완료 요약에 쓰는 것으로 가정한다.
13. **진행형 알림**: 결정은 「FCM(첫 조각은 작업 끝 알림만)+진행형 알림」이다. 첫 조각 범위 설명엔 작업 끝 알림만 있어서 진행형 알림은 뒤 조각으로 보았다.
14. **자기소개 문구**: 관찰된 피클 자기소개엔 전화·결제·캘린더 연결 같은 첫 조각에 없는 기능 언급이 있다. 문구를 그대로 둘지, 첫 조각에 맞게 줄일지.
15. **서버 프레임워크·패키지 매니저**: Node HTTP 프레임워크, 패키지 매니저(pnpm 등), WebSocket 라이브러리. 구현 때 정한다.
16. **보관함 보존·삭제**: 결과 md 와 사용자 볼륨의 보존 기간, 삭제 방법(첫 조각엔 삭제 없음으로 가정).
17. **약관 본문·버전 표기**: 약관 문서를 누가 쓰고 어디에 두나(첫 조각은 임시 문서로 가정).
