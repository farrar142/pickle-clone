# 13. 안드로이드·아이폰 공통 코드 (Kotlin Multiplatform)

안드로이드 앱을 Kotlin Multiplatform + Compose Multiplatform 으로 옮겨 코드 하나로 안드로이드와 아이폰을 지원한다. 조사 수치와 파일별 분류는 [docs/research/kmp-migration.md](../research/kmp-migration.md).

## 모듈

```mermaid
graph TD
  androidApp["app (Android 앱)"] --> ui
  iosApp["iosApp (Xcode 앱, Swift 껍데기)"] --> ui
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
| vault | 열쇠·기록·명령 | BouncyCastle, Keystore, Block Store | OpenSSL 3, Keychain |
| storage | 저장소 인터페이스 | 지금 구현 그대로 | Keychain·파일 |
| designsystem | 토큰·부품·글꼴·문구 | 글자 속성 | 글자 속성 |
| interpreter | 카드 해석기 | 서버 시계 | |
| ui | 화면 | | |
| app / iosApp | | 매니페스트·서비스·푸시 | 생명 주기·푸시·Swift 구현 |

`app` 은 안드로이드 앱 모듈로 남는다. applicationId, 서명, 컴포넌트 이름이 여기 있다.

## 어댑터

| 어댑터 | 안드로이드 | 아이폰 | 지금 |
|---|---|---|---|
| SessionStore·OutboxStore·PcStore | SharedPreferences | Keychain·파일 | 구현만 있음 |
| SecretBox | Keystore AES-GCM | Keychain | 있음 |
| KeyWrapper (보관함 열쇠 감싸기) | Keystore | Keychain + Secure Enclave | 있음 |
| BlockStore (기기 바꿔도 남는 열쇠) | Block Store | iCloud Keychain | 있음 |
| VaultCrypto | BouncyCastle | OpenSSL 3 | 새로 |
| PhoneKey (PC 명령 서명) | Keystore P-256 | Secure Enclave P-256 | 새로 |
| DeviceUnlock | BiometricPrompt | LocalAuthentication | 있음 |
| LoginBrowser | Custom Tabs + `intent://` | ASWebAuthenticationSession + 앱 스킴 | 새로 |
| DeepLinks | App Links | Universal Links | 새로 |
| Notifier·PushToken | FCM | APNs (FCM 경유) | 새로 |
| CallTransport | LiveKit Android | LiveKit Swift (Swift 에서 구현해 주입) | 있음 |
| LiveWebView (직접 조작) | WebView | WKWebView | 새로 |
| FileShare (저장·공유) | SAF·FileProvider | 공유 시트 | 새로 |
| QrScanner | ML Kit | AVFoundation | 새로 |
| SecureInput·SystemBars | Window 속성 | UIKit | 새로 |
| TimeZoneWatcher | 브로드캐스트·JobService | 앱이 앞으로 올 때 | 새로 |

QR 만들기(zxing)는 공통 라이브러리(qrose)로 바꾼다.

## 라이브러리

| 지금 | 바꿀 것 |
|---|---|
| OkHttp 5 | Ktor 3.6.3. 안드로이드는 OkHttp 엔진, 아이폰은 Darwin 엔진. MockWebServer 시험은 그대로 쓴다 |
| java.time | `kotlin.time` + kotlinx-datetime |
| java.security·javax.crypto (protocol) | VaultCrypto 와 같은 방식의 암호 어댑터 |
| org.json (storage) | 안드로이드 구현 안에 남는다 |
| Android 문자열·그림·글꼴 리소스 | Compose Multiplatform 리소스 |
| BitmapFactory | `decodeToImageBitmap` |

직렬화(kotlinx.serialization)와 코루틴은 그대로다. 로컬 DB, QuickJS, 화면 이동 라이브러리, 이미지 로더는 지금 앱에 없고 새로 넣지 않는다.

## 보관함 암호

- 안드로이드는 BouncyCastle 그대로, 아이폰은 OpenSSL 3 를 cinterop 으로 부른다. 직접 만든 암호 구현은 쓰지 않는다.
- 같은 시험 벡터(지금 시험이 받는 것)를 `commonTest` 에 두고 두 플랫폼에서 돌린다. 암호문·캡슐·서명이 바이트까지 같아야 통과다.
- CryptoKit 은 쓰지 않는다. Ed25519 서명이 부를 때마다 달라지고, HPKE 의 임시 열쇠 씨앗을 넣을 수 없다.
- OpenSSL 은 cryptography-kotlin 0.6.0 의 openssl3-prebuilt 에 든 libcrypto(3.6.0)를 쓴다. HPKE 함수는 cinterop 을 따로 선언한다. 아이폰에서 벡터가 맞지 않으면 이 단계에서 멈추고 다시 정한다.
- Secure Enclave·Keychain 은 열쇠를 감싸는 데만 쓴다.

## 옮기는 순서

단계마다 main 에 병합하고, 그때마다 안드로이드 앱은 그대로 돈다.

| 단계 | 내용 | 확인 |
|---|---|---|
| 1 | compileSdk 37.2, Compose 1.13·Material3 1.5. 값 방식 `Slider` 의 `thumb`·`track` 을 `SliderState` 방식으로 바꾼다. 시험 JVM 힙과 깨지는 시험을 맞춘다. KMP 는 아직 넣지 않는다 | 전체 시험, 에뮬레이터, 스테이징 |
| 2 | designsystem·interpreter 를 KMP 로. 리소스 이전. 글자 속성 판정을 공통 벡터로 고정. `TokenOnlyTest` 가 `commonMain` 을 보게 한다. iOS CI 잡 추가 | 단위·화면 캡처 시험, iOS 시뮬레이터 컴파일·시험 |
| 3 | protocol 을 Ktor 로 바꾸고(안드로이드만), 이어서 KMP 로 | 지금 시험, 에뮬레이터로 로그인·대화, 스테이징 |
| 4 | vault 를 KMP 로, iOS 암호 구현 | 두 플랫폼 벡터 시험, 에뮬레이터 보관함 |
| 5 | storage 인터페이스를 공통으로, iOS 구현 | 단위 시험, 덮어 깔기 확인 |
| 6 | `ui` 모듈. 대화·카드 화면부터 옮긴다 | 화면 시험, 에뮬레이터, 화면 캡처 비교 |
| 7 | `iosApp`: 로그인, 온보딩, 대화 | iOS 시뮬레이터, 스테이징 |
| 8 | 나머지 화면을 묶음별로: 보관함 → 마이·아카이브 → 먼저 말하기·연락처 → PC | 묶음마다 두 플랫폼 |
| 9 | 푸시, Universal Links, 생체 잠금, iCloud Keychain | 실기기, 스테이징 |
| 10 | 전화, 직접 조작, QR | 실기기, 스테이징 |

9 단계부터는 유료 Apple Developer 계정이 있어야 한다.

## 깔린 안드로이드 앱의 데이터

로컬 DB 는 없다. 로그인·대화 캐시·보관함 열쇠는 SharedPreferences 와 Keystore 에 있다. 아래를 바꾸지 않는다.

| 것 | 이름 |
|---|---|
| applicationId, 서명 키 | 지금 값 |
| 설정 파일 | `pickle_session`, `pickle_outbox`, `pickle_pcs`, `pickle_vault_keys`, `pickle_vault_ui`, `pickle_seen`, `notification_ask` |
| Keystore 별칭 | `pickle_session_key`, `pickle.vault.master`, `pickle_pc_phone` |
| 저장 값 | 키 이름, 암호문 형식, 추가 인증 데이터 |
| 컴포넌트 이름 | `MainActivity` 별칭, `TimeZoneJob`, `TimeZoneReceiver`, `PickleMessagingService`, `CallService` |
| 알림 채널 | `call`, `peer_talk`, `permission`, `schedule`, `task_done` |

- 이름과 형식은 단위 시험으로 고정한다.
- 저장을 건드리는 단계(4, 5)와 첫 단계에서 덮어 깔기를 확인한다. 직전 릴리스 APK 로 로그인·보관함 설정·보내지 못한 메시지 만들기 → 새 APK 를 `adb install -r` → 로그인 유지, 대화 목록, 보관함 열기, 보낼 메시지, PC 연결을 본다.

## 아이폰 첫 범위

원본 피클의 아이폰 앱과 최대한 같게 한다. 최소 버전은 iOS 17.

| 첫 범위 | 나중 |
|---|---|
| 로그인(외부 OIDC, 이메일), 온보딩 | 전화 |
| 대화, 카드, 승인 | 직접 조작(PC·브라우저 화면) |
| 보관함, 사용 기록, 생체 잠금 | QR 스캔 |
| 마이, 아카이브, 먼저 말하기, 연락처 | 위젯, 시리·단축어 |
| 푸시, 초대·연결 링크 | 결제 |

## 서버에 더할 것

| 지금 | 아이폰 |
|---|---|
| `/.well-known/assetlinks.json` | `apple-app-site-association` 과 번들 ID·팀 ID 설정 |
| 앱으로 넘기는 링크가 `intent://` (로그인 표, 연결 콜백, 초대, 연락처) | 아이폰 요청에는 앱 스킴 또는 Universal Link |
| 푸시는 데이터 전용 메시지, `android` 블록만 | `apns` 블록. 알림 문구는 알림 서비스 확장에서 만들도록 `mutable-content` 알림을 보낸다 |
| 기기 등록의 `fcmToken` | 플랫폼 구분. 토큰은 FCM 토큰 그대로 |
| 보관함 노드의 플랫폼 값 | iOS 값 허용 |

## 계정 없이 되는 것

| 유료 계정 없이 시뮬레이터에서 | 유료 Apple Developer 계정이 있어야 |
|---|---|
| 컴파일, 공통 시험, 화면, 한글 글꼴·입력 | 원격 푸시(APNs) |
| 로그인(앱 스킴), 대화, 카드 | Universal Links (Associated Domains) |
| 보관함 암호, Keychain | iCloud Keychain |
| 로컬 알림 | TestFlight·App Store 배포 |

## CI

- `app` 잡(Ubuntu)은 그대로다. 안드로이드 시간이 얼마나 느는지는 재지 않았다. 2 단계 PR 에서 앞뒤를 잰다.
- iOS 는 `ios` 잡을 새로 두고 GitHub 의 표준 macOS 러너에서 돌린다(공개 저장소는 무료). 공통 코드나 `iosApp` 이 바뀔 때만 켠다.
- 잡 하나에서 시뮬레이터용 컴파일과 `iosSimulatorArm64Test` 를 차례로 한다. Kotlin/Native 도구와 Gradle 캐시를 둔다.
- `ui` 시험 가운데 Robolectric 을 쓰는 것은 안드로이드에 남긴다. 새 공통 로직 시험만 `commonTest` 에 쓴다.

## 정해야 할 것

| 정할 것 | 추천 | 까닭 |
|---|---|---|
| Apple Developer Program 가입(연 99달러)과 실기기 | 9 단계 전에 가입하고 아이폰 한 대를 정한다 | 푸시와 승인 알림이 이것에 달려 있다. 1–8 단계는 없어도 된다 |
| 아이폰 배포 방식 | TestFlight | 심사 전에 실기기에서 쓸 수 있다. App Store 로 가면 로그인 지침 4.8(Sign in with Apple 같은 선택지)을 따로 맞춰야 한다 |
| 보관함 열쇠의 iCloud Keychain 동기화 | 쓴다 | 원본과 같고, 안드로이드의 Block Store 자리다 |
| 전화를 첫 범위에 넣을지 | 넣지 않는다 | LiveKit Swift 연결과 걸려 오는 전화 처리가 따로 큰 일이다 |
