# Kotlin Multiplatform 이전 조사

기준: main `8485dad3`, 2026-12-27. 명세는 [docs/spec/13](../spec/13-multiplatform.md).

## 파일 분류

- 컴파일: designsystem·interpreter 를 KMP 로 바꿔 Android·iOS 시뮬레이터로 컴파일해 센 값.
- 검색: import·플랫폼 API 검색으로 나눈 **추정**. 컴파일하면 「고치면 공통」이 늘 수 있다.
- 칸은 `파일 / 줄`. 테스트는 Robolectric·MockWebServer·파일을 쓰면 안드로이드에 남는 것으로 셌다.

공통 코드로 갈 수 있는 소스(그대로 + 고치면)는 189개 중 159개(84%), 줄로는 92%다. 그대로 되는 것은 16%(줄)뿐이다.

### 소스(main·debug)

| 모듈 | 근거 | 그대로 공통 | 고치면 공통 | 플랫폼마다 | 합계 |
|---|---|---|---|---|---|
| app | 검색 | 18 / 1,282 | 69 / 14,386 | 23 / 1,665 | 110 / 17,333 |
| designsystem | 컴파일 | 6 / 547 | 8 / 1,324 | 0 / 0 | 14 / 1,871 |
| interpreter | 컴파일 | 6 / 407 | 4 / 514 | 0 / 0 | 10 / 921 |
| protocol | 검색 | 18 / 1,430 | 19 / 2,776 | 0 / 0 | 37 / 4,206 |
| storage | 검색 | 0 / 0 | 0 / 0 | 5 / 312 | 5 / 312 |
| vault | 검색 | 5 / 455 | 6 / 737 | 2 / 140 | 13 / 1,332 |
| **합계** | | **53 / 4,121** | **106 / 19,737** | **30 / 2,117** | **189 / 25,975** |
| **비율(파일·줄)** | | 28% · 16% | 56% · 76% | 16% · 8% | |

### 테스트

| 모듈 | 근거 | 그대로 공통 | 고치면 공통 | 플랫폼마다 | 합계 |
|---|---|---|---|---|---|
| app | 검색 | 0 / 0 | 11 / 1,184 | 59 / 11,085 | 70 / 12,269 |
| designsystem | 검색 | 0 / 0 | 4 / 172 | 1 / 66 | 5 / 238 |
| interpreter | 검색 | 0 / 0 | 2 / 162 | 3 / 295 | 5 / 457 |
| protocol | 검색 | 0 / 0 | 7 / 245 | 14 / 2,276 | 21 / 2,521 |
| storage | 검색 | 0 / 0 | 0 / 0 | 2 / 119 | 2 / 119 |
| vault | 검색 | 0 / 0 | 4 / 689 | 3 / 115 | 7 / 804 |
| **합계** | | **0 / 0** | **28 / 2,452** | **82 / 13,956** | **110 / 16,408** |
| **비율(파일·줄)** | | 0% · 0% | 25% · 15% | 75% · 85% | |

## 의존성

버전는 Maven Central·Google Maven·GitHub 에서 2026-12-27 에 확인했다. iOS 지원은 배포된 아티팩트(`iosSimulatorArm64` 변형)로 봤다.

| 것 | 지금 | 최신 안정 버전 | iOS | 이전 때 |
|---|---|---|---|---|
| Compose Multiplatform | — | 1.13.0 (Kotlin 2.4 이상) | 된다 | 1.11.1 로 시작한다([확인](#cmp-1111-확인)) |
| Kotlin | 2.4.21 | 2.5.0 | 된다 | 2.4.21 유지 |
| Android Gradle Plugin | 9.5.3 | 9.5.3 | — | `com.android.kotlin.multiplatform.library` |
| OkHttp | 5.3.2 | 5.5.1 | 없다 | Ktor 3.6.3 (`darwin`, WebSocket 있음) |
| kotlinx.serialization | 1.12.0 | 1.13.0 | 된다 | 그대로 |
| kotlinx.coroutines | 1.11.0 | 1.11.0 | 된다 | 그대로 |
| kotlinx-datetime | — | 0.9.1 | 된다 | java.time 자리 |
| lifecycle-runtime-compose | androidx | JetBrains 2.11.0 | 된다 | 바꾼다 |
| 화면 이동·이미지 로더·로컬 DB·QuickJS | 안 씀 | | | 넣지 않는다 |
| BouncyCastle | 1.87 | | 없다 | 안드로이드에 남김. iOS 는 OpenSSL 3 |
| cryptography-kotlin | — | 0.6.0 | 된다 | 쓰지 않는다. libcrypto 를 직접 빌드한다 |
| zxing | 3.5.3 | | 없다 | 만들기는 qrose 1.3.1, 읽기는 플랫폼 |
| LiveKit | Android 2.32.0 | Swift 2.21.0 | Swift SDK | Swift 에서 구현 |
| Firebase Messaging | BOM 35.3.0 | iOS SDK 13.3.0 | Swift SDK | FCM 경유 APNs |
| Block Store·ML Kit·Custom Tabs·BiometricPrompt | Google·androidx | | 없다 | 어댑터 |
| WebRTC (직접 조작) | 서버 페이지를 WebView 로 | | WKWebView | 하위 요청 막기 방식이 달라 다시 확인 |
| Robolectric | 4.18.1 | 4.18.1 | 없다(JVM) | 안드로이드 테스트에 남김 |
| Compose UI 테스트 | androidx | `ui-test` 1.13.0 | 된다 | 새 공통 테스트만 |

## 보관함 암호 실험

macOS 에서 upstream 테스트 벡터(고정 커밋)로 돌린 결과다.

| 방법 | 명령 5건의 캡슐·암호문·Ed25519 서명 |
|---|---|
| OpenSSL 3 (`OSSL_HPKE_CTX_set1_ikme`) | 5/5 바이트까지 같다 |
| CryptoKit | 서명은 검증되지만 값이 다르고 매번 바뀐다. HPKE 는 열기만 맞고 씨앗을 못 넣는다 |

libsodium 은 HPKE 가 없어 조립해야 하므로 쓰지 않는다.

iOS 시뮬레이터(iosSimulatorArm64)에서는 OpenSSL 3.5.10(공식 소스, SHA-256 고정)으로 기존 보관함·PC 벡터와 바이트가 같다(테스트 47개 통과). ios_arm64 는 링크까지 했고 실행하지 않았다. 직접 빌드한 `libcrypto.a` 는 ios_arm64 8.6 MB, 빌드는 두 타깃에 35초 안팎이다. openssl3-prebuilt 0.6.0 에 든 것은 OpenSSL 3.6.0 이라 뒤의 보안 릴리스가 빠져 있어 쓰지 않는다.

## 시제품

`protocol` 대신 카드를 띄우는 데 필요한 `interpreter` 와 `designsystem` 을 바꿨다.

| 본 것 | 결과 |
|---|---|
| iOS 27.0 시뮬레이터에 권한 카드 | 떴다. Pretendard 굵기, 한글, 이모지가 보인다 |
| 입력칸과 키보드 | 키보드가 뜨면 입력칸이 위로 올라간다. 미리 넣은 한글은 보인다 |
| 한글 자모 조합 입력, 손가락 스크롤 | **못 봤다**(화면 잠금). 스크롤은 코드로 움직였다 |
| 안드로이드 `assembleProdDebug` | 아래를 고친 뒤 통과 |
| designsystem·interpreter 테스트 | 통과 |
| protocol·storage·vault 테스트 200개 | 통과 (compileSdk 37.2(설치한 플랫폼)) |
| app 테스트 | **실패**. 힙 부족으로 끝까지 돌지 못했다 |
| lint, 화면 캡처 비교, 에뮬레이터 실행 | 하지 않았다 |

안드로이드에서 고쳐야 했던 것:

- CMP 1.13.0 이 androidx Compose 1.13.0·Material3 1.5.0·core 1.19.0 을 끌어온다. compileSdk 37.1 이상이 필요하다.
- Material3 1.5.0 의 값 방식 `Slider` 에는 `thumb`·`track` 이 없다(사용 기록 화면).
- 그림 리소스가 `Int` 에서 `DrawableResource` 로 바뀐다(app 화면·테스트 여러 곳).

app 테스트 실패: 기본 힙에서 `OutOfMemoryError`, 2 GB 로 늘려도 Full GC 만 돌았다. 힙에는 Compose 스크롤 동작이 띄운 코루틴이 560만 개 쌓여 있었다. 원인은 [아래](#cmp-1111-확인). 바꾸지 않은 main 에는 이 증상이 없다.

그 밖에 나온 것:

- `TokenOnlyTest` 는 `src/main`·`src/debug` 만 본다. 모듈을 `commonMain` 으로 옮기면 **통과한 채로 검사에서 빠진다.**
- 숨은 글자를 드러내는 `Code.kt` 는 `java.lang.Character` 에 기댄다. 시제품의 iOS 구현은 빈 구현이다. 같은 벡터로 판정을 맞춰야 한다.

## CMP 1.11.1 확인

CMP 1.11.1·material3 1.9.0, compileSdk 36, 지금의 `Slider` 를 그대로 둔 구성이다(시제품의 designsystem·interpreter KMP 위에서).

| 확인(`cd android && ./gradlew --no-daemon …`) | 결과 |
|---|---|
| `:app:dependencies --configuration prodDebugRuntimeClasspath` | 해석됨. androidx Compose 1.10.3 → 1.11.2, Material3 1.4.0, core 1.16.0 |
| `:app:assembleProdDebug` | 통과 (designsystem·interpreter·app 컴파일) |
| `:designsystem:testAndroidHostTest :interpreter:testAndroidHostTest :protocol:testDebugUnitTest :vault:testDebugUnitTest :storage:testDebugUnitTest` | 통과 |
| `:app:testProdDebugUnitTest` | **실패** |
| 같은 태스크, 바꾸지 않은 main | 548개 중 547개 통과, 1개는 `waitUntil` 5초 초과(`TakeoverPhoneScreenshotTest.직접_하기`). 메모리 부족 없음 |

app 테스트에서 막는 것:

- `AccountLoginScreenTest.큰_글씨_화면`(320×480 dp, 글자 2배): 첫 `performScrollTo`·`performClick` 구간에서 `OutOfMemoryError`.
- 그 테스트를 건너뛰면 `AutomationsScreenTest.연결하고_돌아오면_이어서_켠다` 가 단언에서 실패하고, `ConnectScreenTest` 에서 다시 `OutOfMemoryError` 로 JVM 이 죽는다. 그 뒤의 테스트는 돌지 않았다(548개 중 152개까지).

원인(CMP 없이 androidx Compose BOM 만 2026.05.01 로 올려도 같다):

- 화면 테스트가 v1 규칙에 `StandardTestDispatcher` 를 effect 컨텍스트로 넘긴다. ui-test 1.10.3 은 idle 검사 때 그 스케줄러를 실행했고, 1.11 의 v1 규칙은 실행하지 않는다.
- `performScrollTo` 는 대상이 보일 때까지 `ScrollBy` 를 되풀이한다. `ScrollBy` 가 띄운 코루틴이 실행되지 않아 스크롤이 움직이지 않고, 반복마다 코루틴이 하나씩 쌓인다.
- `junit4.v2` 규칙으로 바꾸면 사라진다. 앱 코드에는 이 디스패처가 없어 실제 앱의 문제가 아니다.

스크롤을 고치고 나면 `TakeoverTest` 의 창 초점 테스트 하나가 더 실패한다. Compose 1.11 이 창 초점을 뷰의 `onWindowFocusChanged` 대신 `ViewTreeObserver` 로 받기 때문이고, 테스트를 `ViewRootImpl` 을 거치게 고치면 통과한다.

`TakeoverPhoneScreenshotTest.직접_하기` 의 시간 초과는 버전을 올리기 전의 main 에서도 이 mac 에서 났고, GitHub Actions 의 `pr-check` 에서는 보이지 않는다.

## 파일 목록


- **app main · 그대로 공통**: AccountLogin 101, EmailStep 28, LoginWays 38, call/CallController 211, call/CallTransport 24, call/PhoneCallController 340, live/LiveCalls 174, ui/CardHold 100, ui/CenteredState 32, ui/DigitGroups 34, ui/IntroFrame 50, ui/Korean 11, ui/peer/ContactsUi 29, ui/peer/LeaveGuard 14, ui/peer/PeerCardActions 10, ui/peer/PeerTalkScreens 20, ui/proactive/ProactiveCards 25, ui/proactive/ProactiveUi 41
- **app main · 고치면 공통**: AppController 626, ServerConfig 9, live/Takeovers 99, push/TaskDonePush 83, ui/AccessLogScreen 405, ui/AccountLoginScreen 149, ui/ArchiveScreens 278, ui/AuthScreens 106, ui/BirthDateInput 40, ui/BundleCardFrame 36, ui/CardFields 96, ui/ChatCards 427, ui/ChatList 457, ui/ChatScreen 421, ui/ChatSeen 34, ui/ConnectedApps 168, ui/EmailScreens 237, ui/KeySetupScreen 183, ui/MyScreens 452, ui/OnboardingScreens 146, ui/PcAppSection 85, ui/PcCommandCard 353, ui/PcScreenCard 262, ui/PcScreens 467, ui/PermissionScreen 139, ui/PickleRoot 84, ui/SignIn 87, ui/TaskCardView 122, ui/TypingIndicator 65, ui/VaultCards 431, ui/VaultItems 447, ui/call/CallChat 89, ui/call/CallEntry 82, ui/call/CallScreen 200, ui/call/PhoneCallCard 59, ui/call/PhoneQuestionCard 123, ui/call/PhoneRecords 315, ui/call/PhoneScreen 228, ui/call/Voice 93, ui/live/TakeoverCard 129, ui/live/TakeoverScreen 404, ui/peer/AddContact 230, ui/peer/ContactDetail 299, ui/peer/ContactsTab 138, ui/peer/InviteLinks 147, ui/peer/PeerErrandScreen 340, ui/peer/PeerInboxScreen 116, ui/peer/PeerPages 237, ui/peer/PeerParts 123, ui/peer/PeerTalkHost 134, ui/peer/PeerUiParts 94, ui/peer/ProposalLines 86, ui/proactive/Automations 416, ui/proactive/BriefingCard 39, ui/proactive/CalendarAddCard 60, ui/proactive/ConnectCard 58, ui/proactive/ConnectConsent 185, ui/proactive/ConnectOverlay 66, ui/proactive/Connections 299, ui/proactive/Explore 290, ui/proactive/Memories 290, ui/proactive/NaverConnect 221, ui/proactive/OfferCard 88, ui/proactive/PickleProfile 61, ui/proactive/ScheduleBubble 104, ui/proactive/Schedules 508, vault/CardNumbers 82, vault/Vault 746, vault/VaultApi 213
- **app main · 플랫폼마다**: MainActivity 114, PickleApp 159, TimeZoneReport 75, call/CallService 73, call/LiveKitCallTransport 89, debug/BundlePreviewActivity 65, debug/DesignPreviewActivity 179, push/BriefingNotice 12, push/ConnectionNotice 15, push/DeviceBlock 22, push/Fcm 32, push/Notice 6, push/PhoneNotice 22, push/PushNotifier 204, push/ScheduleNotice 16, ui/ArtifactIo 88, ui/DeviceUnlock 83, ui/SecureInput 149, ui/SystemBars 25, ui/live/LiveWeb 157, ui/peer/GmsQrScanner 32, ui/peer/SeenRecords 27, vault/PendingKey 21
- **app test · 고치면 공통**: AccountLoginTest 65, AppControllerTest 276, BirthDateInputTest 48, DigitGroupsTest 38, EmailLoginTest 88, KoreanTest 21, LiveGesturesTest 131, LoginWaysTest 27, OnboardingControllerTest 223, ServerConfigTest 16, VaultTest 251
- **app test · 플랫폼마다**: AccountLoginScreenTest 109, ArchiveMyScreenshotTest 131, ArchiveScreenTest 213, AuthScreensTest 99, AutomationsScreenTest 261, AutomationsScreenshotTest 141, BriefingTest 73, CalendarAddCardTest 74, CallPermissionTest 191, CallTest 230, CardHoldTest 119, CardScreenshotTest 105, ChatCallTest 200, ChatCardsTest 156, ChatScreenTest 507, ChatScreenshotTest 143, ComponentScreenshotTest 151, ComponentTest 59, ConnectScreenTest 204, ContactsScreenTest 369, ContactsScreenshotTest 230, ExploreTabTest 132, FakeVault 316, LargeTextTest 80, LaunchModeTest 32, MemoriesScreenTest 188, MyScreenTest 269, NotificationAskTest 79, NotificationDeviceTest 90, OfferCardTest 77, OnboardingScreensTest 154, OverlayScreenTest 53, PcCardTest 309, PcScreenCardTest 297, PcScreenTest 417, PeerDuplicateCards 54, PeerTalkScreenTest 406, PhoneCallTest 464, PhoneRecordsTest 374, PickleVoiceTest 73, ProactiveScreenshotTest 219, ProactiveShellTest 137, PushTest 295, QrScannerTest 34, SchedulesScreenTest 202, ScreenThreadTest 32, StartScreenshotTest 109, SystemBarTest 31, TabBarTest 38, TakeoverPhoneScreenshotTest 321, TakeoverTest 374, TestServer 121, TimeDialogTest 63, TimeZoneReportTest 69, TypingIndicatorTest 52, UpgradeCompatTest 62, VaultScreenTest 1025, VaultScreenshotTest 229, debug/DesignPreviewScreenshotTest 43
- **designsystem main · 그대로 공통**: Color 188, LargeText 36, Markdown 93, PickleText 90, RecoveryCodes 16, Tokens 124
- **designsystem main · 고치면 공통**: Buttons 177, Cards 125, Code 130, PickleIcons 59, PickleTheme 62, States 354, Structure 358, Type 59
- **designsystem test · 고치면 공통**: ContrastTest 42, KeepWordsTest 29, MarkdownTest 54, RevealTest 47
- **designsystem test · 플랫폼마다**: TokenOnlyTest 66
- **interpreter main · 그대로 공통**: Bundle 50, ExprErrors 7, ExprParser 190, Resolve 76, Template 49, Value 35
- **interpreter main · 고치면 공통**: ExprEval 76, ExprFunctions 81, ServerClock 25, Vocabulary 332
- **interpreter test · 고치면 공통**: BundleFixturesTest 102, ExpressionFixturesTest 60
- **interpreter test · 플랫폼마다**: CardRowLayoutTest 60, Fixtures 32, TaskCardScreenTest 203
- **protocol main · 그대로 공통**: ArchiveEngine 170, AuthMethods 19, BundleStore 52, CallsApi 28, CardTracker 37, Chat 151, ChatWaiting 16, JsonPatch 85, LiveView 283, MemoriesApi 24, Outbox 23, PasswordAuth 41, PeerTalk 128, PendingActionsApi 7, ProactiveServer 6, RulesApi 26, SessionManager 215, Wire 119
- **protocol main · 고치면 공통**: AppVerifier 20, AuthLink 45, AutomationsApi 128, ChatEngine 699, ChatTransport 77, ConnectFlow 195, ConnectionsApi 85, ContactLink 35, ContactsApi 207, ExploreApi 36, PcLinks 240, PcScreen 157, PcSigning 169, PcsApi 210, PhoneCallsApi 82, PickleApi 221, PickleHttp 10, SchedulesApi 134, VoiceApi 26
- **protocol test · 고치면 공통**: AppVerifierTest 25, AuthLinkTest 47, ChatWaitingTest 51, ContactLinkTest 22, JsonPatchTest 53, PeerTalkTest 12, SchedulesTest 35
- **protocol test · 플랫폼마다**: ArchiveEngineTest 180, AutomationsTest 67, BundleStoreTest 94, ChatEngineTest 716, ChatOfflineStartTest 113, ConnectFlowTest 143, ContactsApiTest 60, LiveViewEngineTest 303, OkHttpChatTransportTest 78, PcLinksTest 186, PcScreenSigningTest 105, PcSigningTest 101, PickleHttpTest 26, SessionManagerTest 104
- **storage main · 플랫폼마다**: KeystorePhoneKey 49, SecretBox 56, SharedPrefsOutboxStore 49, SharedPrefsPcStore 38, SharedPrefsSessionStore 120
- **storage test · 플랫폼마다**: SharedPrefsOutboxStoreTest 39, SharedPrefsSessionStoreTest 80
- **vault main · 그대로 공통**: Bind 40, BlockStore 60, Commands 213, ListRequests 81, NodeVerifier 61
- **vault main · 고치면 공통**: AccessLog 302, AccountKeys 62, Encoding 54, MasterKeyStore 100, Records 105, Values 114
- **vault main · 플랫폼마다**: PlayBlockStore 52, Primitives 88
- **vault test · 고치면 공통**: AccessLogTest 298, BackedUpMasterKeyStoreTest 99, CommandsTest 155, KeysAndRecordsTest 137
- **vault test · 플랫폼마다**: LeakTest 28, MasterKeyStoreTest 63, Vectors 24
