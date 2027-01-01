# 13. 안드로이드·아이폰 공통 코드 (Kotlin Multiplatform)

안드로이드 앱을 Kotlin Multiplatform + Compose Multiplatform 으로 옮겨 코드 하나로 안드로이드와 아이폰을 지원한다. 조사 수치와 파일별 분류는 [docs/research/kmp-migration.md](../research/kmp-migration.md).

## 정한 것

- 유료 Apple Developer 계정 없이 시작한다. 구현과 확인은 iOS 시뮬레이터로 끝까지 한다. 유료 계정이나 실기기가 있어야 하는 것은 어댑터 뒤에 두고 마지막 단계 [「계정이 생기면」](#계정이-생기면)에 모은다.
- 아이폰 로그인·연결 콜백은 Universal Link(https)를 쓰고 최소 버전은 iOS 17.4 다. 앱 스킴 콜백은 개발용이며 서버 환경값으로만 켜지고 기본은 꺼져 있다. 앱은 플랫폼을 명시한다.
- 보관함 키를 QR 로 다른 기기에 옮기는 기능을 첫 버전에 넣는다. 두 기기가 블루투스가 닿는 거리에 있을 때만 옮긴다.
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
  protocol --> crypto["crypto (새 모듈: 암호 어댑터)"]
  vault --> crypto
  interpreter --> designsystem
  ui --> platform["어댑터 인터페이스"]
```

| 모듈 | commonMain | androidMain | iosMain |
|---|---|---|---|
| crypto | Ed25519·SHA-256·HMAC·난수 인터페이스 | BouncyCastle, 서명 확인은 Tink | OpenSSL 3 (libcrypto 링크) |
| protocol | 서버 API·대화 엔진·연결 흐름 | OkHttp 엔진 | HTTP 는 Darwin 엔진, WebSocket 은 `NSURLSessionWebSocketTask` |
| vault | 키·기록·명령 | BouncyCastle, Keystore, Block Store | OpenSSL 3, Keychain |
| storage | 저장소 인터페이스 | 지금 구현 그대로 | Keychain·파일 |
| designsystem | 토큰·컴포넌트·글꼴·문구 | 글자 속성 | 글자 속성 |
| interpreter | 카드 해석기 | 서버 시계 | |
| ui | 화면·`AppController` | 안드로이드 API 를 직접 쓰는 화면, live 주소 해석(OkHttp) | live 주소 해석(Foundation) |
| app / iosApp | | 매니페스트·서비스·푸시 | 생명 주기·Swift 구현 |

`iosApp` 은 저장소 루트의 Xcode 프로젝트다. `PickleShared` 프레임워크는 `ui` 가 만들고 `interpreter` 를 함께 내보낸다. 아이폰의 글자 속성은 시스템 ICU 로 읽는다. 안드로이드의 `PickleApp` 에 해당하는 조립은 `ui` 의 `iosMain`(`IosApp`)에 있고, Swift 셸은 빌드 설정의 `PICKLE_SERVER_URL`·`PICKLE_LIVE_URL`·`PICKLE_APP_SCHEME` 을 넘긴다. 바깥 http 주소는 실제 기기 시험 구성(`iosApp/DeviceTest.xcconfig`)만 연다. 루트 화면은 안드로이드와 같은 `PickleRoot` 이고 대화·카드·승인·통화·보관함·산출물 파일·연락처·PC·직접 조작까지 된다. 통화는 앱이 떠 있을 때만 받고, 통화 중에 뒤로 가거나 화면이 꺼지면 오디오 배경 모드가 잇는다. 직접 조작은 `PICKLE_LIVE_URL` 의 페이지를 `WKWebView` 로 열고 WebRTC 는 안드로이드처럼 그 페이지가 돌린다. 알림은 처음 말을 보내거나 통화할 때 권한을 묻고, 앱이 켜져 있는 동안의 것은 앱이 띄운다. 원격 푸시와 잠금 화면 현황(Live Activity)은 `PICKLE_PUSH=1` 로 짓고 `GoogleService-Info.plist` 를 넣은 빌드에만 있다.

`app` 은 안드로이드 앱 모듈로 남는다. applicationId, 서명, 컴포넌트 클래스가 여기 있다. `MainActivity` 와 컴포넌트 클래스는 `app` 에서 옮기지 않는다.

## 어댑터

| 어댑터 | 안드로이드 | 아이폰 | 같아야 하는 동작 |
|---|---|---|---|
| SessionStore·OutboxStore·PcStore | SharedPreferences | Keychain·파일 | 열지 못한 로그인 값은 지우고 다시 로그인 |
| SecretBox | Keystore AES-GCM | ChaCha20-Poly1305, 키는 Keychain | 기기 밖으로 복사되지 않는다 |
| KeyWrapper (보관함 키 감싸기) | Keystore | Keychain 의 봉인 키로 감싸 앱 파일에 둔다(Secure Enclave 로 감싸기는 아직 없다) | 사용자 id 별로 둔다 |
| BlockStore (기기를 바꿔도 남는 키) | Block Store | iCloud Keychain(`PICKLE_KEY_SYNC` 를 켠 빌드) | 서버 `key_id` 와 다르면 「키가 달라요」. iCloud 사본은 이 기기의 옛 키로 덮지 않고, 서버와 같은 사본이 오면 그것을 쓴다 |
| VaultCrypto | BouncyCastle | OpenSSL 3 | [보관함 암호](#보관함-암호) |
| PhoneKey (PC 명령 서명) | Keystore P-256 | Secure Enclave P-256 | 공개 키는 X.509 SPKI. Secure Enclave 의 X9.63 점은 SPKI 로 감싼다 |
| DeviceUnlock | BiometricPrompt | LocalAuthentication | 화면 잠금이 없는 기기는 통과. [보관함 키 보내기](#보관함-키-옮기기)는 화면 잠금이 있어야 한다 |
| SecureInput | `FLAG_SECURE`, 자동 채우기 제외, 키보드 학습 끔 | 자동 채우기·자동 고침 끔, 앱 전환 화면 가림 | 화면 캡처 막기는 아이폰에서 「안 됨」 |
| LoginBrowser | Custom Tabs + `intent://` | ASWebAuthenticationSession | 콜백 주소의 호스트가 서버와 같을 때만 받는다 |
| DeepLinks | App Links | Universal Links(계정이 생기면) | 같은 경로 |
| CallTransport | LiveKit Android | LiveKit Swift (Swift 에서 구현해 주입) | 같은 통화 상태 |
| LiveWebView (직접 조작) | WebView | WKWebView + 콘텐츠 규칙 목록 | 허용하지 않은 하위 요청은 막고, 페이지의 `window.PickleLiveNative` 를 같은 이름으로 낸다 |
| FileShare (저장·공유) | SAF·FileProvider | 공유 시트 | |
| QrScanner | ML Kit | AVFoundation | |
| ProximityLink ([가까이 있는지 확인](#가까이-있는지-확인)) | `BluetoothLeAdvertiser`·`BluetoothGattServer`, `BluetoothLeScanner`·`BluetoothGatt` | Core Bluetooth | 광고에는 서비스 UUID 하나만. 페어링을 요구하지 않는다. 앱이 앞에 있을 때만 |
| Notifier·PushToken | FCM | APNs (FCM 경유, 계정이 생기면) | [푸시](#푸시) → [21](21-match-original.md) §10: 코드를 먼저 만든다. |
| SystemBars·TimeZoneWatcher | Window 속성, 브로드캐스트·JobService | UIKit, 앱이 앞으로 올 때 | |

QR 만들기는 안드로이드가 zxing, 아이폰이 CoreImage 다.

### iOS 저장

| 것 | 정한 것 |
|---|---|
| 봉인 키 | 무작위 32바이트. Keychain generic password 하나 |
| Keychain 접근 조건 | `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, 동기화 없음. 백업·기기 이전으로 옮겨지지 않는다. `PICKLE_KEY_SYNC` 를 켠 빌드의 보관함 키 사본만 `kSecAttrSynchronizable` 이다 |
| Keychain 오류 | 「항목 없음」만 키가 없는 것으로 본다. 잠금 등 다른 오류는 던지고 저장 값을 지우지 않는다 |
| 값 파일 | `Application Support/pickle/` 아래. 폴더에 `NSURLIsExcludedFromBackupKey` 를 건다 |
| 앱을 지웠다 다시 깔 때 | Keychain 항목은 남으므로, 설치 표시 파일(`pickle/installed`)이 없으면 남은 키를 지우고 새로 만든다 |
| Store | `IosSessionStore`(`pickle_session`)·`IosOutboxStore`(`pickle_outbox`)·`IosPcStore`(`pickle_pcs`). 값 이름과 지우는 범위는 안드로이드와 같다. 대화·보관함·번들 캐시는 `pickle_cache` 로 따로 둔다. |
| 폰 서명 키 | `SecureEnclavePhoneKey`. 앱을 지웠다 다시 깔면 봉인 키와 함께 지운다 |
| 기기 잠금 | `DeviceLock`(`LocalAuthentication`) |
| 로그인 브라우저 | `protocol` 의 `LoginBrowser`. https 콜백, 개발 빌드는 앱 스킴 콜백 |
| 쓰기 실패 | 세션은 던지고 로그인 실패로 다룬다. 캐시는 파일을 버리고, 보낼 글은 앞의 값을 둔다. 둘 다 앱을 죽이지 않는다 |

시뮬레이터 테스트 실행 파일에서는 Keychain 을 쓸 수 없어(`errSecNotAvailable`) 테스트는 메모리 구현을 쓴다. 실제 Keychain 은 `iosApp` 에 연결한 뒤 확인한다.

## 라이브러리

| 지금 | 바꿀 것 |
|---|---|
| OkHttp 5 | Ktor 3.6.3. 안드로이드는 OkHttp 엔진, 아이폰은 Darwin 엔진(WebSocket 만 `NSURLSessionWebSocketTask` 를 직접 쓴다). Ktor 가 끌어오는 OkHttp 5.5.1 은 compileSdk 37 이 필요해 5.3.2 로 고정한다 |
| java.time | `kotlin.time` + kotlinx-datetime |
| java.security·javax.crypto (protocol) | `crypto` 모듈의 암호 어댑터 |
| org.json (storage) | 안드로이드 구현 안에 남는다 |
| Android 문자열·그림·글꼴 리소스 | Compose Multiplatform 리소스. 알림·통화 서비스가 쓰는 것은 `app` 의 Android 리소스에 남긴다 |
| BitmapFactory | `decodeToImageBitmap` |

직렬화(kotlinx.serialization)와 코루틴은 그대로다. 로컬 DB, QuickJS, 화면 이동 라이브러리, 이미지 로더는 지금 앱에 없고 새로 넣지 않는다.

## 보관함 암호

- 안드로이드는 BouncyCastle 그대로(Ed25519 서명 확인만 Tink), 아이폰은 OpenSSL 3 libcrypto 를 cinterop 으로 직접 부른다. HPKE·ChaCha20-Poly1305·HKDF·Ed25519·X25519·SHA-256·HMAC 가 libcrypto 하나에 있다. 난수와 폰 서명 키는 Apple Security 를 쓴다. 직접 만든 암호 구현은 쓰지 않는다.
- vault 는 `Primitives` 만 `expect`/`actual` 로 나눈다.
- 어느 입력을 거절하는지는 `commonMain` 에서 정한다. Ed25519 검증식은 BouncyCastle 과 OpenSSL 이 달라, 안드로이드는 OpenSSL 과 같은 식인 Tink 로 확인한다. 차수가 작은 점의 공개 키, 짝 없는 대리 문자가 든 글, HPKE 의 빈 평문은 두 플랫폼 모두 받지 않는다. 받음·거절의 벡터는 `schema/fixtures/vault/verify.json` 이다.
- libcrypto 링크와 Ed25519·SHA-256·HMAC·난수는 `crypto` 모듈에 둔다. `protocol` 과 `vault` 가 함께 쓰고, `protocol` 은 `vault` 에 의존하지 않는다.
- libcrypto 는 OpenSSL 3.5 LTS 공식 소스를 SHA-256 으로 고정해 직접 빌드한다(지금 3.5.10). CI 는 빌드 스크립트 해시로 산출물을 캐시한다.
- 갱신: 3.5.x 의 새 릴리스를 고정한 판과 비교하는 일정 작업을 둔다. 판과 해시를 바꾸고 벡터 테스트를 돌린다.
- OpenSSL(Apache-2.0)을 `THIRD_PARTY_NOTICES.md` 와 앱의 고지에 넣는다.
- 키·평문 바이트는 쓰고 0 으로 지운다(`AccountKeys.close()`). libcrypto 의 키 객체는 해제 함수로 없앤다.
- 시험 벡터는 빌드할 때 `commonTest` 상수로 만들어 두 플랫폼에서 돌린다. 암호문·캡슐·서명이 바이트까지 같아야 하고, 두 플랫폼이 같은 입력을 같게 거절해야 한다.
- Secure Enclave·Keychain 은 키를 감싸고 폰 서명 키를 두는 데만 쓴다. Keychain 에 저장한 Secure Enclave 키와 접근 제어는 앱 번들에서 확인하고, 실기기 동작은 「계정이 생기면」에서 확인한다.

## 보관함 키 옮기기

새 기기(안드로이드·아이폰)가 키를 가진 기기에서 보관함 키(MK)를 받는다. 방향은 안드로이드 → 아이폰, 아이폰 → 안드로이드, 같은 플랫폼끼리 모두 같다. 두 기기 모두 같은 계정으로 로그인해 있어야 한다. 암호 연산은 보관함이 이미 쓰는 HPKE(RFC 9180, X25519·HKDF-SHA256·ChaCha20-Poly1305) 다.

```mermaid
sequenceDiagram
  participant N as 새 기기
  participant S as 서버
  participant K as 키를 가진 기기
  N->>N: 일회용 X25519 키 쌍
  N->>S: 옮기기 요청 만들기
  S-->>N: 요청 id
  N->>K: QR (요청 id, 사용자 id, 공개 키)
  K->>S: 요청 선점
  S-->>K: 새 기기의 모델·로그인 시각·네트워크 차이
  K-->>N: 블루투스: 광고, 공개 키로 봉인한 r
  N-->>K: 블루투스: r 로 만든 증명
  K->>K: 증명 확인, 확인 화면, 기기 잠금 해제
  K->>S: r 을 넣어 HPKE 로 봉인한 MK
  S-->>N: WebSocket 신호
  N->>S: 내려받기
  S-->>N: 봉인한 MK
  N->>N: 열고 sign_pk·log_pk 가 서버와 같은지 확인한 뒤 저장
```

### 새 기기

- 「이 휴대폰의 암호화 키가 달라요」 화면의 「다른 기기에서 가져오기」로 시작한다. 로그인한 지 5분이 지난 세션이면 다시 로그인한 뒤 잇는다.
- QR 을 만들기 전에 블루투스 지원·권한·켜짐을 확인한다. QR 을 띄운 동안 지금 요청의 서비스 UUID 를 찾는다.
- 비공개 키는 메모리에만 둔다. 공개 키는 서버를 거치지 않고 QR 로만 건넨다.
- QR 은 30초마다 새 키 쌍과 새 요청으로 바꾼다. 새 요청 만들기가 **성공한 뒤에만** 앞 UUID 찾기를 멈추고 앞의 비공개 키를 버린다. 409 면 앞의 QR·키·찾기를 그대로 둔다. 다른 기기가 요청을 선점했다는 신호나 409 `transfer_busy` 를 받으면 바꾸기를 멈추고 「다른 기기에서 확인해 주세요」를 보인다. 내려받기 응답이 만료·취소면 「다시 만들기」를 보인다.
- 옮기기 화면이 떠 있는 동안 두 기기 모두 화면을 켜 둔다.
- 요청을 바꾸는 것도 만들기라, 로그인한 지 5분이 지나면 멈추고 다시 로그인을 받는다.
- QR 화면은 `SecureInput` 을 쓴다. QR 에 담기는 것은 비밀 값이 아니고, 아이폰은 화면 캡처를 막지 않는다.
- 받은 MK 에서 만든 `sign_pk` 와 `log_pk` 가 서버의 값과 둘 다 전체가 같을 때만 저장한다. 저장하는 자리는 키를 만들었을 때와 같다([03 §4](03-vault.md)).

### 키를 가진 기기

- 금고의 「다른 기기에 보내기」에서 시작한다. 이 화면에서 실시간 카메라로 읽은 QR 만 받는다. 사진 파일, 딥링크, 푸시, 서버 카드, 연락처·PC 스캐너에서 온 값은 받지 않는다.
- 카메라를 열기 전에 블루투스 지원·권한·켜짐을 확인한다. 권한 창이 선점 40초를 쓰지 않는다.
- QR 의 사용자 id 가 자기 계정과 같은지, 자기 키의 `sign_pk`·`log_pk` 가 서버의 값과 같은지 확인한 뒤 QR 을 읽자마자 요청을 선점한다. 확인 화면을 보는 동안에는 QR 이 바뀌어도 이 요청이 남는다. 확인 화면에서 요청이 끝나면(선점한 때부터 120초) 「보내기」를 기다리지 않고 바로 알린다.
- 선점하면 카메라를 닫는다.
- 확인 화면은 앱의 고정 화면이고 서버 번들이 그리지 않는다. 기본 선택은 「취소」다.

| 확인 화면의 줄 | 값 |
|---|---|
| 제목 | 「이 보관함 키를 새 기기에 보낼까요?」 |
| 경고 | 「이 QR 을 누가 보내 줬다면 멈추세요. 지금 손에 든 내 다른 기기의 화면만 찍어야 해요. 보내면 그 기기가 저장한 비밀번호·카드를 모두 볼 수 있어요.」 |
| 가까이 있는지 | 「새 기기를 찾는 중이에요」 → 「새 기기가 가까이 있어요」. 확인되기 전에는 「보내기」를 누를 수 없다 |
| 새 기기 | 새 기기가 알려 준 모델 이름 |
| 로그인한 시각 | 요청을 만든 세션의 로그인 시각(서버) |
| 네트워크 경고 | 서버가 본 두 기기의 네트워크가 다를 때만 「두 기기가 서로 다른 네트워크에 있어요」. 보내기를 막지는 않는다 |
| 안내 | 「보낸 키는 거둘 수 없어요. 잘못 보냈으면 새 키를 만들고, 저장했던 비밀번호를 사이트에서 바꿔 주세요.」 |

- 보내려면 화면 잠금을 푼다. 생체가 없으면 기기 비밀번호를 쓴다. 화면 잠금이 없는 기기는 보내지 않고 잠금을 켜 달라고 알린다.

### 가까이 있는지 확인

키를 가진 기기는 QR 을 띄운 기기가 블루투스가 닿는 거리에 있음을 확인한 뒤에만 MK 를 봉인해 올린다. 확인에 쓰는 값은 서버를 거치지 않고, 서버 API 와 요청 상태는 바뀌지 않는다.

```mermaid
sequenceDiagram
  participant N as 새 기기 (central)
  participant K as 키를 가진 기기 (peripheral)
  K->>K: 선점 뒤 r(무작위 16바이트)을 만들고 광고 시작
  N->>K: 서비스 UUID 를 찾아 연결
  N->>K: challenge 읽기
  K-->>N: 새 기기의 공개 키로 HPKE 봉인한 r
  N->>N: 비공개 키로 열기
  N->>K: proof 쓰기 (HMAC)
  K->>K: 확인하고 광고 중지, 「보내기」를 켠다
```

| 것 | 값 |
|---|---|
| 서비스 UUID | `HMAC-SHA256(공개 키, "pickle.vault.v1.transfer.ble\n" + 요청 id)` 의 앞 16바이트. 요청마다 달라지고 사용자·기기를 알아보는 값이 없다. 16바이트는 UUID 문자열의 앞에서부터 차례대로 쓴다 |
| GATT 서비스 | 광고하는 UUID 가 primary service 의 UUID 이고 challenge·proof 특성은 그 아래에 둔다. 서비스를 더한 것이 확인된 뒤 광고를 시작한다 |
| challenge 특성(읽기) | UUID `1a13f8c8-626e-43ef-8652-0f5f7d50350a`. HPKE `enc`(32바이트)와 암호문(32바이트). `info` = `pickle.vault.v1.transfer.ble`, `aad` = 요청 id, 평문 = r |
| proof 특성(쓰기) | UUID `287762d0-0240-4229-a395-ee0d765d58c9`. `HMAC-SHA256(r, "pickle.vault.v1.transfer.proof\n" + 요청 id)` 의 앞 16바이트 |
| 광고 | 연결할 수 있는 광고에 서비스 UUID 하나만. 기기 이름과 전송 세기를 넣지 않는다 |
| 연결 | GATT. 특성에 암호화를 요구하지 않아 페어링 창이 뜨지 않는다. 16바이트 쓰기는 기본 MTU 에 들어가고, 64바이트 읽기는 offset 으로 나눠 준다 |
| MK 봉인 | HPKE `info` 에 r 을 넣는다([형식](#형식)). r 을 받지 못한 기기는 열지 못한다 |

- K 는 challenge 64바이트를 광고를 시작하기 전에 한 번 만들어 그 요청 동안 같은 바이트를 준다. 읽기는 `offset` 부터의 나머지를 주고, 길이를 넘는 `offset` 은 `invalidOffset` 으로 답한다. proof 는 `offset` 0 의 16바이트 한 번(응답 있는 쓰기)만 받는다.
- K 는 맞는 proof 를 받으면 쓰기에 성공으로, 아니면 오류로 답한다. 성공 응답을 보낸 뒤에 광고와 서비스를 내린다.
- 새 기기는 성공 응답을 받으면 찾기를 멈추고 연결을 끊는다. K 는 광고를 멈추고 GATT 서비스를 내려(`removeAllServices` / `BluetoothGattServer.close`) 더 읽고 쓰지 못하게 한다. 연결을 끊는 것은 새 기기다. 새 기기가 응답을 못 받고 연결이 끊겨도 r 을 버리지 않고 요청이 끝날 때까지 내려받기를 기다린다.
- 광고·찾기를 시작한 뒤 블루투스가 꺼지면 두 쪽 모두 「블루투스가 꺼짐」으로 끝낸다.
- 읽기·열기·쓰기에 실패하면 새 기기는 그 연결을 끊고 계속 찾는다. 아이폰은 끊김 알림을 받은 뒤(최대 1초) 다음 연결을 시작한다. 내려받은 값을 열지 못하면 「다시 만들기」로 끝낸다.
- 선점 뒤 30초 안에 확인하지 못하면 K 는 광고를 멈추고 요청을 취소한다. 확인에 걸린 시간은 선점 뒤 2분에 들어간다. QR 30초, 선점 40초, 2분은 그대로다.
- 화면을 나가거나, 앱이 뒤로 가거나, 요청이 끝나면 K 는 광고를 멈추고 GATT 서비스를 내리며, 새 기기는 찾기를 멈추고 연결을 끊는다.
- 뒤로 간다는 안드로이드 `onStop`, 아이폰 `didEnterBackground` 다. 권한 창·제어 센터·잠금 해제 창은 아니다. 확인이 끝난 뒤의 잠금 해제 화면은 확인 상태를 지우지 않는다. 뒤로 가서 멈춘 새 기기는 돌아오면 지금 요청의 찾기를 다시 시작하고, K 는 확인 전이었으면 요청을 취소한다. K 의 가까이 확인은 앱이 앞에 있는 것을 본 뒤에 시작한다(QR 스캐너가 다른 액티비티인 안드로이드). 새 기기가 돌아왔을 때 아직 선점되지 않은 요청이 만료됐으면 새 QR 을 만든다.
- 확인을 건너뛰는 길은 두지 않는다.
- challenge 봉인도 새 `seed` 를 쓴다. 옮기기의 봉인·열기·UUID·proof 는 `vault` `commonMain` 의 공개 함수로 두고, proof 비교는 `constantTimeEquals` 다. r 의 base64url 은 채움 문자 없이 적는다. 어댑터 `ProximityLink` 는 바이트만 나른다.

#### 광고하는 쪽과 방식

키를 가진 기기가 광고하고 QR 을 띄운 새 기기가 찾는다. 네 방향(안드로이드·아이폰 × 안드로이드·아이폰)이 같은 역할을 쓴다.

| 정한 것 | 까닭 |
|---|---|
| 광고에는 서비스 UUID 만, 값은 GATT 로 | 아이폰 앱이 광고에 넣을 수 있는 것은 로컬 이름과 서비스 UUID 뿐이고, 앞에 있을 때 28바이트다([Apple: startAdvertising](https://developer.apple.com/documentation/corebluetooth/cbperipheralmanager/startadvertising(_:))). r 을 광고에 담으면 상대가 어느 광고인지 미리 알 수 없다 |
| 새 기기가 central | 안드로이드 11 이하에서 블루투스 찾기는 위치 권한이 필요하고 광고는 필요 없다([Android: 블루투스 권한](https://developer.android.com/develop/connectivity/bluetooth/bt-permissions)). 오래 쓴 쪽이 키를 가진 기기다 |
| FIDO hybrid transport 를 그대로 쓰지 않는다 | [CTAP 2.2 §11.5](https://fidoalliance.org/specs/fido-v2.2-ps-20250714/fido-client-to-authenticator-protocol-v2.2-ps-20250714.html#sctn-hybrid)는 QR 을 찍은 쪽이 BLE 광고의 service data 에 암호화한 값을 싣고 QR 을 띄운 쪽이 받는다. 아이폰 앱은 광고에 service data 를 넣지 못한다. 「찍은 쪽이 광고하고, 띄운 쪽이 받은 값을 증명에 쓴다」는 구조만 같다 |

#### 권한

권한은 옮기기를 시작할 때만 묻는다.

| | 키를 가진 기기 (광고) | 새 기기 (찾기) |
|---|---|---|
| 안드로이드 12 이상 | `BLUETOOTH_ADVERTISE`, `BLUETOOTH_CONNECT` | `BLUETOOTH_SCAN`(`neverForLocation`), `BLUETOOTH_CONNECT` |
| 안드로이드 8–11 | `BLUETOOTH`·`BLUETOOTH_ADMIN`(설치 때 허용) | 위에 더해 `ACCESS_FINE_LOCATION`, 휴대폰의 위치 켜기 |
| 아이폰 | `NSBluetoothAlwaysUsageDescription` | 같음 |

- 옛 안드로이드 권한 셋은 `maxSdkVersion="30"` 으로 둔다. 앞에서만 찾으므로 배경 위치 권한은 넣지 않는다. `android.hardware.bluetooth_le` 는 `required="false"` 다. `minSdk` 는 26 그대로다.
- 아이폰 권한 문구: 「보관함 키를 옮길 때 두 기기가 가까이 있는지 확인하는 데 써요.」 배경 블루투스 모드는 넣지 않고, `CBCentralManager`·`CBPeripheralManager` 는 옮기기를 시작할 때 만든다.
- 안드로이드는 권한을 묻기 전에 같은 문구를 보이고, 11 이하의 새 기기에는 「이 안드로이드 버전은 블루투스로 기기를 찾을 때 위치 권한이 필요해요. 위치는 저장하지 않아요.」를 보인다.

### 요청

```mermaid
stateDiagram-v2
  state "확인 중" as 확인중
  [*] --> 대기: 만들기
  대기 --> 확인중: 선점
  확인중 --> 봉인됨: 올리기
  봉인됨 --> [*]: 내려받기
  대기 --> [*]: 교체·만료·취소
  확인중 --> [*]: 만료·취소
  봉인됨 --> [*]: 만료·취소
```

| 일 | 누가 | 조건 |
|---|---|---|
| 만들기 | 새 기기의 세션 | 로그인한 지 5분 안(아니면 403 `reauth_required`) |
| 선점 | 같은 사용자의 다른 세션 | 대기일 때 한 번(조건부 쓰기). 만든 지 40초가 지난 요청은 거절. 선점한 세션이 다시 보내면 성공으로 답한다 |
| 올리기 | 선점한 세션 | 확인 중일 때 한 번(조건부 쓰기). 봉인의 `key_id` 가 `vault_keys` 와 다르면 거절. 같은 값을 다시 올리면 성공으로 답한다 |
| 내려받기 | 요청을 만든 세션 | 봉인됨이면 봉인한 값을 원자적으로 꺼내며 지운다. 아직 없으면 202 로 답하고 요청을 둔다. 만료·취소·이미 꺼낸 요청은 404 |
| 취소 | 요청을 만든 세션, 선점한 세션 | 언제든 |

K 는 올리기가 네트워크 오류면 같은 값으로 한 번 더 보낸다. 404 면 「키를 가져간 기기」가 바뀌었는지 보아 보냄과 만료를 가른다. 그래도 모르면 취소해 보고, 취소가 되면 「연결하지 못했어요」, 안 되면 새 기기가 이미 받았을 수 있어 「보냈는지 확인하지 못했어요」로 끝낸다.

- 요청 id 는 서버가 만드는 무작위 값이고 만료는 서버 시각으로 잰다. 선점되지 않은 요청은 40초, 선점된 요청은 2분 뒤에 끝난다.
- 계정마다 살아 있는 요청은 하나이고 새 요청이 앞의 것을 취소한다. 선점된 요청을 만든 세션이 다시 만들면 409 `transfer_busy` 로 거절하고 앞의 요청을 둔다.
- 선점·올리기·취소를 하면 서버가 계정의 WebSocket(`/v1/ws`)으로 `transfer.changed {requestId, state}` 를 보낸다. `status.changed` 처럼 번호 없이, DB 에 남기지 않는다.
- 새 기기는 주기적으로 묻지 않는다. 올림·취소 신호를 받을 때, WebSocket 이 다시 붙거나 앱이 앞으로 돌아올 때, 선점을 안 뒤 2분이 지났을 때 내려받기를 한 번 부른다.
- 만들기·선점·올리기에 분당 제한을 둔다. 본문 크기 상한을 두고 정해 둔 필드만 받는다. 모델 이름의 제어 문자·방향 제어 문자·짝 없는 surrogate 는 400 이다.
- 로그아웃, 세션 끊기, 같은 기기의 다시 로그인, 재설정, `account logout`, 새 키 만들기는 그 사용자의 요청과 봉인한 값을 지운다.
- 요청과 봉인한 값은 DB 에 두지 않고 Redis 에만 짧게 둔다. 서버는 봉인한 값을 열 수 없다. 요청 본문·QR·MK 는 어떤 로그에도 남기지 않는다. 두 기기는 MK 배열을 쓰고 0 으로 지운다.

### 형식

| 것 | 값 |
|---|---|
| `info` | `pickle.vault.v1.transfer`, base64url 로 적은 r 을 `\n` 으로 이은 UTF-8([가까이 있는지 확인](#가까이-있는지-확인)) |
| `aad` | `pickle.vault.v1.transfer`, 사용자 id, 요청 id, `key_id` 를 `\n` 으로 이은 UTF-8 |
| 평문 | MK 32바이트. 길이가 다르면 버린다 |
| 발신 임시 키 | 봉인마다 새로 만든다 |
| QR | UTF-8 다섯 줄: `pickle.vault.transfer`, 판 번호 `1`, 요청 id, 사용자 id, 공개 키. URL 이 아니다(카메라 앱·딥링크가 열지 않는다) |
| 공개 키 | 32바이트의 base64url. 다르면 거절한다 |

두 플랫폼이 같은 벡터(`schema/fixtures/vault/transfer.json`)로 바이트까지 같은지 확인한다. 형식은 `vault` 의 `VaultTransfer`·`TransferQr`, 어댑터 `ProximityLink` 와 두 플랫폼 구현도 `vault` 에 있다.

### 알림과 표시

- 새 기기가 봉인한 값을 내려받으면 서버는 계정의 모든 기기에 알리고, 이메일 로그인이 있으면 알림 메일을 보낸다([09](09-login.md)). 아이폰의 원격 푸시는 [계정이 생기면](#계정이-생기면)이다.
- 알림은 값을 꺼내기 직전에 큐에 맡기고, 실제로 꺼낸 요청만 보낸다. 푸시, 메일, 금고 줄은 따로 다시 시도한다.
- 알림 메일은 직접 한 것이 아니면 새 키를 만들고 저장했던 비밀번호를 사이트에서 바꾸라고, 다른 세션을 끊으려면 로그인 비밀번호도 새로 정하라고 안내한다.
- 금고 화면에 「키를 가져간 기기: 모델 · 시각」 줄을 둔다. 서버는 지금 키의 것만 모델과 시각을 DB 에 남긴다. 이 줄은 서버가 적는 것이고 접근 기록과 따로다.

### 실패

| 실패 | 동작 |
|---|---|
| 지난 QR, 이미 선점한 요청 | 「QR 이 바뀌었어요. 다시 찍어 주세요」 |
| 만료·취소 | 새 기기는 「다시 만들기」. 키는 바뀌지 않는다 |
| 다른 계정의 QR | 보내지 않고 알린다 |
| 보내는 기기의 키가 서버와 다름 | 보내지 않는다 |
| 열기 실패, 공개 키 불일치, 네트워크 끊김 | 받은 것을 버리고 다시 만든다 |
| 블루투스가 꺼짐 | 「블루투스를 켜 주세요. 두 기기가 가까이 있을 때만 키를 옮겨요.」 |
| 블루투스 권한 거절 | 「블루투스 권한을 허용해야 키를 옮길 수 있어요.」와 「설정 열기」 |
| 안드로이드 11 이하의 새 기기: 위치 권한 거절, 위치 꺼짐 | 「위치 권한을 허용하고 위치를 켜 주세요.」와 「설정 열기」 |
| 기기가 지원하지 않음 | 옮기지 않는다. 아래 안내를 보인다 |
| 광고 시작의 다른 오류 | 「다시 시도해 주세요」. K 는 요청을 취소한다 |
| 시간 안에 못 찾음 | K 에 「가까이에서 다른 기기를 찾지 못했어요. 두 기기를 가까이 두고 다시 해 주세요.」 K 는 요청을 취소하고 새 기기는 「다시 만들기」 |

지원하지 않는 기기는 BLE 가 없는 기기와, 블루투스가 켜진 것을 확인한 뒤에도 advertiser 나 GATT 서버를 얻지 못하거나 광고 시작이 `FEATURE_UNSUPPORTED` 인 안드로이드다. `isMultipleAdvertisementSupported` 는 쓰지 않는다.

블루투스 확인을 할 수 없으면 옮기지 않는다.

- 새 기기: 「이 휴대폰으로는 키를 가져올 수 없어요. 새 키를 만들면 저장한 로그인·카드·비밀 정보가 모두 지워져요. 지금 기기를 계속 쓸 수 있다면 만들지 마세요.」
- 키를 가진 기기: 「이 휴대폰에서는 키를 보낼 수 없어요. 키는 이 휴대폰에 그대로 있어요.」 새 키를 권하지 않는다.

키를 옮기지 않고 「새 키 만들기」를 고르면 지금처럼 저장한 로그인·카드·비밀 정보가 모두 지워지고, 예전 기록을 읽을 수 없고, 연결한 서비스를 다시 연결해야 한다고 경고한 뒤 확인과 다시 로그인을 받는다([03 §2](03-vault.md)). 다른 기기는 「키가 달라요」가 된다.

키를 가진 쪽에는 카메라가 필요하다. 시뮬레이터에는 카메라와 블루투스 확인이 없어, 두 방향을 모두 확인하려고 QR 내용을 붙여 넣는 입력과 가짜 `ProximityLink`(challenge·proof 를 글로 복사해 붙여 넣는다)를 `app/src/debug` 와 `iosApp` 의 Debug 구성에만 둔다. 암호 절차는 진짜 구현과 같다. 안드로이드 debug 빌드는 앱에서 로그인한 뒤 `adb shell am start -n <패키지>/app.pickleclone.debug.TransferPasteActivity` 로 연다. 아이폰은 Debug 구성의 앱을 실행 인자 `-PickleTransferPaste` 로 띄운다. 두 방향 확인은 두 화면의 글을 나르는 스크립트로 한다. 블루투스 실패 테스트는 가짜 구현에 꺼짐·권한 거절·위치 꺼짐·미지원·30초 초과·틀린 proof 를 넣어 화면과 요청 상태를 본다. `ProximityLink` 테스트에는 작은 MTU 를 넣는다. 둘 다 릴리스 산출물에 없는지 테스트로 확인하고, 스테이징에 올리는 빌드가 debug 가 아닌지 확인한다.

| 블루투스 확인을 돌리는 곳 | 되는 것 |
|---|---|
| 단위 테스트 | UUID·challenge·proof 벡터(두 플랫폼) |
| iOS 시뮬레이터 | 가짜 구현만. 실제 블루투스 동작은 **실제 아이폰 필요**([Apple: 하드웨어 기능은 실기기에서 확인](https://developer.apple.com/documentation/xcode/running-your-app-on-simulated-or-physical-devices)) |
| 안드로이드 에뮬레이터 둘 | 가상 라디오 [netsim](https://android.googlesource.com/platform/tools/netsim/+/refs/heads/main/guide/src/README.md)이 가상 기기 사이의 BLE 를 흉내 낸다. 광고와 GATT 서버가 되는지는 10단계에서 돌려 보고 적는다. 안 되면 10단계는 실제 안드로이드 두 대의 확인으로 끝낸다 |
| 실제 아이폰 | 아이폰이 낀 세 방향. 설치 허락을 받은 기기에만 설치한다 |

## 통화

- iOS 의 `CallTransport` 는 `protocol` 의 `EngineCallTransport` 다. Swift 는 LiveKit 방만 감싼 `CallEngine`(`iosApp/iosApp/LiveKitCallEngine.swift`)을 구현하고, 순서·권한·오류 판정은 Kotlin 이 한다. 통화 중 전화가 오면 `phone` 으로 끝낸다. 오디오 세션 설정은 LiveKit SDK 에 맡기되, 마이크를 켜기 전(연습 전화)에도 귀 쪽 스피커를 쓰도록 통화 동안 녹음 겸 재생 세션을 잡아 두고 방에서 나간 뒤 놓는다. 스피커를 켜면 헤드셋이 있어도 큰 스피커로 낸다. SDK 버전은 `Package.resolved` 로 고정한다.
- 첫 버전: 앱이 떠 있을 때의 통화와 연습 전화. 걸려 온 연습 전화는 지금처럼 서버 사건(`phone.changed`)으로 받는 화면이 열리므로 푸시 없이 된다.
- 앱이 꺼졌을 때 울리는 것은 「계정이 생기면」이다.
- 통화 중 앱을 나가도 이어지는 것은 배경 오디오 모드를 넣고, 실기기 확인은 「계정이 생기면」에서 한다.
- 시뮬레이터에서 확인하는 범위

| 것 | 시뮬레이터 | 근거 |
|---|---|---|
| 마이크 입력, 스피커 출력 | Mac 의 장치를 쓴다 | [Apple: 시뮬레이터 환경 설정](https://developer.apple.com/documentation/xcode/configuring-the-environment-of-a-simulated-device) |
| 카메라 내보내기 | 안 됨 (통화는 음성만 쓴다) | [LiveKit Swift SDK](https://github.com/livekit/client-sdk-swift#ios-simulator-limitations) |
| LiveKit 방 접속과 음성 왕복 | 아직 돌려 보지 않았다. 9단계에서 확인한다 | |
| 블루투스 헤드셋, 잠금 화면, 배경 전환 | 확인하지 않는다 | |

## 전송 계약

Ktor 로 바꾸면서 두 엔진에서 같아야 하는 것. 안드로이드의 값은 `protocol` 의 `HttpContractTest`·`WebSocketContractTest` 와 `app` 의 `VaultApiTransportTest` 가 고정한다.

- WebSocket ping 20초(엔진마다 설정).
- HTTP 디스크 캐시를 끈다(Darwin 의 기본 세션 설정은 캐시를 쓴다).
- 메시지 크기 상한을 명시한다(Darwin 의 `maximumMessageSize` 기본은 1 MiB).
- 리다이렉트는 따른다. 301·302·303 은 본문 없는 GET 이 되고 307·308 은 메서드와 본문을 지킨다. 서버가 바뀌면 `Authorization` 을 빼고, https 에서 http 로는 따르지 않는다.
- 연결 10초, 읽기·쓰기는 아무것도 오가지 않는 시간 10초. 입력 카드의 답만 75초.
- 한 서버에 동시 요청 64개(Ktor OkHttp 엔진의 비동기 호출은 기본이 5개다).
- `cancel()` 은 닫는 인사를 주고받지 않고 바로 버리고, 쌓인 말을 내보내지 않는다. Ktor 세션의 취소는 쌓인 말까지 내보내므로 플랫폼마다 소켓을 직접 버린다. 아이폰의 `NSURLSessionWebSocketTask` 는 취소해도 빈 닫기 프레임 하나를 보낸다(답은 기다리지 않는다). 버린 탓에 생기는 실패·닫힘 콜백은 부르지 않는다.
- 재연결 간격은 1·2·4·8초, 그 뒤 15초.
- 업그레이드를 포함한 모든 요청에 `X-Time-Zone`.
- 업그레이드 응답 상태가 401 이면 4401 로 바꾼다. Ktor Darwin 엔진은 401 업그레이드를 실패로 알리지 않아([KTOR-7363](https://youtrack.jetbrains.com/issue/KTOR-7363)) 아이폰은 task 의 응답 상태를 읽는다.
- `User-Agent` 는 안드로이드 `okhttp/<버전>`, 아이폰 `pickle-ios`.
- 아이폰의 `connect` 제한은 따로 없다. 아무것도 오가지 않는 시간 10초가 연결에도 걸린다.
- 아이폰은 쿠키를 저장하지 않는다.
- 주소 검사는 두 플랫폼이 같은 입력을 같게 거절한다.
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
| 2 | designsystem·interpreter 를 KMP 로. 리소스 이전. 글자 속성 판정을 공통 벡터로 고정. `TokenOnlyTest` 가 `commonMain` 을 보게 한다. 빈 `iosApp` 이 고정 카드 한 장을 띄운다. `ios` CI 잡에 앱 빌드 | 단위·화면 캡처 테스트, iOS 빈 구현 없음, `ios` 잡이 `xcodebuild` 로 앱까지 빌드, macOS 잡 시간을 재고 상한을 정한다 | README, development, diagrams(구성) | 2′, 6a |
| 3 | `crypto` 모듈(Ed25519·SHA-256·HMAC·난수)과 vault 를 KMP 로, iOS 암호 구현. `ios` CI 잡(libcrypto, 시뮬레이터 테스트) | 두 플랫폼 벡터 테스트, 에뮬레이터 보관함, 덮어 설치, `THIRD_PARTY_NOTICES.md` | 03-vault, development, diagrams(비밀번호) | 5, 6a |
| 4 | protocol 을 Ktor 로 바꾸고(안드로이드만), 이어서 KMP 로 | [전송 계약](#전송-계약) 테스트, 에뮬레이터 로그인·대화, 스테이징 | development | 5, 6a |
| 5 | storage 인터페이스를 공통으로, iOS 구현 | 단위 테스트, 덮어 설치 | development | 3, 4, 6a |
| 6a | `app` 안에서 의존을 뒤집는다(대화 화면이 다른 탭·통화·푸시를 인터페이스·슬롯으로 받게. 잎 화면이 `AppController` 를 직접 쓰는 곳은 인터페이스로 끊는다) | 화면 테스트 | development | 1–5 |
| 6b | 선행: 2–5, 6a. 먼저 `Vault`·`VaultApi` 를 `ui` 로 옮기고, 이어서 잎 화면(보관함, 마이·아카이브, 연락처·먼저 말하기)을 옮긴다. 잎 화면이 쓰는 통화(기록·화면·`CallController`·`CallTransport`), PC 화면·카드, `AccountLogin`(이메일 화면 포함)도 함께 옮긴다 | 화면 테스트, 에뮬레이터, 화면 캡처 비교 | development, diagrams(구성) | |
| 6c | 대화·카드 화면. 대화 카드가 쓰는 직접 조작(`Takeovers`·`TakeoverCard`·`TakeoverScreen`·`LiveWebView`)도 함께 옮긴다 | 위와 같음, 덮어 설치 | development | |
| 6d | `AppController` | 전체 테스트, 덮어 설치 | development, diagrams(구성) | |
| 7 | `iosApp`: 로그인, 온보딩, 대화. 서버의 [아이폰 지원](#서버에-더할-것) | 시뮬레이터에서 이메일 로그인, 개발용 콜백을 켠 스테이징에서 외부 OIDC, 대화·카드·승인, 서버 테스트 | README, 09-login, keys, staging | 서버 부분은 6b–6d |
| 8 | 나머지 화면을 묶음별로: 보관함 → 마이·아카이브 → 먼저 말하기·연락처 → PC. `QrScanner` 의 iOS 구현은 PC·연락처 묶음에 둔다. `ui` 의 iosMain 에 비워 둔 직접 조작 웹 뷰, 기기 잠금 확인, 문서 미리보기, 보관함 저장·공유, 연락처 공유 창·QR 표시도 그 화면의 묶음에서 채운다 | 묶음마다 두 플랫폼 | README | 9, 10 의 서버 API |
| 9 | 통화·연습 전화(앱이 떠 있을 때), LiveKit Swift | 시뮬레이터와 스테이징에서 통화·연습 전화 왕복 | 07-calls, README | 8, 10 |
| 10 | 선행: 3, 8 의 보관함 묶음과 `QrScanner`. [보관함 키 옮기기](#보관함-키-옮기기): 서버 API(먼저 할 수 있다), 두 플랫폼 화면, [가까이 있는지 확인](#가까이-있는지-확인) | 서버·단위 테스트, 시뮬레이터와 에뮬레이터 사이 두 방향(가짜 `ProximityLink`), 안드로이드 에뮬레이터 둘(안 되면 실제 안드로이드 두 대) 사이의 블루투스 확인, 만료·교체·선점·다른 계정·재사용·다시 로그인·블루투스 실패 테스트, 로그에 본문·QR·MK·r 없음, 릴리스에 붙여 넣기 입력과 가짜 구현 없음 | 03-vault, 09-login, README, diagrams(비밀번호) | 9 |
| 10′ | 선행: 10. **실제 아이폰 필요**(무료 계정으로 할 수 있다). 블루투스 확인의 아이폰 쪽 | 안드로이드 → 아이폰, 아이폰 → 안드로이드, 아이폰 → 아이폰. 상대가 안드로이드면 실제 안드로이드 기기, 아이폰끼리면 아이폰 두 대가 필요하다. 끝나기 전에는 아이폰의 키 옮기기를 확인한 것으로 적지 않는다 | 이 문서 | |
| 마지막 | [계정이 생기면](#계정이-생기면) | 실기기, 스테이징 | README, 셀프호스팅 절, keys, diagrams | |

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
| 로그인(이메일, 외부 OIDC 는 개발용 콜백), 온보딩 | 외부 OIDC 의 Universal Link 콜백 | 위젯, 시리·단축어 |
| 대화, 카드, 승인, 직접 조작 | 원격 푸시 | 결제 |
| 보관함, 사용 기록, 생체 잠금, 키 옮기기 | iCloud Keychain | |
| 마이, 아카이브, 먼저 말하기, 연락처, PC | 초대·연결의 Universal Links | |
| 통화·연습 전화(앱이 떠 있을 때) | 앱이 꺼졌을 때의 전화 수신 | |

## 서버에 더할 것

| 지금 | 아이폰 | 단계 |
|---|---|---|
| 로그인 시작에 플랫폼이 없다 | `GET /auth/start` 의 `platform` 과 `POST /v1/connections/google/start` 의 `platform`(`android`·`ios`)을 `auth_flows`·`connect_flows` 에 저장한다. 없으면 안드로이드다. 로그인 시작은 User-Agent 로 판단하지 않는다 | 7 |
| 앱으로 넘기는 링크가 `intent://` (로그인 표, 연결 콜백, 초대, 연락처) | Universal Link. 개발용 앱 스킴은 환경값으로 켠 서버만 `<스킴>://<서버 호스트>/app/ticket` 꼴로 내준다 | 7 |
| `/.well-known/assetlinks.json` | `apple-app-site-association`(`applinks`·`webcredentials`)과 `IOS_TEAM_ID`·`IOS_BUNDLE_ID` | 7 |
| — | 보관함 키 옮기기 API, 옮긴 알림·메일 | 10 |
| 기기 등록이 `fcmToken` 뿐, 푸시는 데이터 전용에 `android` 블록만 | [푸시](#푸시) | 마지막 |

브라우저에 뜨는 페이지(`/app/ticket`·`/app/connect`·`/join`·`/add`)는 User-Agent 로 안드로이드와 아이폰을 가린다. 안드로이드에는 `intent://` 링크를, 그 밖의 브라우저에는 버튼 없이 「앱이 있는 휴대폰에서 열어 주세요」를 보인다. 아이폰에는 개발용 앱 스킴 링크를 두고, 스킴이 꺼진 서버는 「앱에서 열기」 버튼이 없다. `/join` 은 APK 받는 곳을 빼고 초대 코드만 보인다.

개발용 앱 스킴은 `IOS_DEV_APP_SCHEME` 에 `-dev` 로 끝나는 스킴 이름을 적어 켠다. 다른 값이면 서버가 시작하지 않는다. 스테이징 compose 의 기본값은 `pickleclone-dev` 이고 앱의 개발 빌드가 같은 값을 쓴다. 개발용 앱 스킴은 운영에서 켜지 않으며, 운영 `.env` 에 값이 있으면 배포가 멈춘다. 켜져 있으면 서버가 시작 로그에 경고한다. 켠 스테이징은 시험 계정만 쓴다.

보관함 노드의 플랫폼 값은 폰이 아니라 노드의 실행 환경이다. 아이폰 앱도 같은 확인 값(`PICKLE_VAULT_NODE_TRUST`, [03 §14](03-vault.md#14-운영배포))을 쓰고, 비면 `local` 노드를 받는다.

아이폰 릴리스 빌드는 https 서버만 쓴다. 확인용 스테이징은 https 도메인을 쓰고, 로컬 http 서버는 개발 빌드의 ATS 예외로만 연다. URL 스킴 등록과 ATS 예외는 Debug 구성의 Info.plist 에만 들어간다. 시뮬레이터에는 Secure Enclave 가 없을 수 있어 Debug 시뮬레이터 빌드는 소프트웨어 키(`SoftwarePhoneKey`)를 쓰고, 릴리스에 들어가지 않는지 테스트로 확인한다.

## 계정이 생기면

| 유료 계정 없이 시뮬레이터에서 | 유료 Apple Developer 계정이나 실기기가 있어야 |
|---|---|
| 컴파일, 공통 테스트, 화면, 한글 글꼴·입력 | 원격 푸시(APNs) |
| 로그인(이메일, 개발용 콜백), 대화, 카드 | Universal Links (Associated Domains) |
| 보관함 암호, Keychain, 키 옮기기(가짜 블루투스 확인) | iCloud Keychain |
| 통화·연습 전화(앱이 떠 있을 때) | 앱이 꺼졌을 때의 전화 수신 |
| | TestFlight 배포, 실기기의 카메라·마이크·블루투스·Secure Enclave·배경 동작 |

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
| 번들 ID, 팀 ID | 서버 `.env` 의 `IOS_BUNDLE_ID`·`IOS_TEAM_ID` | Universal Links |
| 개발용 앱 스킴 켜기 | 서버 `.env` 의 `IOS_DEV_APP_SCHEME` | 무료 계정에서 외부 OIDC 를 쓸 때(개발용, 기본 꺼짐) |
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
- `ios` 잡을 새로 두고 GitHub 의 표준 macOS 러너에서 돌린다. libcrypto 빌드, 시뮬레이터용 컴파일, `iosSimulatorArm64Test`, `xcodebuild` 를 차례로 한다(`xcodebuild` 는 `iosApp` 이 생기는 2단계부터). Kotlin/Native 도구, Gradle, libcrypto 를 캐시한다. 의존 라이브러리의 정적 캐시(`~/.konan`)는 main 의 `app-cache` 가 프레임워크 링크까지 해서 채우고, 키는 `libs.versions.toml` 과 빌드 파일이다.
- `pr-check.yml` 의 필요한 잡과 결과 판정, 변경 분류 스크립트, 통과 기록, `release.yml`, `app-cache.yml` 의 경로에 `crypto`·`ui`·`iosApp` 을 더한다.
- `ui` 의 iOS 테스트는 만들지 않는 것이 기본이다. Compose 까지 묶는 테스트 바이너리의 K/N 링크가 2~4분 든다. 화면이 아닌 로직은 `protocol`·`vault` 같은 아래 모듈에 두고 거기서 테스트한다. `ui/src` 에 공통·iOS 테스트 소스가 없으면 링크와 실행을 건너뛰고, 생기면 다시 돌린다.
- macOS 잡이 `app` 잡보다 길면 PR 시간이 늘어난다. 2단계에서 잰 `ios` 잡은 캐시가 없을 때 13분, 있을 때 4–8분이고 상한은 20분이다. `app` 잡은 캐시 없이 9분으로 2단계 전(6–9분)과 같은 범위다.
