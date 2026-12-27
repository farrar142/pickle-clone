# 13. 안드로이드·아이폰 공통 코드 (Kotlin Multiplatform)

안드로이드 앱을 Kotlin Multiplatform + Compose Multiplatform 으로 옮겨 코드 하나로 안드로이드와 아이폰을 지원한다. 조사 수치와 파일별 분류는 [docs/research/kmp-migration.md](../research/kmp-migration.md).

## 정한 것

- 유료 Apple Developer 계정 없이 시작한다. 구현과 확인은 iOS 시뮬레이터로 끝까지 한다. 유료 계정이나 실기기가 있어야 하는 것은 어댑터 뒤에 두고 마지막 단계 [「계정이 생기면」](#계정이-생기면)에 모은다.
- 아이폰 로그인·연결 콜백은 Universal Link(https)를 쓰고 최소 버전은 iOS 17.4 다. 앱 스킴 콜백은 개발용이며 서버 환경값으로만 켜지고 기본은 꺼져 있다. 앱은 플랫폼을 명시한다.
- 보관함 키를 QR 로 다른 기기에 옮기는 기능을 첫 버전에 넣는다.
- 통화와 연습 전화를 첫 버전에 넣는다.
- 보관함 키의 iCloud Keychain 동기화를 쓴다. 배포는 TestFlight 로 한다. 둘 다 유료 계정이 생긴 뒤의 일이다.

## 모듈

```mermaid
graph TD
  androidApp["app (Android 앱)"] --> ui
  iosApp["iosApp (Xcode 앱, Swift 셸)"] --> ui
  ui["ui (새 모듈: 화면·AppController·Vault)"] --> designsystem
  ui --> interpreter
  ui --> protocol
  ui --> vault
  ui --> storage
  interpreter --> designsystem
  ui --> platform["어댑터 인터페이스"]
```

| 모듈 | commonMain | androidMain | iosMain |
|---|---|---|---|
| protocol | 서버 API·대화 엔진·연결 흐름 | OkHttp 엔진 | Darwin 엔진 |
| vault | 키·기록·명령 | BouncyCastle, Keystore, Block Store | OpenSSL 3, Keychain |
| storage | 저장소 인터페이스 | 지금 구현 그대로 | Keychain·파일 |
| designsystem | 토큰·컴포넌트·글꼴·문구 | 글자 속성 | 글자 속성 |
| interpreter | 카드 해석기 | 서버 시계 | |
| ui | 화면 | | |
| app / iosApp | | 매니페스트·서비스·푸시 | 생명 주기·Swift 구현 |

`app` 은 안드로이드 앱 모듈로 남는다. applicationId, 서명, 컴포넌트 클래스가 여기 있다. `MainActivity` 와 컴포넌트 클래스는 `app` 에서 옮기지 않는다.

## 어댑터

| 어댑터 | 안드로이드 | 아이폰 | 같아야 하는 동작 |
|---|---|---|---|
| SessionStore·OutboxStore·PcStore | SharedPreferences | Keychain·파일 | 열지 못한 로그인 값은 지우고 다시 로그인 |
| SecretBox | Keystore AES-GCM | Keychain | 기기 밖으로 복사되지 않는다 |
| KeyWrapper (보관함 키 감싸기) | Keystore | Keychain + Secure Enclave | 사용자 id 별로 둔다 |
| BlockStore (기기를 바꿔도 남는 키) | Block Store | iCloud Keychain(계정이 생기면) | 서버 `key_id` 와 다르면 「키가 달라요」 |
| VaultCrypto | BouncyCastle | OpenSSL 3 | [보관함 암호](#보관함-암호) |
| PhoneKey (PC 명령 서명) | Keystore P-256 | Secure Enclave P-256 | 공개 키는 X.509 SPKI. Secure Enclave 의 X9.63 점은 SPKI 로 감싼다 |
| DeviceUnlock | BiometricPrompt | LocalAuthentication | 화면 잠금이 없는 기기는 통과 |
| SecureInput | `FLAG_SECURE`, 자동 채우기 제외, 키보드 학습 끔 | 자동 채우기·자동 고침 끔, 앱 전환 화면 가림 | 화면 캡처 막기는 아이폰에서 「안 됨」 |
| LoginBrowser | Custom Tabs + `intent://` | ASWebAuthenticationSession | 콜백 주소의 호스트가 서버와 같을 때만 받는다 |
| DeepLinks | App Links | Universal Links(계정이 생기면) | 같은 경로 |
| CallTransport | LiveKit Android | LiveKit Swift (Swift 에서 구현해 주입) | 같은 통화 상태 |
| LiveWebView (직접 조작) | WebView | WKWebView + 콘텐츠 규칙 목록 | 허용하지 않은 하위 요청은 막고, 페이지의 `window.PickleLiveNative` 를 같은 이름으로 낸다 |
| FileShare (저장·공유) | SAF·FileProvider | 공유 시트 | |
| QrScanner | ML Kit | AVFoundation | |
| Notifier·PushToken | FCM | APNs (FCM 경유, 계정이 생기면) | [푸시](#푸시) |
| SystemBars·TimeZoneWatcher | Window 속성, 브로드캐스트·JobService | UIKit, 앱이 앞으로 올 때 | |

QR 만들기(zxing)는 공통 라이브러리(qrose)로 바꾼다.

## 라이브러리

| 지금 | 바꿀 것 |
|---|---|
| OkHttp 5 | Ktor 3.6.3. 안드로이드는 OkHttp 엔진, 아이폰은 Darwin 엔진 |
| java.time | `kotlin.time` + kotlinx-datetime |
| java.security·javax.crypto (protocol) | vault 와 같은 암호 어댑터 |
| org.json (storage) | 안드로이드 구현 안에 남는다 |
| Android 문자열·그림·글꼴 리소스 | Compose Multiplatform 리소스. 알림·통화 서비스가 쓰는 것은 `app` 의 Android 리소스에 남긴다 |
| BitmapFactory | `decodeToImageBitmap` |

직렬화(kotlinx.serialization)와 코루틴은 그대로다. 로컬 DB, QuickJS, 화면 이동 라이브러리, 이미지 로더는 지금 앱에 없고 새로 넣지 않는다.

## 보관함 암호

- 안드로이드는 BouncyCastle 그대로, 아이폰은 OpenSSL 3 libcrypto 를 cinterop 으로 직접 부른다. HPKE·ChaCha20-Poly1305·HKDF·Ed25519·X25519·SHA-256·HMAC 가 libcrypto 하나에 있다. 난수와 폰 서명 키는 Apple Security 를 쓴다. 직접 만든 암호 구현은 쓰지 않는다.
- vault 는 `Primitives` 만 `expect`/`actual` 로 나눈다.
- libcrypto 는 OpenSSL 3.5 LTS 공식 소스를 SHA-256 으로 고정해 직접 빌드한다(지금 3.5.10). CI 는 빌드 스크립트 해시로 산출물을 캐시한다.
- 갱신: 3.5.x 의 새 릴리스를 고정한 판과 비교하는 일정 작업을 둔다. 판과 해시를 바꾸고 벡터 테스트를 돌린다.
- OpenSSL(Apache-2.0)을 `THIRD_PARTY_NOTICES.md` 와 앱의 고지에 넣는다.
- 키·평문 바이트는 쓰고 0 으로 지운다(`AccountKeys.close()`). libcrypto 의 키 객체는 해제 함수로 없앤다.
- 시험 벡터는 빌드할 때 `commonTest` 상수로 만들어 두 플랫폼에서 돌린다. 암호문·캡슐·서명이 바이트까지 같아야 하고, 두 플랫폼이 같은 입력을 같게 거절해야 한다.
- Secure Enclave·Keychain 은 키를 감싸고 폰 서명 키를 두는 데만 쓴다. Keychain 에 저장한 Secure Enclave 키와 접근 제어는 앱 번들에서 확인하고, 실기기 동작은 「계정이 생기면」에서 확인한다.

## 보관함 키 옮기기

새 기기(안드로이드·아이폰)가 키를 가진 기기에서 보관함 키를 받는다. 방향은 안드로이드 → 아이폰, 아이폰 → 안드로이드, 같은 플랫폼끼리 모두 같다. 암호 연산은 보관함이 이미 쓰는 HPKE(RFC 9180, X25519·HKDF-SHA256·ChaCha20-Poly1305) 다.

```mermaid
sequenceDiagram
  participant N as 새 기기
  participant S as 서버
  participant K as 키를 가진 기기
  N->>N: 일회용 X25519 키 쌍
  N->>S: 옮기기 요청 만들기 (5분)
  N->>K: QR (요청 id, 사용자 id, 공개 키)
  K->>K: 같은 계정·만료 확인, 생체 인증
  K->>S: HPKE 로 봉인한 키
  S->>N: 봉인한 키 (한 번)
  N->>N: 열고 key_id 가 서버와 같은지 확인한 뒤 저장
```

- 두 기기 모두 같은 계정으로 로그인해 있어야 한다. 새 기기의 「이 휴대폰의 암호화 키가 달라요」 화면에서 「다른 기기에서 가져오기」로 시작한다.
- 새 기기의 비공개 키는 메모리에만 둔다. 공개 키는 서버를 거치지 않고 QR 로만 건넨다. QR 화면은 `SecureInput` 을 쓴다.
- 키를 가진 기기는 QR 의 사용자 id 가 자기 계정과 같은지, 요청이 살아 있는지 확인하고, 「이 보관함 키를 새 기기에 보낼까요?」에 답하고 생체 인증을 거친 뒤에 보낸다. 봉인의 `aad` 에 사용자 id, 요청 id, `key_id` 를 넣는다.
- 요청은 5분 뒤 만료하고 한 번만 쓴다. 서버는 봉인한 키를 한 번 내주고 지운다. 어느 쪽에서든 취소할 수 있다.
- 새 기기는 열어 얻은 키의 `key_id` 가 서버에 등록된 값과 같을 때만 저장한다.

| 실패 | 동작 |
|---|---|
| 만료·취소·이미 쓴 요청 | 「다시 만들기」. 키는 바뀌지 않는다 |
| 다른 계정의 QR | 보내지 않고 알린다 |
| 보내는 기기의 키가 서버와 다름 | 보내지 않는다 |
| 열기 실패, `key_id` 불일치, 네트워크 끊김 | 받은 것을 버리고 다시 만든다 |

키를 옮기지 않고 「새 키 만들기」를 고르면 지금처럼 저장한 로그인·카드·비밀 정보가 모두 지워지고, 예전 기록을 읽을 수 없고, 연결한 서비스를 다시 연결해야 한다고 경고한 뒤 확인과 다시 로그인을 받는다([03 §2](03-vault.md)). 다른 기기는 「키가 달라요」가 된다.

키를 가진 쪽에는 카메라가 필요하다. 개발 빌드에는 QR 내용을 붙여 넣는 입력을 두어 시뮬레이터에서 두 방향을 모두 확인한다. 릴리스 빌드에는 넣지 않는다.

## 통화

- 첫 버전: 앱이 떠 있을 때의 통화와 연습 전화. 걸려 온 연습 전화는 지금처럼 서버 사건(`phone.changed`)으로 받는 화면이 열리므로 푸시 없이 된다.
- 앱이 꺼졌을 때 울리는 것은 「계정이 생기면」이다.
- 통화 중 앱을 나가도 이어지는 것은 배경 오디오 모드를 넣고, 실기기 확인은 「계정이 생기면」에서 한다.
- 시뮬레이터에서 확인하는 범위

| 것 | 시뮬레이터 | 근거 |
|---|---|---|
| 마이크 입력, 스피커 출력 | Mac 의 장치를 쓴다 | [Apple: 시뮬레이터 환경 설정](https://developer.apple.com/documentation/xcode/configuring-the-environment-of-a-simulated-device) |
| 카메라 내보내기 | 안 됨 (통화는 음성만 쓴다) | [LiveKit Swift SDK](https://github.com/livekit/client-sdk-swift#ios-simulator-limitations) |
| LiveKit 방 접속과 음성 왕복 | 아직 돌려 보지 않았다. 9단계에서 확인한다 | |
| 블루투스, 잠금 화면, 배경 전환 | 확인하지 않는다 | |

## 전송 계약

Ktor 로 바꾸면서 두 엔진에서 같아야 하는 것. 안드로이드의 지금 값을 테스트로 고정한 뒤 바꾼다.

- WebSocket ping 20초(엔진마다 설정).
- HTTP 디스크 캐시를 끈다(Darwin 의 기본 세션 설정은 캐시를 쓴다).
- 메시지 크기 상한을 명시한다(Darwin 의 `maximumMessageSize` 기본은 1 MiB).
- 리다이렉트를 따를지와 연결·읽기 시간 초과 값을 명시한다.
- 업그레이드를 포함한 모든 요청에 `X-Time-Zone`.
- 업그레이드 응답 상태가 401 이면 4401 로 바꾼다. Ktor Darwin 엔진은 401 업그레이드를 실패로 알리지 않는다([KTOR-7363](https://youtrack.jetbrains.com/issue/KTOR-7363)).
- 네트워크 예외를 분류하고 `CancellationException` 은 삼키지 않는다.

## 테스트

- MockWebServer 테스트는 JVM 에서만 돌고 Darwin 엔진을 지나지 않는다. 전송 계약(401 업그레이드, 4401, ping, 304, 큰 메시지, 시간 초과)은 로컬 서버를 띄워 `iosSimulatorArm64Test` 에서도 돌린다.
- 지금 시스템 속성(`vault.vectors`, `pickle.fixtures`)으로 넘기는 벡터·픽스처는 빌드할 때 `commonTest` 상수로 만든다.
- Robolectric 을 쓰는 `ui` 테스트는 안드로이드에 남긴다. 새 공통 로직 테스트만 `commonTest` 에 쓴다.
- KMP 라이브러리 플러그인은 호스트 테스트가 꺼진 채다. `withHostTest` 를 켜고, 옮긴 모듈의 테스트 수가 줄지 않았는지 PR 에서 확인한다.

## 옮기는 순서

단계마다 main 에 병합하고, 그때마다 안드로이드 앱은 그대로 돈다. 모든 단계의 완료 조건에는 바뀐 것에 맞춰 README 와 `docs/`(`docs/diagrams` 포함)를 같은 PR 에서 고치는 것이 들어간다.

| 단계 | 내용 | 완료 조건 | 함께 고칠 문서 | 함께 할 수 있는 단계 |
|---|---|---|---|---|
| 1 | 버전 올리기: CMP 1.11.1·material3 1.9.0, compileSdk 36 과 지금 `Slider` 유지. KMP 는 넣지 않는다([아래](#버전-올리기)) | 전체 테스트, 에뮬레이터, 스테이징, 덮어 설치 | development | 2′, 6a |
| 2′ | iOS 암호 확인 (앱 코드는 바꾸지 않는다) | **확인함.** 시뮬레이터에서 기존 보관함·PC 벡터와 바이트가 같다(테스트 47개 통과). 실기기용은 링크까지 | 이 문서 | 1, 2, 6a |
| 2 | designsystem·interpreter 를 KMP 로. 리소스 이전. 글자 속성 판정을 공통 벡터로 고정. `TokenOnlyTest` 가 `commonMain` 을 보게 한다. 빈 `iosApp` 이 고정 카드 한 장을 띄운다. `ios` CI 잡 | 단위·화면 캡처 테스트, iOS 빈 구현 없음, `ios` 잡이 `xcodebuild` 로 앱까지 빌드, macOS 잡 시간을 재고 상한을 정한다 | README, development, diagrams(구성) | 2′, 6a |
| 3 | 암호 어댑터(Ed25519·SHA-256·HMAC·난수)와 vault 를 KMP 로, iOS 암호 구현 | 두 플랫폼 벡터 테스트, 에뮬레이터 보관함, 덮어 설치, `THIRD_PARTY_NOTICES.md` | 03-vault, development, diagrams(비밀번호) | 5, 6a |
| 4 | protocol 을 Ktor 로 바꾸고(안드로이드만), 이어서 KMP 로 | [전송 계약](#전송-계약) 테스트, 에뮬레이터 로그인·대화, 스테이징 | development | 5, 6a |
| 5 | storage 인터페이스를 공통으로, iOS 구현 | 단위 테스트, 덮어 설치 | development | 3, 4, 6a |
| 6a | `app` 안에서 의존을 뒤집는다(대화 화면이 다른 탭·통화·푸시를 인터페이스·슬롯으로 받게) | 화면 테스트 | development | 1–5 |
| 6b | 잎 화면(보관함, 마이·아카이브, 연락처·먼저 말하기)부터 `ui` 모듈로 | 화면 테스트, 에뮬레이터, 화면 캡처 비교 | development, diagrams(구성) | |
| 6c | 대화·카드 화면 | 위와 같음, 덮어 설치 | development | |
| 6d | `AppController` | 전체 테스트, 덮어 설치 | development, diagrams(구성) | |
| 7 | `iosApp`: 로그인, 온보딩, 대화. 서버의 [아이폰 지원](#서버에-더할-것) | 시뮬레이터에서 이메일 로그인, 개발용 콜백을 켠 스테이징에서 외부 OIDC, 대화·카드·승인, 서버 테스트 | README, 09-login, keys, staging | 서버 부분은 6b–6d |
| 8 | 나머지 화면을 묶음별로: 보관함 → 마이·아카이브 → 먼저 말하기·연락처 → PC | 묶음마다 두 플랫폼 | README | 9, 10 |
| 9 | 통화·연습 전화(앱이 떠 있을 때), LiveKit Swift | 시뮬레이터와 스테이징에서 통화·연습 전화 왕복 | 07-calls, README | 8, 10 |
| 10 | [보관함 키 옮기기](#보관함-키-옮기기): 서버 API, 두 플랫폼 화면, QR 스캔 | 서버·단위 테스트, 시뮬레이터와 에뮬레이터 사이 두 방향, 만료·다른 계정·재사용 테스트 | 03-vault, README, diagrams(비밀번호) | 8, 9 |
| 마지막 | [계정이 생기면](#계정이-생기면) | 실기기, 스테이징 | README, 셀프호스팅 절, keys, diagrams | |

직접 조작(PC·브라우저 화면)은 첫 버전 뒤에 한다.

### 버전 올리기

CMP 1.13.0 은 androidx Compose 1.13.0 을 끌어와 compileSdk 37.1 이상을 요구하고, Material3 1.5.0 에서는 값 방식 `Slider` 의 `thumb`·`track` 을 다시 써야 한다. CMP 1.11.1·material3 1.9.0 은 androidx Compose 1.11.2·Material3 1.4.0 을 써서 compileSdk 36 과 지금 `Slider` 로 컴파일된다.

버전은 `android/gradle/libs.versions.toml` 에서 Compose Multiplatform 좌표로 적는다(BOM 은 없다). `ui-test-manifest` 만 같은 버전의 androidx 좌표다.

androidx Compose 1.11 의 테스트 동작이 두 가지 바뀐다([조사](../research/kmp-migration.md#cmp-1111-확인)). 앱 코드는 고치지 않는다.

- `junit4` 의 v1 규칙에 `StandardTestDispatcher` 를 넘기면 거기 쌓인 작업이 실행되지 않는다. 화면이 테스트 `Harness` 의 상태 흐름을 보는 테스트는 `junit4.v2` 규칙을 쓴다.
- 창 초점은 `ViewTreeObserver` 로 받는다. 테스트는 `View.dispatchWindowFocusChanged` 대신 `ShadowViewRootImpl.callWindowFocusChanged` 로 바꾼다.

## 깔린 안드로이드 앱의 데이터

로컬 DB 는 없다. 로그인·대화 캐시·보관함 키는 SharedPreferences 와 Keystore 에 있다. 아래를 바꾸지 않는다.

| 것 | 이름 |
|---|---|
| applicationId, 서명 키 | 지금 값 |
| 설정 파일 | `pickle_session`, `pickle_outbox`, `pickle_pcs`, `pickle_vault_keys`, `pickle_vault_ui`, `pickle_seen`, `notification_ask` |
| Keystore 별칭 | `pickle_session_key`, `pickle.vault.master`, `pickle_pc_phone` |
| Block Store 항목 | `pickle.vault.v1.master-key.<userId>` |
| 저장 값 | 키 이름, 암호문 형식, 추가 인증 데이터 |
| 컴포넌트 클래스(패키지 포함 전체 이름) | `PickleApp`, `MainActivity` 와 그 별칭, `CallService`, `TimeZoneJob`, `TimeZoneReceiver`, `PickleMessagingService` |
| 인텐트 액션 | `<applicationId>.OPEN_CHAT` 등 `OPEN_*` |
| `TimeZoneJob` 작업 ID | 지금 값(재부팅 뒤에도 남는 작업) |
| FileProvider authority | `${applicationId}.fileprovider` |
| 알림 채널 | `call`, `phone`, `peer_talk`, `permission`, `schedule`, `task_done`, `briefing`, `connection` |

- 이름과 형식은 직전 릴리스가 저장한 값의 표본을 단위 테스트에 고정해 지킨다. 로그인 값은 하나라도 열지 못하면 설정 파일을 통째로 비운다.
- 덮어 설치를 1·3·5·6 단계와 이전 중의 모든 릴리스에서 확인한다. 직전 릴리스 APK 로 로그인·보관함 설정·보내지 못한 메시지 만들기 → 새 APK 를 `adb install -r` → 로그인 유지, 대화 목록, 보관함 열기, 보낼 메시지, PC 연결을 본다.

## 아이폰 첫 버전

원본 피클의 아이폰 앱과 최대한 같게 한다.

| 첫 버전 | 계정이 생기면 | 나중 |
|---|---|---|
| 로그인(이메일, 외부 OIDC 는 개발용 콜백), 온보딩 | 외부 OIDC 의 Universal Link 콜백 | 직접 조작 |
| 대화, 카드, 승인 | 원격 푸시 | 위젯, 시리·단축어 |
| 보관함, 사용 기록, 생체 잠금, 키 옮기기 | iCloud Keychain | 결제 |
| 마이, 아카이브, 먼저 말하기, 연락처, PC | 초대·연결의 Universal Links | |
| 통화·연습 전화(앱이 떠 있을 때) | 앱이 꺼졌을 때의 전화 수신 | |

## 서버에 더할 것

| 지금 | 아이폰 | 단계 |
|---|---|---|
| 로그인 시작에 플랫폼이 없다 | `/auth/start` 가 플랫폼을 받아 `authFlows` 에 저장한다(User-Agent 로 판단하지 않는다) | 7 |
| 앱으로 넘기는 링크가 `intent://` (로그인 표, 연결 콜백, 초대, 연락처) | Universal Link. 개발용 앱 스킴은 환경값으로 켠 서버만 `<스킴>://<서버 호스트>/app/ticket` 꼴로 내준다 | 7 |
| `/.well-known/assetlinks.json` | `apple-app-site-association` 과 번들 ID·팀 ID 설정 | 7 |
| — | 보관함 키 옮기기 API | 10 |
| 기기 등록이 `fcmToken` 뿐, 푸시는 데이터 전용에 `android` 블록만 | [푸시](#푸시) | 마지막 |

보관함 노드의 플랫폼 값은 폰이 아니라 노드의 실행 환경이다. 아이폰 앱도 `VAULT_NODE_PLATFORM=local` 을 쓰고 서버 보관함은 바뀌지 않는다.

아이폰 릴리스 빌드는 https 서버만 쓴다. 확인용 스테이징은 https 도메인을 쓰고, 로컬 http 서버는 개발 빌드의 ATS 예외로만 연다.

## 계정이 생기면

| 유료 계정 없이 시뮬레이터에서 | 유료 Apple Developer 계정이나 실기기가 있어야 |
|---|---|
| 컴파일, 공통 테스트, 화면, 한글 글꼴·입력 | 원격 푸시(APNs) |
| 로그인(이메일, 개발용 콜백), 대화, 카드 | Universal Links (Associated Domains) |
| 보관함 암호, Keychain, 키 옮기기 | iCloud Keychain |
| 통화·연습 전화(앱이 떠 있을 때) | 앱이 꺼졌을 때의 전화 수신 |
| | TestFlight 배포, 실기기의 카메라·마이크·Secure Enclave·배경 동작 |

Associated Domains 파일은 유효한 인증서의 https 로, 리다이렉트 없이 Apple CDN 이 읽을 수 있어야 한다(개발 중에는 [alternate mode](https://developer.apple.com/documentation/xcode/supporting-associated-domains)).

App Store 에 낼 때의 일: 앱 안 계정 삭제([심사 지침 5.1.1(v)](https://developer.apple.com/support/offering-account-deletion-in-your-app/), [03 §12](03-vault.md)), 로그인 지침 4.8.

### 푸시

- 기기에 플랫폼을 저장한다(값이 없으면 안드로이드). iOS 토큰에만 `alert` + `mutable-content` 와 `apns-priority`(승인은 10), `apns-expiration`(지금의 `ttl`), `apns-collapse-id` 를 보낸다.
- 서버가 보내는 alert 는 내용 없는 고정 문구(「새 알림이 있어요」)다. 알림 서비스 확장이 내용을 채운다. 확장이 실패하거나 30초를 넘기면 고정 문구가 그대로 보인다. 확장에 토큰·키를 주지 않으며, 필요해지면 App Group·Keychain 공유 범위를 따로 정한다.
- 안드로이드와 다른 점: 데이터만 담은 푸시는 배달이 보장되지 않는다. 확장은 filtering entitlement 없이는 알림을 숨기지 못한다. 앱이 앞에 있으면 앱이 표시를 정하고, 이미 답한 알림은 앱이 돌 때 지운다.
- Firebase 에 APNs 키를 올리고 `GoogleService-Info.plist` 를 빌드에 넣는다.
- 앱이 꺼졌을 때의 전화는 VoIP 푸시와 CallKit 이 필요하며 따로 설계한다.

## 셀프호스팅

포크한 사람이 아이폰 앱을 빌드하려면 Mac 과 Xcode 가 있어야 한다. 안드로이드는 지금과 같다([자기 앱 빌드](../own-app.md)).

| 넣는 값 | 어디에 | 언제 |
|---|---|---|
| 번들 ID, 팀 ID, 서버 주소, 앱 이름 | 앱 빌드 설정 | 늘 |
| 번들 ID, 팀 ID | 서버 `.env` | Universal Links |
| 개발용 앱 스킴 켜기 | 서버 `.env` | 무료 계정에서 외부 OIDC 를 쓸 때(개발용, 기본 꺼짐) |
| `GoogleService-Info.plist`, APNs 키(Firebase) | 앱 빌드, Firebase | 유료 계정, 푸시 |

| | 무료 Apple 계정(개인 팀) | 유료 계정 |
|---|---|---|
| 시뮬레이터 | 됨 | 됨 |
| 자기 아이폰에 설치 | 7일마다 다시 설치([계정 비교](https://developer.apple.com/support/compare-memberships/)) | 1년 |
| 이메일 로그인 | 됨 | 됨 |
| 외부 OIDC 로그인 | 서버에서 개발용 앱 스킴을 켰을 때만 | 됨 |
| 푸시, Universal Links, iCloud Keychain, TestFlight | 안 됨([지원 기능](https://developer.apple.com/help/account/reference/supported-capabilities-ios/)) | 됨 |

### macOS CI 끄기

공개 저장소의 표준 macOS 러너는 무료지만 비공개 저장소는 과금된다([러너](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)). 저장소 변수 `PICKLE_IOS` 를 `false` 로 두면 `ios` 잡이 돌지 않고, 결과 판정은 건너뛴 것을 통과로 본다.

## CI

- `android/build.gradle.kts` 의 `prCheck`·`releaseLint` 는 모듈에 알려진 이름의 lint·테스트 태스크가 없으면 실패한다. KMP 모듈의 태스크 이름(`testAndroidHostTest`, `lintAndroidMain`)을 더한다.
- `ios` 잡을 새로 두고 GitHub 의 표준 macOS 러너에서 돌린다. libcrypto 빌드, 시뮬레이터용 컴파일, `iosSimulatorArm64Test`, `xcodebuild` 를 차례로 한다. Kotlin/Native 도구, Gradle, libcrypto 를 캐시한다.
- `pr-check.yml` 의 필요한 잡과 결과 판정, 변경 분류 스크립트, 통과 기록, `release.yml`, `app-cache.yml` 의 경로에 `ui`·`iosApp` 을 더한다.
- macOS 잡이 `app` 잡보다 길면 PR 시간이 늘어난다. 2단계 PR 에서 재고 상한을 정한다. 안드로이드 시간이 얼마나 느는지도 그때 앞뒤를 잰다.
