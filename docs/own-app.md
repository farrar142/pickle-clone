# 자기 앱 짓기

자기 서버에 붙는 안드로이드 앱을 포크의 GitHub Actions 가 짓고 포크의 Releases 에 올린다. 서버는 공인 인증서로 HTTPS 를 내는 자기 도메인에 띄워 둔다.

1. 저장소를 포크하고, 포크의 Actions 탭에서 워크플로를 켠다.
2. Settings → Secrets and variables → Actions 에 아래 값을 넣는다.
3. Actions → `release` → 「Run workflow」. 끝나면 Releases 에 `pickle-0.1.N.apk` 가 올라온다(태그 `app-N`).

## 값

| 이름 | 종류 | 값 | 없으면 |
|---|---|---|---|
| `PICKLE_SERVER_URL` | 변수 | 서버의 `https://` 주소 | APK 를 짓지 않는다 |
| `PICKLE_APPLICATION_ID` | 변수 | 설치 ID(예: `com.example.mypickle`) | `app.pickleclone.android` |
| `PICKLE_APP_NAME` | 변수 | 앱 이름 | `피클 클론` |
| `ANDROID_KEYSTORE_BASE64` · `ANDROID_KEYSTORE_PASSWORD` · `ANDROID_KEY_ALIAS` · `ANDROID_KEY_PASSWORD` | 비밀 | 서명 키 | 저장소의 공개 debug 키 |
| `GOOGLE_SERVICES_JSON_BASE64` | 비밀 | [Firebase](keys.md#firebase푸시-알림) 의 `google-services.json`. 패키지 이름이 `PICKLE_APPLICATION_ID` 와 같아야 한다 | 푸시 없이 낸다 |

파일을 한 줄로 바꿀 때는 `base64 -w0 <파일>`(macOS 는 `base64 -i <파일>`).

## 서명 키

한 번 만들어 보관한다. 키나 설치 ID 를 바꾸면 깔린 앱을 덮어쓰지 못해 지우고 다시 깔아야 한다.

```sh
keytool -genkeypair -keystore my.keystore -alias my -keyalg RSA -keysize 2048 -validity 10000
```

## App Link

로그인에서 앱으로 돌아오는 링크가 열리려면 서버의 `.env` 에 같은 설치 ID 와 서명 지문을 넣는다.

```sh
keytool -list -v -keystore my.keystore -alias my | grep SHA256
```

```
ANDROID_PACKAGE=com.example.mypickle
ASSETLINKS_EXTRA_SHA256=<SHA256: 뒤의 값>
```

`https://<서버>/.well-known/assetlinks.json` 에 두 값이 보이면 된다.
