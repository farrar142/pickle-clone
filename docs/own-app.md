# 자기 앱 빌드

자기 서버에 접속하는 안드로이드 앱을 포크의 GitHub Actions 가 빌드해 포크의 Releases 에 올린다. 서버는 공인 인증서로 HTTPS 를 제공하는 자기 도메인에 배포해 둔다.

1. 저장소를 포크하고, 포크의 Actions 탭에서 워크플로를 켠다.
2. Settings → Secrets and variables → Actions 에 아래 값을 넣는다.
3. Actions → `release` → 「Run workflow」. 끝나면 Releases 에 `pickle-0.1.N.apk` 가 올라온다(태그 `app-N`).

## 값

| 이름 | 종류 | 값 | 없으면 |
|---|---|---|---|
| `PICKLE_SERVER_URL` | 변수 | 서버의 `https://` 주소 | APK 를 빌드하지 않는다 |
| `PICKLE_APPLICATION_ID` | 변수 | 설치 ID(예: `com.example.mypickle`) | `app.pickleclone.android` |
| `PICKLE_APP_NAME` | 변수 | 앱 이름 | `피클 클론` |
| `ANDROID_KEYSTORE_BASE64` · `ANDROID_KEYSTORE_PASSWORD` · `ANDROID_KEY_ALIAS` · `ANDROID_KEY_PASSWORD` | 비밀 | 서명 키 | 저장소의 공개 debug 키 |
| `GOOGLE_SERVICES_JSON_BASE64` | 비밀 | [Firebase](keys.md#firebase푸시-알림) 의 `google-services.json`. 패키지 이름이 `PICKLE_APPLICATION_ID` 와 같아야 한다 | 푸시 없이 빌드한다 |

「의견 보내기」 받는 주소는 앱 빌드 값이 아니다. 서버 `.env` 의 `FEEDBACK_EMAIL` 에 넣는다.

파일을 한 줄로 바꿀 때는 `base64 -w0 <파일>`(macOS 는 `base64 -i <파일>`).

## 서명 키

한 번 만들어 보관한다. 키나 설치 ID 를 바꾸면 설치된 앱에 덮어 설치하지 못해 지우고 다시 설치해야 한다.

```sh
keytool -genkeypair -keystore my.keystore -alias my -keyalg RSA -keysize 2048 -validity 10000
```

## App Link

로그인에서 앱으로 돌아오는 링크가 열리려면 서버의 `.env` 에 같은 설치 ID 와 서명 지문을 넣는다.

| 빌드 | 서명 키 |
|---|---|
| 내 컴퓨터의 `./gradlew assembleProdDebug` | 저장소의 공개 키 `android/app/pickle-debug.keystore`(`~/.android/debug.keystore` 가 아니다) |
| Actions `release`, 서명 키 비밀을 넣었을 때 | 그 비밀의 내 키 |
| Actions `release`, 비웠을 때 | 위의 공개 키 |

지문은 만들어진 APK(Releases 에서 받은 것 또는 로컬 빌드)에서 읽는다. `apksigner` 는 Android SDK 의 `build-tools/<버전>/` 에 있다.

```sh
apksigner verify --print-certs pickle-0.1.N.apk
```

```
ANDROID_PACKAGE=com.example.mypickle
ASSETLINKS_EXTRA_SHA256=<certificate SHA-256 digest 값>
```

저장소의 공개 키 지문은 서버에 이미 들어 있어, 내 키로 서명할 때만 `ASSETLINKS_EXTRA_SHA256` 이 필요하다. `https://<서버>/.well-known/assetlinks.json` 에 설치 ID 와 서명 지문이 보이면 된다.

## 아이폰

Mac, Xcode, 유료 Apple 개발자 계정이 필요하다. Xcode 에 계정을 로그인해 두고 저장소 루트에서 빌드한다.

```sh
xcodebuild -project iosApp/iosApp.xcodeproj -scheme iosApp -configuration Release -xcconfig iosApp/Production.xcconfig \
  -destination 'generic/platform=iOS' -derivedDataPath iosApp/build -allowProvisioningUpdates \
  DEVELOPMENT_TEAM=<팀 ID> PICKLE_BUNDLE_ID=com.example.mypickle PICKLE_SERVER_HOST=<서버 호스트> build
xcrun devicectl device install app --device <기기> iosApp/build/Build/Products/Release-iphoneos/iosApp.app
```

홈 화면 위젯과 공유 받기 때문에 서명에는 App ID 셋(`<번들 ID>`, `<번들 ID>.widget`, `<번들 ID>.share`)과 App Group `group.<번들 ID>` 가 든다. `-allowProvisioningUpdates` 는 그룹을 등록하지 않으므로, Xcode 화면이나 Apple 개발자 계정에서 세 App ID 에 App Groups 를 켜고 같은 그룹을 넣는다. 등록 없이 기기에서 시험하려면 App Group 대신 키체인 공유를 쓰는 기기 시험 구성(`iosApp/DeviceTest.xcconfig`, 공유 받기는 빠진다)을 쓴다.

원격 푸시와 잠금 화면 현황은 기본으로 빠진다. 넣으려면 Firebase 의 iOS 앱에 APNs 키를 올리고, 받은 `GoogleService-Info.plist` 를 `iosApp/iosApp/` 에 둔 뒤 빌드 명령에 `PICKLE_PUSH=1` 을 더한다. App ID `<번들 ID>.notify` 가 하나 더 들고(App Groups), `<번들 ID>` 에는 Push Notifications 를 켠다.

`PICKLE_SERVER_HOST` 는 `https://` 를 뺀 호스트만 적는다. 직접 조작 화면은 `https://live.<PICKLE_SERVER_HOST>` 를 열고, 주소가 다르면 `PICKLE_LIVE_URL=https:/$()/<호스트>` 를 함께 넘긴다. 외부 OIDC 로그인이 앱으로 돌아오려면 서버의 `.env` 에 같은 팀 ID 와 번들 ID 를 넣고 다시 배포한 뒤 설치한다.

```
IOS_TEAM_ID=<팀 ID>
IOS_BUNDLE_ID=com.example.mypickle
```

`https://<서버>/.well-known/apple-app-site-association` 에 `<팀 ID>.<번들 ID>` 가 보이면 된다. iOS 는 설치할 때 Apple CDN 을 거쳐 이 파일을 읽으므로 서버는 공인 인증서로 밖에서 열려야 한다. 서버를 바꾸기 전에 설치했다면 앱을 지우고 다시 설치한다. 아이폰 원격 푸시는 아직 없다.
