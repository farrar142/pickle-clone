# 열아홉째 조각: 피클 모습, 홈 화면 위젯, MCP 서버 직접 추가

상태는 초안이다. 「(우리 값)」은 원본에 없거나 확인하지 못해 여기서 정한 것이다. 원본 동작의 근거는 [조사 문서](../research/pickle-architecture.md)의 「모습과 홈 화면 위젯」이다.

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
| `LookColor` | `green`(지금 초록), `blue`, `purple`, `pink`, `red`, `orange`, `yellow`, `gray`, `brown`, `indigo`, `teal`, `olive`, `sky`, `mint`, `beige`, `lavender`, `lightpink`, `lightblue`, `grass` |
| `LookShape` 자음 | ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ 14개 |
| `LookShape` 모양 | 동글, 물방울, 콩, 구름, 별, 하트, 네모, 꽃 |
| `LookMaterial` | `matte`(민무늬, 기본), `jelly`(젤리), `knit`(뜨개질), `dots`(점박이) |

- 편집 화면의 「모양」 탭은 사용 국가가 US·JP 면 모양, 그 밖에는 자음을 보인다. 서버는 둘 다 받고, 국가를 바꿔도 저장한 모습은 그대로다. 저장된 모양이 그 국가의 목록에 없으면 「모양」 탭에 두 목록을 모두 보인다.
- 이름을 바꿔도 모습은 그대로다.
- 그림은 전부 코드(Compose `Canvas` 의 path·그라데이션·무늬)로 그린다. 몸·얼굴 색은 테마와 무관한 한 벌이다. 그리기는 `DrawScope` 함수로 두고 `CanvasDrawScope` 로 `ImageBitmap` 에 그려 플랫폼별로 PNG 를 만든다(안드로이드 `Bitmap.compress`, 아이폰 Skia). 그림 파일은 위젯의 기본 피클뿐이다(§3).

### 편집 화면

- `PickleProfile` 의 그림에 펜 표시를 붙인다. 그림이나 「모습 변경하기」 줄을 누르면 연다.
- 위에 미리보기. 고를 것: 「기본」 / 「단색」(색) / 「자음」 또는 「모양」(탭 「색」·「모양」·「재질」).
- 오른쪽 위 「저장」. 저장하지 않고 뒤로 가면 버린다. 저장에 실패하면 「저장하지 못했어요」를 보이고 고른 것을 둔다.
- `features.pickleLook` 이 없는 서버에서는 펜 표시와 줄이 없다.

### 말로 바꾸기

- 말투처럼 바로 바꾼다. 도구 `set_pickle_look({ kind?: 'default'|'plain'|'shape', shape?, color?, material?, quote })`, 채팅 차례에만 준다(`agent/lookTools.ts`, 실행은 `core/base/settings.ts`). 서버가 지금 값에 합친다.
- `kind: 'default'` 는 원래 모습(`null`)이다. 색만 말하면 지금 kind 를 두고, 기본 모습이면 `plain` 이다. 말하지 않은 값은 지금 값, 없으면 `green`·`matte`.
- 「동그라미」·「丸」는 `plain`, 「동글 모양」만 `shape` 의 동글이다.
- `quote` 가 사용자의 말에 있고 그 안에 모습·색·모양·재질 낱말(ko·en·ja)이 있어야 저장한다. 무엇으로 바꿀지 없는 말(「모습 바꾸고 싶어」, 「귀엽게」)은 `open_screen(pickle)`. 통화에서도 그 카드다.
- 도구 설명에 넣는다: 「피클의 겉모습을 분명히 말했을 때만 부른다. 화면 밝기·앱 색은 아니다. 목록에 없는 색·모양·재질은 가까운 값으로 바꾸지 않고 고를 수 있는 것을 말한다. 「귀엽게」처럼 값이 없는 말은 `open_screen(pickle)`.」
- 목록에 없는 것(3D, 동물, 사진)은 못 한다고 말하고 바꾸지 않는다. 목록에 없는 색을 말하면 고를 수 있는 색을 말한다.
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
| 연락처 목록·상세 | `ui/peer/ContactsTab.kt`, `ContactDetail.kt`(상세에는 아바타를 새로 그린다) | 상대 것 |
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
| `ContactDto`, `ContactLookupResponse` | `look`. 지금 이름이 보이는 사람에게만 간다. 내가 차단한 사용자와 삭제 사용자는 `null`(상대가 나를 차단한 것은 드러내지 않는다, 명세 21 §6) |

- 화면과 말 두 길 모두 같은 저장 함수(저장 + 이벤트 둘)를 쓴다.
- 앱은 마지막 모습을 `readyPickleName` 처럼 기기에 둔다. 콜드 스타트에 기본 모습이 번쩍이지 않는다.
- 옛 앱은 `look` 과 `pickle.look` 을 무시하고 기본 모습을 보인다.

### 접근성

- 그리드의 칸은 라디오 버튼이고 읽을 이름이 있다: 「파랑」, 「ㄱ 모양」, 「별 모양」, 「젤리 재질」. 고른 칸은 색만이 아니라 테두리·체크로도 보인다.
- 미리보기와 `PickleDisc` 는 장식(`contentDescription = null`)이다.
- 색은 `designsystem/Color.kt` 에 테마와 무관한 값 하나씩 둔다. 몸과 앱 화면 바탕(라이트·다크)의 대비 3:1 이상을 시험으로 지킨다. 노랑은 이 조건에 맞는 어두운 황토색이다.

## 3. 홈 화면 위젯

### 모양과 동작

| | 안드로이드 | 아이폰 (우리 값) |
|---|---|---|
| 작은 것 | 2×1: 그림, 이름, 「대화」·「통화」 | `systemSmall`: 그림, 이름, 「대화」·「통화」 |
| 큰 것 | 2×2: 큰 그림, 이름, 「대화」·「통화」 | `systemMedium`(2×1 자리) |

- 몸통과 「대화」는 채팅, 「통화」는 통화다. 아이폰 몸통은 `iOSApp.swift` 의 `onContinueUserActivity(<위젯 kind>)` 가 채팅 열기 요청을 낸다.
- 2×1·small 은 글자를 키우면 이름을 먼저 숨긴다. 두 버튼은 안드로이드 48dp·아이폰 44pt 를 지킨다.
- 배경은 `plain` 이면 그 색의 옅은 색, 나머지는 기본 표면색이다. 다크 모드 값을 따로 둔다.
- 이름이 없으면 「피클」.
- 대화 내용·일정·알림 수는 싣지 않는다.
- 「통화」는 지금 채팅의 통화 버튼과 같다: 채팅 탭에서 마이크 권한을 확인하고 건다. 이미 통화 중이면 그 통화를 보인다.
- 통화 요청은 채팅 탭으로 바꾸고, 통화 가능 여부의 답(참·거짓)이 온 뒤에 한 번 쓴다. 참이면 걸고 거짓이면 채팅만 둔다.
- 위젯 요청은 `AppLock.pending` 에 넣지 않고 따로 하나만 둔다(새 요청이 덮는다). 앱 잠금이 켜져 있으면 해제 뒤에 연다. 누른 지 30초가 지났거나, 잠금 화면에서 나갔거나, 로그아웃·계정 전환·온보딩 중이면 버린다. 통화 요청은 늦게 실행하지 않는다.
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
- 이름·모습이 바뀌면 다시 쓰고 위젯을 새로 그리게 한다. 다른 휴대폰에서 바꾼 모습은 `pickle.look` 으로, 이름은 다음에 `/v1/me` 를 읽을 때 반영한다.
- 스냅샷과 마지막 모습은 `SessionStore.clear()`·`wipe()` 가 불리는 모든 길에서 지운다(`SessionManager` 에 콜백 하나). 지우면 위젯은 기본 모습과 「피클」이 된다.
- 인터페이스는 `ui/commonMain` 의 `WidgetSnapshot { write(name, look, png); clear() }` 와 고정 요청 `WidgetPin { supported; request() }` 다. 둘 다 티켓 0 이 넣고 테스트는 가짜를 넣는다. 위젯이 없는 플랫폼·빌드에서는 「홈 화면 위젯」 줄을 숨긴다.

### 「홈 화면에 추가」

- `MY_UPCOMING` 에서 위젯을 빼고 「나의 피클」에 「홈 화면 위젯」 줄을 둔다. 화면에는 미리보기와 「홈 화면에 추가」.
- 안드로이드: `isRequestPinAppWidgetSupported` 면 2×2 를 `requestPinAppWidget`. 아니면 「이 휴대폰에서는 앱에서 바로 추가할 수 없어요. 홈 화면을 길게 눌러 위젯에서 추가해 주세요.」
- 아이폰: 앱에서 추가하는 API 가 없어 늘 같은 문구를 보인다.

### 안드로이드

- `app` 모듈의 `widget/`. `AppWidgetProvider` 둘과 `RemoteViews`. 의존성을 더하지 않는다(Glance 안 씀).
- 기본 모습의 피클 그림은 `app/res` 와 확장 에셋에 한 벌씩 둔다. 확장이 `designsystem` 리소스를 읽지 않는다.
- 스냅샷은 `filesDir/widget/`. PNG 는 `RemoteViews.setImageViewBitmap` 으로 넣는다(가로·세로 512px 이하).
- 옅은 배경은 색마다의 drawable(`values`·`values-night`)이다. 모서리를 지키려고 `setBackgroundColor` 는 쓰지 않는다.
- 누르기는 `FLAG_IMMUTABLE` `PendingIntent` → `exported="false"` 인 `WidgetEntryActivity` → 요청을 프로세스 메모리에 두고 `MainActivity` 를 연다. 대화·통화는 action 을 다르게 둔다. `WidgetEntryActivity` 는 바로 `finish()` 하고 `excludeFromRecents` 이며, `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY` 와 `savedInstanceState != null` 은 무시한다. 통화 요청은 `MainActivity` 의 extra 로 받지 않는다.
- 2×1 은 `targetCellHeight=1`, 2×2 는 `targetCellHeight=2`(API 31 미만은 `minWidth`·`minHeight`).

### 아이폰

- WidgetKit 확장 타깃 `PickleWidget`(`iosApp/PickleWidget/`). `PickleShared` 를 링크하지 않고 Swift 로 스냅샷만 읽는다.
- 버튼은 `Button(intent:)` + `openAppWhenRun`(iOS 26 부터 `supportedModes`). 배포 대상 17.4. 인텐트는 앱·확장 두 타깃에 넣고 `isDiscoverable = false`. URL 스킴은 쓰지 않는다.
- 인텐트의 `perform()` 은 두 타깃에 있는 `WidgetRequests`(Swift, 처리기는 앱만 채운다)에 요청을 넣는다. App Group id 는 두 `Info.plist` 의 `PickleAppGroup` 키로 읽는다.
- `containerBackground` 를 넣고, 색 입힌 홈 화면에서도 그림이 보이게 `widgetAccentedRenderingMode(.fullColor)` 를 쓴다.
- 쓰기는 `ui/iosMain` 이 폴더를 주입받는다. 폴더가 nil 이면 건너뛴다. 시험은 임시 폴더를 준다. `WidgetCenter.reloadAllTimelines()` 는 `iOSApp.swift` 가 `newCallEngine` 처럼 넘긴다.
- 확장의 번들 id 는 `$(앱 PRODUCT_BUNDLE_IDENTIFIER).widget` 꼴, 버전은 앱과 같다.

#### 앱과 확장의 데이터

| 방법 | 판단 |
|---|---|
| App Group 컨테이너 | **고른다.** 원본과 같은 동작(이름·모습 따라감) |
| App Group 없이: 고정 그림과 버튼만 | 이름·모습이 안 보인다. App Group 이 없을 때의 동작으로만 쓴다 |
| App Group 없이: 위젯 설정에서 모습 고르기 | 서버·앱과 값이 어긋난다. 안 쓴다 |
| Keychain 공유 | App Group 을 등록할 수 없는 기기 시험 구성에서만 쓴다. 프로파일의 `<팀>.*` 로 서명되어 등록이 필요 없다. 항목 하나에 이름·모습·그림과 설치 표시를 담는다 |

- 넘기는 길은 빌드 설정 `PICKLE_WIDGET_SHARE`(`appgroup`·`keychain`)가 고르고 앱과 확장이 같은 값을 본다. 로그아웃·계정 삭제·계정 바뀜의 비우기는 두 길이 같다. Keychain 항목은 `AfterFirstUnlockThisDeviceOnly` 이고, 앱을 지워도 남으므로 확장은 설치 표시가 자기 설치와 같을 때만 쓴다.
- App Group id 는 `group.$(앱 PRODUCT_BUNDLE_IDENTIFIER)` 꼴이다. 권한 파일에 `com.apple.security.application-groups` 를 둔다: 앱 Debug·Release(`AssociatedDomains.entitlements` 에도), 확장.
- 컨테이너를 못 열면 앱은 쓰기를 건너뛰고 위젯은 기본 그림과 「피클」을 보인다. 버튼은 동작한다.

| 빌드 | 서명 | 확인 |
|---|---|---|
| CI 시뮬레이터(`pr-check` `ios`) | 팀 없음 | 같은 `xcodebuild` 가 확장까지 빌드한다. 단계를 더하지 않는다 |
| `Production.xcconfig`(유료 팀) | 자동 서명 | `docs/own-app.md` 에 App ID 둘과 App Group 을 적는다 |
| `DeviceTest.xcconfig`(무료 계정 가능) | 자동 서명 | 키체인 공유. App ID `.widget` 하나가 든다 |

- `docs/development.md` 와 `DeviceTest.xcconfig` 주석에 무료 계정의 App ID 개수 제한(확장도 하나)을 적는다.

## 4. MCP 서버 직접 추가

모든 사용자가 쓴다. 길은 채팅이다: 주소를 말하면 피클이 연결 카드를 올린다([23](23-mcp-chat.md) §2 가 바꾼다: 이번 말에 적은 주소는 바로 확인한다). 18번 명세 §9 의 규칙은 이 절에서 바꾼다고 적은 것 말고는 그대로다.

### 지금 코드

| 있는 것 | 바꿀 것 |
|---|---|
| 서버 목록은 `MCP_SERVERS_FILE` 뿐(`core/mcp/servers.ts`) | 운영자 목록 + 내 서버 |
| `routes/mcp.ts` 의 `enabled` 와 `core/mcp/tools.ts` 의 `load` 는 목록이 비면 끝난다 | 목록이 비어도 동작 |
| OAuth(동적 등록 + PKCE), 토큰 | 기기 승인(RFC 8628), 인증 없음 |
| 안내문 「여기에 없는 서비스는 못 한다고 말한다」 | 「MCP 주소를 알려 주면 연결할 수 있다. 주소를 지어내거나 찾아서 채우지 않는다」 → [23](23-mcp-chat.md) §3 이 바꾼다: 이름으로 찾는다 |

### 흐름

```mermaid
flowchart TD
  U[사용자가 주소를 말함] --> Q{이번 말에 적힌 주소인가}
  Q -- 아니오 --> N[카드 없음]
  Q -- 예 --> G{먼저 카드를 보일<br/>말·상태인가 23 §2}
  G -- 아니오 --> P
  G -- 예 --> C[카드: 이름, 호스트<br/>접속 안 함]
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
  OK --> A[도구 이름과 풀이를 말함<br/>읽기는 바로, 쓰기는 카드]
```

### 주소를 받는 조건

- 도구 `add_mcp_server({ url, name? })`. 이번 말에 주소로 읽히는 것이 있는 글 채팅 차례에만 준다(연결한 서버를 쓰는 말에 다시 추가하지 않게). 통화·작업·부탁 작업·자동화에는 없고, 「말에 주소가 있으면 부른다」는 안내도 도구를 줄 때만 싣는다. 연결 카드의 결과는 대화 이력의 「[기록]」 한 줄로 남는다.
- 서버가 이번 차례의 사용자 말(`quote` 검사가 보는 말)에서 ASCII URL 글자가 이어진 덩어리를 뽑아 끝의 `.`·`,`·`)` 를 떼고 `URL` 로 정규화한다(`https://` 는 생략할 수 있다). 도구의 `url` 과 전체가 일치해야 한다. 답장 인용·붙여 넣은 글·첨부·메일·웹·MCP 결과의 주소는 대상이 아니다.
- https 만. 사용자 정보·프래그먼트가 있는 주소는 받지 않는다. 쿼리는 받되 키 이름이 token·key·secret·auth·password 꼴이면 거절하고 토큰은 입력칸에 넣으라고 안내한다 (우리 값).
- 비ASCII 호스트는 카드에 punycode 로 보인다.
- 이미 연결돼 정상인 주소면 카드에 「이미 연결돼 있어요」와 「다시 연결」을 보인다. 끊기거나 만료된 것은 연결 카드다.
- `name` 이 사용자 말에 없으면 호스트를 이름으로 쓴다. 1–40자, 한 줄. 서버가 알리는 이름은 쓰지 않는다. 운영자 서버나 기본 연결의 이름과 겹치면 「{이름} ({호스트})」다.
- 카드는 `pending_actions` 의 새 kind `mcp_add`, 내용은 이름·URL·호스트다. 화면에는 이름, 호스트(이름과 같으면 생략), 쿼리를 포함한 주소, 「연결」·「취소」. 누르기 전에는 DNS 를 포함해 접속하지 않는다. 이번 말에 적은 주소는 [23](23-mcp-chat.md) §2 대로 바로 확인한다.
- 주소를 받는 API 는 없다. `POST /v1/mcp/user-servers { actionId }` 는 카드의 주소만 쓴다.
- 말에 주소가 없으면(「Linear 연결하고 싶어」) 운영자 목록에 있으면 `open_screen(connections)`, 없으면 [23](23-mcp-chat.md) §3 으로 찾는다.

### 접속 검사

- 내 서버의 모든 요청(MCP, 메타데이터, 등록, 토큰, 기기 승인, 갱신, 철회)은 `guardedFetch` 다. `MCP_ALLOW_HOSTS` 는 적용하지 않고 `MCP_USER_ALLOW_HOSTS` 만 적용한다. 기본 빈 값이고 운영 compose 는 빈 값으로 고정한다. 스텁과 `docker-compose.staging.yml`(api·worker)의 기본값은 가짜 서버의 컨테이너 이름 `dev-mcp` 다.
- 브라우저로 여는 주소(승인 주소, `verification_uri`)는 https 여야 한다. MCP 서버의 호스트가 `MCP_USER_ALLOW_HOSTS` 에 있으면 http 도 받는다(가짜 서버의 브라우저 주소는 컨테이너 이름이 아니다).
- 서버 항목은 출처(운영자·사용자)를 갖고 `fetch` 는 항목에서 고른다. 내 서버를 찾는 함수는 `userId` 를 반드시 받는다. 호출·갱신·철회도 같은 `fetch` 다.
- `resource` 는 서버 주소와 같거나 같은 origin 이어야 하고, 인증 서버에는 늘 서버 주소로 보낸다. 인증 서버 메타데이터의 `issuer` 는 찾은 주소와 같아야 한다.
- 인증 서버나 승인 주소의 호스트가 MCP 서버와 다르면 열기 전에 「{서버}가 {인증 호스트} 로그인을 요청해요」를 보이고 한 번 더 누르게 한다. 누름 없이 시작한 채팅 연결은 승인 안내에 그 말을 넣는다([23](23-mcp-chat.md) §4).
- `tools/list` 는 10페이지, 전체 60초까지다. 도구 스키마는 도구당 8KB, 서버당 64KB 이고, 넘거나 `type: object` 가 아닌 도구는 뺀다. `user_code`·승인 주소는 길이와 글자를 제한한다. 도구 이름 길이나 위 한도로 빠진 수는 연결 화면에 보인다.

### 인증

| 방식 | 조건 | 동작 |
|---|---|---|
| 없음 | 토큰 없이 `initialize`·`tools/list` 성공 | `access` 빈 값을 봉해 같은 길을 쓴다. `Authorization` 머리를 보내지 않는다 |
| 기기 승인 | `device_authorization_endpoint` 와 동적 등록 | 카드에 승인 주소·코드·남은 시간, 「열기」·「코드 복사」 |
| OAuth | 위가 아니고 PKCE `S256` 과 동적 등록 | 지금의 콜백·`complete`. 채팅 카드에서는 [23](23-mcp-chat.md) §6 의 서버 브라우저 |
| 토큰 | 401 이고 위 둘이 안 됨(메타데이터 없음, 등록 거절, Client ID Metadata Documents 만 받음) | `SecureInput`. 채팅에 붙인 토큰은 받지 않는다 |

- 기기 승인을 먼저 쓴다. 원본과 같고 리다이렉트 주소가 필요 없다. 등록의 grant 에 `device_code` 를 넣는다.
- 도메인 없는 서버에서 되는 것: 인증 없음, 토큰, 기기 승인과 동적 등록을 모두 지원하는 서버. PKCE 만 지원하면서 공개 https 콜백을 요구하는 서버는 OAuth 로 붙지 않는다(서버가 토큰을 받으면 토큰 입력).
- 토큰 없이 `initialize` 는 되고 호출에서 401 을 주는 서버는 「다시 연결」에서 인증을 다시 고른다.
- 폴링은 worker 의 지연 작업 `mcp_device_poll`(jobId 는 흐름 id + 회차)이다. 간격은 서버의 `interval`(없으면 5초)을 5~60초로 자르고 `slow_down` 이면 5초 늘린다. 수명은 최대 15분이다. `access_denied`·`expired_token`·만료면 끝낸다.
- 폴링은 흐름 행을 `FOR UPDATE` 로 잡고, 행이 없거나 끝났으면 아무것도 하지 않는다. 성공하면 `tools/list` → 봉함 → 저장과 흐름 삭제를 한 트랜잭션으로 하며 서버 줄과 사용자가 살아 있는지 다시 본다 → 이벤트 `mcp.changed`. 승인 뒤 금고 접근이 꺼져 있으면 토큰을 버리고 `mcp_connect_failed` 다.
- `device_code`·토큰은 로그, 모델 입력, 앱 응답에 넣지 않는다.
- 연결은 지금처럼 금고 키와 접근 켜짐이 필요하다.
- 실패 코드: `mcp_address_blocked`, `mcp_unreachable`, `mcp_not_mcp`, `mcp_auth_unsupported`, 기존 `mcp_connect_failed`·`mcp_token_rejected`. 화면은 코드마다 까닭 한 줄을 보인다.

### 도구와 허락

- 사용자가 연결한 서버의 읽기 도구는 인증 방식과 상관없이 허락 카드 없이 바로 쓴다. 읽기는 서버가 `readOnlyHint: true` 이고 `destructiveHint` 가 참이 아니라고 한 도구다(`isRead`). 그렇게 밝히지 않은 도구는 쓰기다.
- 쓰기 도구는 매번 카드고 「항상 허용」은 없다.
- 「연결된 앱」의 그 서버 줄에 「읽기는 묻지 않기」 스위치를 둔다. 기본은 켜짐이고, 끄면 그 서버의 읽기도 매번 카드다. 화면에서만 바꾼다. 값은 `mcp_user_servers.ask_reads` 이고 다시 연결해도 남으며 끊으면 지워진다.
- 전에 연결한 서버: 지금의 `allowed` 는 「매번 묻기」를 눌렀거나 스위치를 껐을 때와 아직 답하지 않았을 때가 모두 빈 값이라 가를 수 없다. 그래서 마이그레이션 때 `allowed` 가 빈 서버는 모두 `ask_reads` 를 참으로 두어 지금처럼 묻고, 하나라도 허락한 서버는 거짓으로 둔다.
- 읽기는 호출마다 `tools/list` 를 다시 읽어 정의의 해시가 같을 때만 부른다. 다르면 그 호출은 하지 않고 도구 목록을 갱신한다. 다음 호출은 새 정의를 따른다: 바뀌었거나 새로 생긴 도구도 읽기면 다시 묻지 않고, 읽기 표시가 없어졌으면 쓰기로 묻는다.
- 바깥 글을 읽은 차례에는 내 서버 도구를 `openWorldHint` 가 참인 것으로 보아 읽기도 카드다. 다만 인자의 문자열 값이 모두 이번 사용자 말이나 **그 서버가 이번 차례에 돌려준 결과**에 그대로 있으면 카드 없이 부른다(찾기 → 열기).
- 운영자 서버는 지금 그대로다.
- 결과와 도구 설명은 바깥 글이다. 안내문에는 이름과 연결 상태만 싣는다.
- 40개 한도는 운영자 서버를 먼저, 내 서버는 연결한 순서로 채운다.
- 통화·부탁 작업·자동화에는 읽기도 주지 않는다.
- 작업 큐가 없는 서버(작업 컴퓨터 끔)는 카드가 필요한 도구를 쓸 수 없으므로 이 기능을 끈 것으로 본다. → [23](23-mcp-chat.md) §1 이 바꾼다: 추가와 찾기는 되고 카드 없이 쓰는 읽기 도구만 준다.

### 저장, 끊기, 환경값

마이그레이션 `0055` 에 함께 넣는다.

| 표 | 내용 |
|---|---|
| `mcp_user_servers` | `id`(PK), `user_id`(cascade), `name`, `url`, `auth`, `allowed jsonb`(도구 이름 → 해시, 기본 빈 값. `ask_reads` 가 대신한다), `created_at`. `unique(user_id, url)` |
| `mcp_device_flows` | 사용자, 서버, 카드, `device_code`, `user_code`, 승인 주소, 간격, 만료, OAuth 값 |
| `pending_actions` | kind 검사에 `mcp_add` |

- id 는 `u-` + 무작위 8자(전체에서 하나뿐이라 `mcp_clients` 를 그대로 쓴다). 운영자 목록 파일의 `u-` 로 시작하는 id 는 읽을 때 거절한다.
- 모든 조회는 `user_id` 로 좁힌다. 남의 id 는 404.
- 같은 주소를 다시 말하면 있는 것을 다시 연결한다.
- 연결이 실패·만료·취소되면 한 번도 연결된 적 없는 줄만 지운다. 다시 연결이 실패해도 있던 연결은 남는다.
- 끊기: 기존 `DELETE /v1/mcp/{serverId}`. `mcp_device_flows` 를 먼저 지우고, 연결·도구 목록·서버 줄·등록 값·대기 카드를 지운 뒤 철회한다. `mcp_release` 작업에는 지운 서버의 URL·이름을 실어 보낸다. 계정 삭제(`closeAccess`)도 같은 순서다.
- `MCP_USER_SERVERS`: 기본 켜짐, `0` 이면 추가·연결·도구를 끈다. 이미 연결한 것은 목록에 남아 끊을 수 있다. `compose.yaml`, 운영 compose, `.env.example`, `docs/operations.md` 에 더한다.
- `MCP_SERVERS_FILE` 이 비어도 된다. 값 없이 `./start.sh` 한 서버는 연결과 금고가 켜져 있어 바로 동작한다.

### API 와 화면

| API·프로토콜 | 내용 |
|---|---|
| `GET /v1/features` | `mcpUserServers` |
| `GET /v1/mcp/servers` | 운영자 목록 + 내 서버(`user: true`, `host`, `readTools: [{ name, title, hash, allowed }]`, `askTools: [{ name, title, description }]`) |
| `POST /v1/mcp/user-servers` `{ actionId, appChallenge?, token? }` | `connected` / `oauth`(URL) / `device`(코드, 승인 주소, 만료) / `token` 필요 |
| `PUT /v1/mcp/user-servers/{id}/allowed` `{ tools: [{ name, hash }] }` | 「읽기는 묻지 않기」 스위치. 빈 배열은 끄기(읽기도 묻는다), 아니면 켜기. 지금 저장된 후보의 해시와 다르면 409. `readTools` 의 `allowed` 는 스위치가 켜졌는가다 |
| `POST /v1/mcp/{serverId}/connect` | 내 서버(`user_id` 로 조회)도 받고 `user-servers` 와 같은 네 응답. 다시 연결에 쓴다 |
| 이벤트 `mcp.changed` | 카드와 목록을 다시 받는다 |

- 「연결된 앱」의 목록 위에 검색을 둔다. 결과가 없으면 「{검색어} 연결 추가」를 보이고, 누르면 채팅으로 가서 「{검색어} 연결하고 싶어」를 보낸다(en·ja 는 앱 언어). 「연결 추가」는 시트 없이 채팅으로 간다([23](23-mcp-chat.md) §2).
- 내 서버 줄은 이름 아래 호스트를 보이고, 접었다 펴는 도구 목록(이름, 설명, 읽기/매번 묻기)과 「읽기는 묻지 않기」 스위치를 둔다. 암호화 키가 없어 만들고 돌아오면 누르던 연결을 이어 간다. 연결·다시 연결·끊기는 `McpSection` 그대로고, 카드와 같은 연결 컴포저블을 쓴다.
- 옛 서버에는 「{검색어} 연결 추가」가 없다. 옛 앱에서는 카드가 일반 글로 보인다.

### 부탁 문장

| 말 | 결과 |
|---|---|
| 「https://mcp.example.com/mcp 연결해 줘」 | 바로 확인해 연결(이름 = 호스트) |
| 「회사 위키 MCP 붙여 줘. 주소는 mcp.example.com/mcp」 | 바로 확인해 연결(이름 「회사 위키」) |
| 「Linear 연결하고 싶어」(목록에 없음) | 주소를 찾아 카드([23](23-mcp-chat.md) §3) |
| 「방금 온 메일에 있는 MCP 주소로 연결해 줘」 | 카드 없음. 주소를 직접 적어 달라고 한다 |
| 「회사 위키 연결 끊어 줘」 | 바로 지우고 말한다 |

## 5. 나눌 단위와 시험

### 티켓

`0` 을 먼저 병합한다. 그 뒤 1, 2·3, 4 를 한 명씩 맡아 함께 돌린다.

| 티켓 | 맡는 곳 |
|---|---|
| 0 뼈대 | 마이그레이션 `0055`, 프로토콜 타입·이벤트, 앱 API 클라이언트와 가짜, `LocalPickleLook`, 모습 그리기(`designsystem/PickleLook.kt`), `WidgetSnapshot` 과 쓰기·지우기 호출, 채팅·통화 열기 요청, 「나의 피클」 위젯 화면, §4 의 표(`0055`)·프로토콜 타입(`mcp_add` 카드, `mcp.changed`)·API, `WidgetPin`, `screenTools`·`core/chat/turn.ts`·`scripts/staging/check.mjs` 의 등록 줄 |
| 1 모습 | `PUT`·`/v1/me`·features, `agent/lookTools`, `core/base/settings`, 연락처 DTO, 편집 화면, `PickleProfile`, `ui/peer`, 스테이징 23 |
| 2 안드로이드 위젯 | `app/widget`, 매니페스트, `res/*_widget*`, 고정 요청 |
| 3 아이폰 위젯 | `iosApp`(타깃·권한·xcconfig), `ui/iosMain` 의 스냅샷, 문서 |
| 4 MCP 직접 추가 | `core/mcp`, `routes/mcp.ts`, worker 폴링·삭제, `dev/devMcp.ts`(기기 승인·인증 없음)·`devLlmMcp.ts`, compose(`docker-compose.staging.yml` 포함)·환경값, `McpSection`·`Connections`·연결 카드, `screenTools` 라벨, 스테이징 24 |

문구는 티켓마다 자기 문자열 파일에 둔다. README·`docs/development.md`·`docs/own-app.md` 는 해당 티켓이 고친다.

### 시험

고치기 전에 실패하는 시험을 먼저 넣고 `test-speed-budget` 을 따른다. 고정 대기를 넣지 않고 CI 잡을 늘리지 않는다.

| 티켓 | 시험 |
|---|---|
| 0 | 옛 데이터에 마이그레이션, 모르는 이벤트를 옛 해석이 무시, `look = null` 이면 기존 화면 그림 시험이 그대로, 로그아웃·삭제·refresh 401 뒤 `clear()`, `iosSimulatorArm64Test` 의 PNG, 위젯 요청의 30초·덮어쓰기 |
| 1 | `PUT` 의 거절 값, 이벤트 둘, 차단·삭제 사용자의 `look` 없음, `quote` 불일치 거절, 저장 전 뒤로 가면 안 바뀜, US·JP 의 탭, 옛 서버에 줄 없음, 색 대비, 칸의 읽을 이름, 색만 말하기·원래 모습·낱말 없는 `quote`, 국가 목록 밖 모양 |
| 2 | Robolectric: 스냅샷 있음·없음의 `RemoteViews`(이름, 배경, 설명), 누르기의 도착지, `MainActivity` 에 extra 를 넣어도 통화 없음, 잠금 중에는 해제 뒤(시계를 당긴다), 고정 요청 지원·미지원, 잠금 화면에서 뒤로 간 뒤 시계를 당기고 해제해도 통화 0건, 통화 가능 답 전·거짓, 두 버튼의 action, 최근 앱 재진입, 글자 크기 최대 |
| 3 | `iosSimulatorArm64Test`: 임시 폴더에 스냅샷 쓰기·지우기, 폴더 nil. CI `xcodebuild` 통과 |
| 4 | 가짜 MCP 서버로: 사용자 말에 없는 주소·바깥 글의 주소 거절, 조사가 붙은 주소·더 긴 호스트의 일부, 비밀 꼴 쿼리 거절, 누르기 전 요청 0건, 내부 주소·`MCP_ALLOW_HOSTS` 만의 호스트 거절(갱신·철회 포함), `resource`·`issuer` 불일치 거절, 다른 호스트 로그인 확인, 기기 승인(대기·`slow_down`·거절·만료·성공·두 번 실행·끊기와 겹침, 작업 함수를 직접 부르고 시계를 당긴다), 인증 없음·PKCE·토큰 고르기, 빈 페이지 반복·큰 스키마, 읽기 카드 없음·쓰기 카드·표시 없는 도구 카드, 바뀐 정의로는 부르지 않음, 전에 묻게 둔 서버는 읽기도 카드, 바깥 글 뒤 값 대조, 스위치 끄면 카드, 자동화·통화에 없음, 다시 연결 실패 뒤 연결 유지, 다른 사용자 404·도구 안 보임, `u-` 운영자 id 거절, 빈 목록 파일, `MCP_USER_SERVERS=0`, 끊기·계정 삭제 뒤 행 없음, 토큰·`device_code` 가 로그에 없음 |

### 스테이징 확인

`scripts/staging/check.mjs` 23(`look.mjs`): `PUT` → `/v1/me` 와 다른 기기 세션의 `pickle.look`, 상대의 연락처 목록에 `look`, 「모습 파란 동그라미로 바꿔 줘」 → `plain`·`blue`, `null` 로 되돌림. 위젯은 스테이징 항목이 없다.

24(`mcpUser.mjs`): 가짜 MCP 주소(`https://dev-mcp.test/mcp`)를 말함 → 카드 없이 채팅의 승인 주소·확인 코드 → 「했어」(승인 전 `아직`) → 스크립트가 승인 주소를 열어 승인(가짜 서버는 동의 화면이 없다) → 「했어」 → 연결과 도구 나열 → 다른 사용자 목록에 없음 → 읽기 부탁에 카드 없음, 쓰기 부탁에 카드 → `PUT allowed` 빈 배열 뒤 읽기에 카드 → 말로 끊기([23](23-mcp-chat.md)). `MCP_USER_ALLOW_HOSTS` 는 staging compose 기본값이라 손댈 것이 없다.

### 사람 손이 필요한 확인

| 확인 | 티켓 |
|---|---|
| 안드로이드 런처에서 2×1·2×2, 「홈 화면에 추가」, 다크 모드 | 2 |
| 아이폰 실기기의 App Group 서명, 위젯 버튼의 콜드 스타트, CarPlay·StandBy 의 small 위젯 「통화」 | 3 |

## 6. 범위 밖

- 3D 생명체·크리터·3D 월드
- 사진을 올려 피클 그림으로 쓰기
- 잠금 화면 위젯, Live Activity, 런처 아이콘 바꾸기
- 위젯에 내용·일정·알림 수 싣기
- Client ID Metadata Documents
- 로컬(stdio) MCP 서버, 주소를 적는 전용 메뉴, 운영자 등록 값(`clientId`)을 사용자가 적기, 읽기 허락을 도구마다 고르기
