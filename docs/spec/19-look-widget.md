# 열아홉째 조각: 피클 모습, 홈 화면 위젯, MCP 서버 직접 추가

상태는 초안이다. 「(우리 값)」은 원본에 없거나 확인하지 못해 여기서 정한 것이다.

## 1. 정한 것

- 만든다: 모습 바꾸기(단색, 자음·모양), 홈 화면 위젯(안드로이드·아이폰), 사용자의 MCP 서버 직접 추가(§4).
- 18번 명세의 「사용자가 주소를 직접 적는 길은 두지 않는다」와 범위 밖의 「사용자가 적는 MCP 주소」는 §4 로 바꾼다.
- 만들지 않는다: 3D 생명체·크리터·3D 월드.
- 구조는 원본을 따르고 그림·색은 우리 디자인이다. 원본 그림은 쓰지 않는다.
- 고르지 않은 사용자의 화면과 그림은 지금 그대로다. 저장된 값이 없는 것(`null`)이 기본 모습이다.
- 문구는 ko·en·ja 를 모두 넣는다.

### 지금 코드

| 있는 것 | 없는 것 |
|---|---|
| `PickleDisc`(`designsystem/States.kt`) 하나가 `drawable/pickle.xml` 을 그린다 | 모습 값, 편집 화면 |
| 채팅 머리의 피클을 누르면 `PickleProfile`(이름·말투·목소리·예약) | 「모습 변경하기」 |
| 말투는 말로 바로 바꾼다(`set_speech_style`), 이름은 `open_screen(pickle)` 카드 | 모습 도구 |
| 연락처의 피클 사용자는 이름 첫 글자 원(`InitialAvatar`) | 상대 피클의 모습 |
| 「나의 피클」의 「준비 중」 문단에 「홈 화면 위젯」(`MY_UPCOMING`) | 위젯 |
| `iosApp` 타깃 하나, 권한 파일은 Release 의 Associated Domains 뿐 | 앱 확장, App Group |

## 2. 모습

### 값

```ts
type PickleLook =
  | { kind: 'plain'; color: LookColor }                                          // 단색, 얼굴 없는 동그라미
  | { kind: 'shape'; shape: LookShape; color: LookColor; material: LookMaterial } // 자음·모양
  | null;                                                                        // 기본(지금의 피클)
```

| 값 | 목록 (우리 값) |
|---|---|
| `LookColor` | `green`(지금 초록), `blue`, `purple`, `pink`, `red`, `orange`, `yellow`, `gray` |
| `LookShape` 자음 | ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ 14개 |
| `LookShape` 모양 | 동글, 물방울, 콩, 구름, 별, 하트, 네모, 꽃 |
| `LookMaterial` | `matte`(민무늬, 기본), `jelly`(젤리), `knit`(뜨개질), `dots`(점박이) |

- 편집 화면의 「모양」 탭은 사용 국가가 US·JP 면 모양, 그 밖에는 자음을 보인다. 서버는 둘 다 받고, 국가를 바꿔도 저장한 모습은 그대로다.
- 이름을 바꿔도 모습은 그대로다.
- 그림은 전부 코드(Compose `Canvas` 의 path·그라데이션·무늬)로 그린다. 그림 파일을 더하지 않는다.

### 편집 화면

- `PickleProfile` 의 그림에 펜 표시를 붙인다. 그림이나 「모습 변경하기」 줄을 누르면 연다.
- 위에 미리보기. 고를 것: 「기본」 / 「단색」(색) / 「자음」 또는 「모양」(탭 「색」·「모양」·「재질」).
- 오른쪽 위 「저장」. 저장하지 않고 뒤로 가면 버린다. 저장에 실패하면 「저장하지 못했어요」를 보이고 고른 것을 둔다.
- `features.pickleLook` 이 없는 서버에서는 펜 표시와 줄이 없다.

### 말로 바꾸기

- 말투처럼 바로 바꾼다. 도구 `set_pickle_look({ look, quote })`, 채팅 차례에만 준다(`agent/lookTools.ts`, 실행은 `core/base/settings.ts`).
- 「모습 파란 동그라미로 바꿔 줘」 → `plain`·`blue`. 말하지 않은 색·재질은 지금 값을 두고, 없으면 `green`·`matte`.
- `quote` 가 사용자의 말에 없으면 거절한다. 무엇으로 바꿀지 없는 말(「모습 바꾸고 싶어」)은 `open_screen(pickle)`. 통화에서도 그 카드다.
- 목록에 없는 것(3D, 동물, 사진)은 못 한다고 말하고 바꾸지 않는다.
- `SCREEN_LABELS.pickle.name` 에 「모습」을 더한다. 말로 하는 흐름의 시험용으로 `dev/devLlmRules.ts` 에 규칙을 더한다.

### 보이는 자리

| 자리 | 코드 | 누구의 모습 |
|---|---|---|
| 채팅 머리 | `designsystem/Structure.kt` `PickleHeader` | 내 것 |
| 프로필 | `ui/proactive/PickleProfile.kt` | 내 것 |
| 통화, 통화 중 전화 화면 | `ui/call/CallScreen.kt`, `PhoneScreen.kt` | 내 것 |
| 빈 화면 | `designsystem/States.kt`(`pickle = true`) | 내 것 |
| 키 설정·옮기기 | `ui/KeySetupScreen.kt`, `KeyTransferScreens.kt` | 내 것 |
| 로그인·온보딩 | `ui/AuthScreens.kt`, `OnboardingScreens.kt` | 기본(로그인 전, 고르기 전) |
| 연락처 목록·상세 | `ui/peer/ContactsTab.kt`, `ContactDetail.kt` | 상대 것 |
| 연락처 추가 확인 | `ui/peer/AddContact.kt` | 상대 것 |
| 위젯 | §3 | 내 것 |

- 내 것은 `LocalPickleLook` 하나를 `PickleDisc` 가 읽는다. 호출하는 자리는 고치지 않는다.
- 상대가 고르지 않았으면 지금의 첫 글자 원이다. 골랐으면 그 모습을 `InitialAvatar` 자리에 같은 크기로 그린다. 「화면 및 디자인」의 사진 크기·숨김은 그대로 따른다.
- 바꾸지 않는 것: 런처 아이콘, 알림 아이콘, 웹 페이지(`/add/`, `/join/`).

### 저장과 동기화

마이그레이션 `0055` 하나: `pickles.look jsonb`(NULL 허용). 옛 줄은 NULL 이다.

| API·프로토콜 | 내용 |
|---|---|
| `GET /v1/me` | `pickle.look` |
| `PUT /v1/pickle/look` `{ look }` | 목록 밖 값·모르는 키는 400, 가입 전은 409 |
| `GET /v1/features` | `pickleLook: true` |
| 이벤트 `pickle.look` `{ look }` | 내 모든 기기 |
| 이벤트 `contacts.changed`(있는 것) | 나를 연락처에 둔 사람에게. 다시 받아 새 모습을 보인다 |
| `ContactDto`, `ContactLookupResponse` | `look`. 지금 이름이 보이는 사람에게만 간다. 차단·삭제 사용자는 `null` |

- 화면과 말 두 길 모두 같은 저장 함수(저장 + 이벤트 둘)를 쓴다.
- 앱은 마지막 모습을 `readyPickleName` 처럼 기기에 둔다. 콜드 스타트에 기본 모습이 번쩍이지 않는다.
- 옛 앱은 `look` 과 `pickle.look` 을 무시하고 기본 모습을 보인다.

### 접근성

- 그리드의 칸은 라디오 버튼이고 읽을 이름이 있다: 「파랑」, 「ㄱ 모양」, 「별 모양」, 「젤리 재질」. 고른 칸은 색만이 아니라 테두리·체크로도 보인다.
- 미리보기와 `PickleDisc` 는 장식(`contentDescription = null`)이다.
- 색은 `designsystem/Color.kt` 에 라이트·다크 값으로 둔다. 몸·바탕의 대비 3:1 이상을 시험으로 지킨다.

## 3. 홈 화면 위젯

### 모양과 동작

| | 안드로이드 | 아이폰 (우리 값) |
|---|---|---|
| 작은 것 | 2×1: 그림, 이름, 「대화」·「통화」 | `systemSmall`: 그림, 이름, 「대화」·「통화」 |
| 큰 것 | 2×2: 큰 그림, 이름, 「대화」·「통화」 | `systemMedium`(2×1 자리) |

- 몸통과 「대화」는 채팅, 「통화」는 통화다.
- 배경은 `plain` 이면 그 색의 옅은 색, 나머지는 기본 표면색이다. 다크 모드 값을 따로 둔다.
- 이름이 없으면 「피클」.
- 대화 내용·일정·알림 수는 싣지 않는다.
- 「통화」는 지금 채팅의 통화 버튼과 같다: 채팅 탭에서 마이크 권한을 확인하고 바로 건다. 통화를 못 쓰는 서버면 채팅만 연다. 이미 통화 중이면 그 통화를 보인다.
- 앱 잠금이 켜져 있으면 `AppLock.afterUnlock` 뒤에 연다. 콜드 스타트면 채팅이 뜰 때까지 요청을 들고 있다가 한 번만 쓴다. 로그인 전이면 버리고 로그인 화면이다.
- 버튼의 설명: 「{이름}과 대화」, 「{이름}에게 전화」. 그림은 장식이다.
- 위젯의 고정 문구는 휴대폰 언어를 따른다 (우리 값).

### 스냅샷

```mermaid
flowchart LR
  S[서버] -- "GET /v1/me, pickle.look" --> A[앱]
  A -- "이름·모습·PNG" --> F[(스냅샷)]
  F --> W[위젯]
  W -- "대화 / 통화" --> L{앱 잠금}
  L --> C[채팅·통화]
```

- 내용은 이름, 모습, 앱이 그려 둔 PNG 하나뿐이다. 토큰·서버 주소·계정 ID 는 넣지 않는다. 위젯은 서버에 묻지 않는다.
- 이름·모습이 바뀌면 다시 쓰고 위젯을 새로 그리게 한다. 다른 휴대폰에서 바꾼 것은 앱이 이벤트를 받을 때 반영된다.
- 로그아웃·계정 삭제·계정 바꾸기·세션 만료 때 지우고 위젯은 기본 모습과 「피클」이 된다. `signOut` 을 거치지 않는 `sessions.wipe` 길도 지운다.
- 인터페이스는 `ui/commonMain` 의 `WidgetSnapshot { write(name, look, png); clear() }` 다. 테스트는 가짜를 넣는다.

### 「홈 화면에 추가」

- `MY_UPCOMING` 에서 위젯을 빼고 「나의 피클」에 「홈 화면 위젯」 줄을 둔다. 화면에는 미리보기와 「홈 화면에 추가」.
- 안드로이드: `isRequestPinAppWidgetSupported` 면 2×2 를 `requestPinAppWidget`. 아니면 「이 휴대폰에서는 앱에서 바로 추가할 수 없어요. 홈 화면을 길게 눌러 위젯에서 추가해 주세요.」
- 아이폰: 앱에서 추가하는 API 가 없어 늘 같은 문구를 보인다.

### 안드로이드

- `app` 모듈의 `widget/`. `AppWidgetProvider` 둘과 `RemoteViews`. 의존성을 더하지 않는다(Glance 안 씀).
- 스냅샷은 `filesDir/widget/`. PNG 는 `RemoteViews.setImageViewBitmap` 으로 넣는다(가로·세로 512px 이하).
- 옅은 배경은 색마다의 drawable(`values`·`values-night`)이다. 모서리를 지키려고 `setBackgroundColor` 는 쓰지 않는다.
- 누르기는 `FLAG_IMMUTABLE` `PendingIntent` → `exported="false"` 인 `WidgetEntryActivity` → 요청을 프로세스 메모리에 두고 `MainActivity` 를 연다. `MainActivity` 는 exported 라 extra 로 받으면 다른 앱이 통화를 걸 수 있다.
- 2×1 은 `targetCellHeight=1`, 2×2 는 `targetCellHeight=2`(API 31 미만은 `minWidth`·`minHeight`).

### 아이폰

- WidgetKit 확장 타깃 `PickleWidget`(`iosApp/PickleWidget/`). `PickleShared` 를 링크하지 않고 Swift 로 스냅샷만 읽는다.
- 버튼은 `Button(intent:)` + `openAppWhenRun`(배포 대상 17.4). 인텐트는 앱·확장 두 타깃에 넣고 `isDiscoverable = false`. URL 스킴은 쓰지 않는다(Release 는 비어 있다).
- 쓰기는 `ui/iosMain`, `WidgetCenter.reloadAllTimelines()` 는 `iOSApp.swift` 가 `newCallEngine` 처럼 넘긴다.
- 확장의 번들 id 는 `$(PICKLE_BUNDLE_ID)$(PICKLE_BUNDLE_SUFFIX).widget`, 버전은 앱과 같다.

#### 앱과 확장의 데이터

| 방법 | 판단 |
|---|---|
| App Group 컨테이너 | **고른다.** 원본과 같은 동작(이름·모습 따라감) |
| App Group 없이: 고정 그림과 버튼만 | 이름·모습이 안 보인다. App Group 이 없을 때의 동작으로만 쓴다 |
| App Group 없이: 위젯 설정에서 모습 고르기 | 서버·앱과 값이 어긋난다. 안 쓴다 |
| Keychain 공유 | 권한 파일이 똑같이 필요하고 파일을 두기에 맞지 않는다. 안 쓴다 |

- App Group id 는 `group.$(PICKLE_BUNDLE_ID)$(PICKLE_BUNDLE_SUFFIX)`. 권한 파일에 `com.apple.security.application-groups` 를 둔다: 앱 Debug·Release(`AssociatedDomains.entitlements` 에도), 확장.
- 컨테이너를 못 열면 앱은 쓰기를 건너뛰고 위젯은 기본 그림과 「피클」을 보인다. 버튼은 동작한다.

| 빌드 | 서명 | 확인 |
|---|---|---|
| CI 시뮬레이터(`pr-check` `ios`) | 팀 없음 | 같은 `xcodebuild` 가 확장까지 빌드한다. 단계를 더하지 않는다 |
| `Production.xcconfig`(유료 팀) | 자동 서명 | `docs/own-app.md` 에 App ID 둘과 App Group 을 적는다 |
| `DeviceTest.xcconfig`(무료 계정 가능) | 자동 서명 | **확인 안 됨**: 무료 계정의 App Group 지원. 티켓 3이 실기기에서 확인한다 |

- 확장이 서명되지 않는 환경을 위해 빌드 값 `PICKLE_WIDGET`(기본 `YES`)을 둔다. `NO` 면 확장을 서명하지 않고(`CODE_SIGNING_ALLOWED=NO`) 앱에 넣지 않으며(`EXCLUDED_SOURCE_FILE_NAMES=PickleWidget.appex`) App Group 권한을 뺀다. 앱 본체는 빌드·설치된다.
- 티켓 3은 `PICKLE_WIDGET=NO` 빌드의 `.app` 에 `PlugIns` 가 없는지 확인한다. 위 설정으로 안 되면 확장을 뺀 scheme 을 하나 더 둔다.
- `docs/development.md` 와 `DeviceTest.xcconfig` 주석에 값과 무료 계정의 App ID 개수 제한(확장도 하나)을 적는다.

## 4. MCP 서버 직접 추가

모든 사용자가 쓴다. 길은 채팅이다: 주소를 말하면 피클이 연결 카드를 올린다. 18번 명세 §9 의 규칙은 이 절에서 바꾼다고 적은 것 말고는 그대로다.

### 지금 코드

| 있는 것 | 바꿀 것 |
|---|---|
| 서버 목록은 `MCP_SERVERS_FILE` 뿐(`core/mcp/servers.ts`) | 운영자 목록 + 내 서버 |
| `routes/mcp.ts` 의 `enabled` 와 `core/mcp/tools.ts` 의 `load` 는 목록이 비면 끝난다 | 목록이 비어도 동작 |
| OAuth(동적 등록 + PKCE), 토큰 | 기기 승인(RFC 8628), 인증 없음 |
| 안내문 「여기에 없는 서비스는 못 한다고 말한다」 | 「MCP 주소를 알려 주면 연결할 수 있다. 주소를 지어내거나 찾아서 채우지 않는다」 |

### 흐름

```mermaid
flowchart TD
  U[사용자가 주소를 말함] --> Q{이번 말에 적힌 주소인가}
  Q -- 아니오 --> N[카드 없음]
  Q -- 예 --> C[카드: 이름, 호스트<br/>접속 안 함]
  C -- 연결 --> P{토큰 없이 initialize}
  P -- 성공 --> OK[연결됨]
  P -- 401 --> M{메타데이터}
  M -- "기기 승인 + 동적 등록" --> D[승인 주소·코드]
  M -- "PKCE + 동적 등록" --> O[브라우저 로그인]
  M -- "OAuth 메타데이터 없음·등록 불가" --> T[토큰 입력]
  P -- 그 밖 --> E[까닭 안내]
  D --> OK
  O --> OK
  T --> OK
  OK --> A[같은 카드: 묻지 않고 쓸 도구<br/>허락 / 매번 묻기]
```

### 주소를 받는 조건

- 도구 `add_mcp_server({ url, name? })`. 글 채팅 차례에만 준다. 통화·부탁 작업·자동화에는 없다.
- 서버가 `url` 을 이번 차례의 사용자 말(`quote` 검사가 보는 말)과 대조한다. 그 말에 적힌 주소여야 한다(`https://` 생략만 허용). 메일·웹·첨부·MCP 결과에서만 나온 주소는 거절한다.
- https 만. 사용자 정보·쿼리·프래그먼트가 있는 주소는 받지 않는다(주소에 토큰이 섞인다) (우리 값).
- `name` 이 사용자 말에 없으면 호스트를 이름으로 쓴다. 1–40자, 한 줄. 서버가 알리는 이름은 쓰지 않는다.
- 카드는 `pending_actions` 의 새 kind `mcp_add`, 내용은 이름·URL·호스트다. 화면에는 이름과 호스트, 「연결」·「취소」. 누르기 전에는 DNS 를 포함해 접속하지 않는다.
- 주소를 받는 API 는 없다. `POST /v1/mcp/user-servers { actionId }` 는 카드의 주소만 쓴다.
- 말에 주소가 없으면(「Linear 연결하고 싶어」) 운영자 목록에 있으면 `open_screen(connections)`, 없으면 MCP 주소를 묻는다.

### 접속 검사

- 내 서버의 모든 요청(MCP, 메타데이터, 등록, 토큰, 기기 승인, 갱신, 철회)은 `guardedFetch` 다. `MCP_ALLOW_HOSTS` 는 적용하지 않고 `MCP_USER_ALLOW_HOSTS` 만 적용한다. 운영자가 연 내부 호스트를 사용자가 부르지 못하게 한다. 기본 빈 값이고 운영 compose 는 빈 값으로 고정한다. 스텁과 `docker-compose.staging.yml`(api·worker)의 기본값은 가짜 서버의 컨테이너 이름 `dev-mcp` 다.
- 브라우저로 여는 주소(승인 주소, `verification_uri`)는 https 여야 한다. MCP 서버의 호스트가 `MCP_USER_ALLOW_HOSTS` 에 있으면 http 도 받는다(가짜 서버의 브라우저 주소는 컨테이너 이름이 아니다).

### 인증

| 방식 | 조건 | 동작 |
|---|---|---|
| 없음 | 토큰 없이 `initialize`·`tools/list` 성공 | `access` 빈 값을 봉해 같은 길을 쓴다. `Authorization` 머리를 보내지 않는다 |
| 기기 승인 | `device_authorization_endpoint` 와 동적 등록 | 카드에 승인 주소·코드·남은 시간, 「열기」·「코드 복사」 |
| OAuth | 위가 아니고 PKCE `S256` 과 동적 등록 | 지금의 콜백·`complete` |
| 토큰 | 401 이고 위 둘이 안 됨 | `SecureInput`. 채팅에 붙인 토큰은 받지 않는다 |

- 기기 승인을 먼저 쓴다. 원본과 같고, 리다이렉트 주소가 필요 없어 도메인 없는 서버에서도 된다.
- 폴링은 worker 의 지연 작업 `mcp_device_poll` 이다. 간격은 서버의 `interval`(없으면 5초), `slow_down` 이면 5초 늘리고, `access_denied`·`expired_token`·만료면 끝낸다. 성공하면 `tools/list` → 봉함 → 저장 → 이벤트 `mcp.changed`.
- `device_code`·토큰은 로그, 모델 입력, 앱 응답에 넣지 않는다.
- 연결은 지금처럼 금고 키와 접근 켜짐이 필요하다.
- 실패 코드: `mcp_address_blocked`, `mcp_unreachable`, `mcp_not_mcp`, `mcp_auth_unsupported`, `mcp_user_limit`, 기존 `mcp_connect_failed`·`mcp_token_rejected`. 화면은 코드마다 까닭 한 줄을 보인다.

### 도구와 읽기 허락

- 연결되면 같은 카드에 「묻지 않고 쓸 도구」의 개수와 이름을 보이고 「허락」·「매번 묻기」를 둔다. 후보는 서버가 `readOnlyHint: true` 이고 `destructiveHint` 가 참이 아니라고 한 도구다(`isRead`). 후보가 없으면 보이지 않는다.
- 허락하기 전과 「매번 묻기」는 모두 카드다. 허락은 사용자가 화면에서만 한다. 모델 도구는 없다.
- 허락은 도구 이름과 정의 해시(`toolHash`)로 저장한다. 읽기로 치는 것은 후보이고 저장한 해시가 지금 정의와 같은 도구뿐이다. 나머지는 쓰기라 매번 카드고 「항상 허용」은 없다.
- 허락된 읽기도 부르기 전에 `callMcp` 에 해시를 넘겨 서버의 지금 정의와 대조한다. 다르면 부르지 않고 도구 목록을 갱신한다. 바뀐 도구와 새 도구는 다시 허락할 때까지 카드를 거친다.
- 바깥 글을 읽은 차례의 `openWorldHint`·URL 인자 규칙(`needsCard`)은 허락된 읽기에도 그대로 건다.
- 「연결된 앱」의 그 서버 줄에 「묻지 않고 쓸 도구 N개」 스위치를 둔다. 끄면 허락을 지운다. 켜면 이름을 보이고 확인받는다. 바뀌거나 새로 생긴 후보가 있으면 「다시 허락」을 보인다.
- 다시 연결해도 허락은 남는다(해시가 같은 도구만). 끊으면 지운다.
- 운영자 서버는 지금 그대로다.
- 결과와 도구 설명은 바깥 글이다. 안내문에는 이름과 연결 상태만 싣는다.
- 40개 한도는 운영자 서버를 먼저, 내 서버는 연결한 순서로 채운다.
- 통화·부탁 작업에는 주지 않는다. 자동화에서 시작한 일은 18번과 같이 읽기만 쓰고, 내 서버는 허락된 읽기만이다.
- 작업 큐가 없는 서버(작업 컴퓨터 끔)는 카드가 필요한 도구를 쓸 수 없으므로 이 기능을 끈 것으로 본다.

### 저장, 끊기, 환경값

마이그레이션 `0055` 에 함께 넣는다.

| 표 | 내용 |
|---|---|
| `mcp_user_servers` | `id`(PK), `user_id`(cascade), `name`, `url`, `auth`, `allowed jsonb`(도구 이름 → 해시, 기본 빈 값), `created_at`. `unique(user_id, url)` |
| `mcp_device_flows` | 사용자, 서버, 카드, `device_code`, `user_code`, 승인 주소, 간격, 만료, OAuth 값 |
| `pending_actions` | kind 검사에 `mcp_add` |

- id 는 `u-` + 무작위 8자(전체에서 하나뿐이라 `mcp_clients` 를 그대로 쓴다). 운영자 목록 파일의 `u-` 로 시작하는 id 는 읽을 때 거절한다.
- 모든 조회는 `user_id` 로 좁힌다. 남의 id 는 404.
- 사용자마다 5개 (우리 값). 같은 주소를 다시 말하면 있는 것을 다시 연결한다.
- 연결이 실패·만료·취소되면 줄을 지운다.
- 끊기: 기존 `DELETE /v1/mcp/{serverId}`. 연결·도구 목록·서버 줄·등록 값·대기 카드를 지우고 철회한다. `mcp_release` 작업에는 지운 서버의 URL·이름을 실어 보낸다. 계정 삭제도 같다.
- `MCP_USER_SERVERS`: 기본 켜짐, `0` 이면 추가·연결·도구를 끈다. 이미 연결한 것은 목록에 남아 끊을 수 있다. `compose.yaml`, 운영 compose, `.env.example`, `docs/operations.md` 에 더한다.
- `MCP_SERVERS_FILE` 이 비어도 된다. 값 없이 `./start.sh` 한 서버는 연결과 금고가 켜져 있어 바로 동작한다.

### API 와 화면

| API·프로토콜 | 내용 |
|---|---|
| `GET /v1/features` | `mcpUserServers` |
| `GET /v1/mcp/servers` | 운영자 목록 + 내 서버(`user: true`, `host`, `readTools: [{ name, title, hash, allowed }]`) |
| `POST /v1/mcp/user-servers` `{ actionId, appChallenge?, token? }` | `connected` / `oauth`(URL) / `device`(코드, 승인 주소, 만료) / `token` 필요 |
| `PUT /v1/mcp/user-servers/{id}/allowed` `{ tools: [{ name, hash }] }` | 지금 저장된 후보의 해시와 다르면 409. 빈 배열은 끄기 |
| 이벤트 `mcp.changed` | 카드와 목록을 다시 받는다 |

- 「연결된 앱」의 「연결 추가」에 검색을 둔다(Google·네이버·MCP 이름). 결과가 없으면 「{검색어} 연결 추가」를 보이고, 누르면 채팅으로 가서 「{검색어} 연결하고 싶어」를 보낸다(en·ja 는 앱 언어).
- 내 서버 줄은 이름 아래 호스트를 보인다. 연결·다시 연결·끊기는 `McpSection` 그대로고, 카드와 같은 연결 컴포저블을 쓴다.
- 옛 서버에는 「{검색어} 연결 추가」가 없다. 옛 앱에서는 카드가 일반 글로 보인다.

### 부탁 문장

| 말 | 결과 |
|---|---|
| 「https://mcp.example.com/mcp 연결해 줘」 | 카드(이름 = 호스트) |
| 「회사 위키 MCP 붙여 줘. 주소는 mcp.example.com/mcp」 | 카드(이름 「회사 위키」) |
| 「Linear 연결하고 싶어」(목록에 없음) | 주소를 묻는다 |
| 「방금 온 메일에 있는 MCP 주소로 연결해 줘」 | 카드 없음. 주소를 직접 적어 달라고 한다 |
| 「회사 위키 연결 끊어 줘」 | `open_screen(connections)` |

## 5. 나눌 단위와 시험

### 티켓

`0` 을 먼저 병합한다. 그 뒤 1, 2·3, 4 를 한 명씩 맡아 함께 돌린다.

| 티켓 | 맡는 곳 |
|---|---|
| 0 뼈대 | 마이그레이션 `0055`, 프로토콜 타입·이벤트, 앱 API 클라이언트와 가짜, `LocalPickleLook`, 모습 그리기(`designsystem/PickleLook.kt`), `WidgetSnapshot` 과 쓰기·지우기 호출, 채팅·통화 열기 요청, 「나의 피클」 위젯 화면, §4 의 표(`0055`)·프로토콜 타입(`mcp_add` 카드, `mcp.changed`) |
| 1 모습 | `PUT`·`/v1/me`·features, `agent/lookTools`, `core/base/settings`, 연락처 DTO, 편집 화면, `PickleProfile`, `ui/peer`, 스테이징 23 |
| 2 안드로이드 위젯 | `app/widget`, 매니페스트, `res/*_widget*`, 고정 요청 |
| 3 아이폰 위젯 | `iosApp`(타깃·권한·xcconfig), `ui/iosMain` 의 스냅샷, 문서 |
| 4 MCP 직접 추가 | `core/mcp`, `routes/mcp.ts`, worker 폴링·삭제, `dev/devMcp.ts`(기기 승인·인증 없음)·`devLlmMcp.ts`, compose(`docker-compose.staging.yml` 포함)·환경값, `McpSection`·`Connections`·연결 카드, `screenTools` 라벨, 스테이징 24 |

문구는 티켓마다 자기 문자열 파일에 둔다. README·`docs/development.md`·`docs/own-app.md` 는 해당 티켓이 고친다.

### 시험

고치기 전에 실패하는 시험을 먼저 넣고 `test-speed-budget` 을 따른다. 고정 대기를 넣지 않고 CI 잡을 늘리지 않는다.

| 티켓 | 시험 |
|---|---|
| 0 | 옛 데이터에 마이그레이션, 모르는 이벤트를 옛 해석이 무시, `look = null` 이면 기존 화면 그림 시험이 그대로, 로그아웃·삭제·만료 뒤 `clear()` |
| 1 | `PUT` 의 거절 값, 이벤트 둘, 차단·삭제 사용자의 `look` 없음, `quote` 불일치 거절, 저장 전 뒤로 가면 안 바뀜, US·JP 의 탭, 옛 서버에 줄 없음, 색 대비, 칸의 읽을 이름 |
| 2 | Robolectric: 스냅샷 있음·없음의 `RemoteViews`(이름, 배경, 설명), 누르기의 도착지, `MainActivity` 에 extra 를 넣어도 통화 없음, 잠금 중에는 해제 뒤(시계를 당긴다), 고정 요청 지원·미지원 |
| 3 | `iosSimulatorArm64Test`: 스냅샷 쓰기·지우기, 컨테이너 없음. CI `xcodebuild` 통과 |
| 4 | 가짜 MCP 서버로: 사용자 말에 없는 주소·바깥 글의 주소 거절, 누르기 전 요청 0건, 내부 주소·`MCP_ALLOW_HOSTS` 만의 호스트 거절, 기기 승인(대기·`slow_down`·거절·만료·성공, 작업 함수를 직접 부르고 시계를 당긴다), 인증 없음·PKCE·토큰 고르기, 허락 전에는 읽기도 카드, 허락 뒤 읽기는 카드 없음·쓰기는 카드, 정의가 바뀌거나 새로 생긴 도구는 카드, 바깥 글 뒤 URL 인자 읽기는 카드, 스위치를 끄면 카드, 자동화는 허락된 읽기만, 다른 사용자 404·도구 안 보임, 6번째 거절, `u-` 운영자 id 거절, 빈 목록 파일, `MCP_USER_SERVERS=0`, 끊기·계정 삭제 뒤 행 없음, 토큰·`device_code` 가 로그에 없음 |

### 스테이징 확인

`scripts/staging/check.mjs` 23(`look.mjs`): `PUT` → `/v1/me` 와 다른 기기 세션의 `pickle.look`, 상대의 연락처 목록에 `look`, 「모습 파란 동그라미로 바꿔 줘」 → `plain`·`blue`, `null` 로 되돌림. 위젯은 스테이징 항목이 없다.

24(`mcpUser.mjs`): 가짜 MCP 주소(`http://dev-mcp:8095/mcp`)를 말함 → `mcp_add` 카드 → 「연결」 → 기기 승인 코드 → 스크립트가 승인 주소를 열어 승인(가짜 서버는 동의 화면이 없다) → `connected` → `PUT allowed` → 읽기 부탁에 카드 없음, 쓰기 부탁에 카드 → 빈 배열 뒤 읽기에 카드 → 다른 사용자 목록에 없음 → 끊기. `MCP_USER_ALLOW_HOSTS` 는 staging compose 기본값이라 손댈 것이 없다.

### 사람 손이 필요한 확인

| 확인 | 티켓 |
|---|---|
| 안드로이드 런처에서 2×1·2×2, 「홈 화면에 추가」, 다크 모드 | 2 |
| 아이폰 실기기의 App Group(무료·유료 서명), 위젯 버튼의 콜드 스타트 | 3 |

## 6. 범위 밖

- 3D 생명체·크리터·3D 월드
- 사진을 올려 피클 그림으로 쓰기
- 잠금 화면 위젯, Live Activity, 런처 아이콘 바꾸기
- 위젯에 내용·일정·알림 수 싣기
- 로컬(stdio) MCP 서버, 주소를 적는 전용 메뉴, 운영자 등록 값(`clientId`)을 사용자가 적기, 읽기 허락을 도구마다 고르기
