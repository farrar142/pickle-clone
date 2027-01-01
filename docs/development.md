# 개발과 테스트

서버(TypeScript, Fastify)와 Android 앱 모노레포. 내 도메인에 배포하려면 [셀프호스팅](../README.md#셀프호스팅). 운영은 [operations.md](operations.md), 스테이징은 [staging.md](staging.md).

명령은 따로 적지 않으면 저장소 루트에서 bash 로 실행한다.

## 필요한 것

- Node.js 22.9 이상, pnpm 10(`corepack enable`)
- Docker(로컬 Postgres·Redis·MinIO와 통합 테스트)

## 설치

```sh
pnpm install
cp .env.example .env
```

`.env` 에서 로컬 DB 계정을 채운다(`compose.yaml` 이 같은 값으로 Postgres 를 만든다).

```
DB_USER=pickle
DB_PASSWORD=pickle
DB_NAME=pickle
```

포트·프로젝트 이름은 `.env` 의 `DEV_*` 키로 바꾼다.

## 로컬 서비스

```sh
pnpm dev:up      # Postgres·Redis·MinIO (127.0.0.1 에만 열림)
pnpm dev:down
```

## 마이그레이션

```sh
pnpm migrate     # server/packages/db/drizzle 의 SQL 을 적용. 다시 실행해도 변화 없음
```

(`migrate` 가 db 패키지를 먼저 빌드하므로 새로 받은 직후에도 된다.)

스키마(`server/packages/db/src/schema.ts`)를 바꾼 뒤에는 `pnpm --filter @pickle/db generate` 로 새 마이그레이션을 만든다. 접속 정보는 `DATABASE_URL`, 없으면 `DB_USER`·`DB_PASSWORD`·`DB_NAME`(+`DB_HOST`·`DB_PORT`).

## 초대 코드 발급

```sh
pnpm build && pnpm --filter @pickle/db invite --count 5 --by 이름   # 코드를 화면에 한 번만 출력한다(DB 에는 해시만 남는다)
```

## 로그인

로컬에서는 외부 OIDC 자리에 개발용 mock IdP 를 쓴다. `.env` 에 아래 값을 더 채운다.

| 키 | 로컬 값 |
|---|---|
| `PUBLIC_BASE_URL` | `http://127.0.0.1:8080` |
| `PICKLE_AUTH_ISSUER` | `http://127.0.0.1:8090` (mock IdP, `DEV_IDP_PORT`) |
| `PICKLE_AUTH_CLIENT_ID` · `PICKLE_AUTH_CLIENT_SECRET` | 아무 값(`dev-client` · `dev-secret`) |
| `PICKLE_AUTH_REDIRECT_URI` | `http://127.0.0.1:8080/auth/callback` |
| `OIDC_PROVIDERS` | `main` |
| `OIDC_MAIN_ISSUER` · `_CLIENT_ID` · `_CLIENT_SECRET` · `_REDIRECT_URI` | `PICKLE_AUTH_*` 의 같은 값 |
| `OIDC_MAIN_ALLOW_HTTP` · `OIDC_MAIN_SUBJECT_KEY` | `1` · `oidc` |
| `OIDC_MAIN_BUTTONS` | `google:Google로 계속하기,kakao:카카오로 계속하기` |
| `SESSION_JWT_SECRET` | 32자 이상 아무 문자열 |
| `PHONEBOOK_KEY` | 아무 문자열. 비우면 번호 연락처를 끈다 |
| `REDIS_URL` | `redis://127.0.0.1:46379` (`pnpm dev:up` 의 Redis) |

## 실행

```sh
pnpm dev:up
pnpm migrate
pnpm dev:idp     # mock IdP(127.0.0.1:8090). 로그인 화면에서 dev-user-1~3 을 고른다. 개발 전용
pnpm start       # 다른 터미널에서. 빌드 후 API 서버, 기본 127.0.0.1:8080
curl http://127.0.0.1:8080/healthz
```

대화와 작업은 worker 가 처리한다(`pnpm --filter @pickle/worker start`). 주소·포트는 아래 「서버 주소와 포트」.

### 키 없이 대화 테스트

```sh
pnpm dev:fake-llm     # mock Anthropic(127.0.0.1:8099). 마크다운이 든 답을 돌려준다
```

worker 의 `.env` 에 `ANTHROPIC_API_KEY=아무값`, `ANTHROPIC_BASE_URL=http://127.0.0.1:8099/v1` 을 둔다.

### 에뮬레이터로 가입까지

```sh
pnpm build && pnpm --filter @pickle/db invite --count 1 --by 나     # 초대 코드
adb reverse tcp:8080 tcp:8080                                       # 앱·Custom Tab 이 서버를 본다
adb reverse tcp:8090 tcp:8090                                       # Custom Tab 이 mock IdP 를 본다
cd android && ./gradlew assembleProdDebug -Ppickle.serverUrl=http://127.0.0.1:8080
adb install -r app/build/outputs/apk/prod/debug/app-prod-debug.apk
```

초대 코드 입력 → Google·카카오 → mock IdP 의 사용자 고르기 → 약관 → 이름·생년월일 → 피클 이름 순으로 간다. 세팅이 끝나는 것은 worker 가 처리한다.

## 테스트·검사

```sh
pnpm lint
pnpm typecheck
pnpm test        # DB 통합 테스트는 TEST_DATABASE_URL 필요(.env.example 에 로컬 값이 있다)
bash scripts/ci/check_public.sh      # 공개 저장소 검사
bash scripts/ci/compose_check.sh     # 운영 compose·.env.example 검사
bash deploy/deploy_test.sh           # 배포 스크립트 테스트
bash scripts/ci/start_smoke.sh       # start.sh 로 실행해 가입·채팅까지 확인하고 내린다(빈 검사 기계용 — 방화벽을 바꾼다)
```

## Android 앱

필요한 것: JDK 17 이상, Android SDK(플랫폼 36). `ANDROID_HOME` 을 잡거나 `android/local.properties` 에 `sdk.dir=<SDK 경로>` 를 적는다.

```sh
cd android
./gradlew testProdDebugUnitTest assembleProdDebug     # JVM 테스트(해석기·fixtures·Compose 화면)과 debug APK
./gradlew prCheck                                     # 모든 모듈의 debug lint·단위 테스트(pr-check 와 같음)
./gradlew releaseLint                                 # release lint(release.yml 이 APK 를 배포할 때)
adb install -r app/build/outputs/apk/prod/debug/app-prod-debug.apk
```

아이폰용 공통 코드(`crypto`·`vault`·`designsystem`·`interpreter`·`storage`·`ui`·`protocol`)와 `iosApp` 은 Apple Silicon Mac 과 Xcode 가 있어야 테스트한다.

```sh
cd android
./gradlew :crypto:iosSimulatorArm64Test :vault:iosSimulatorArm64Test :designsystem:iosSimulatorArm64Test :interpreter:iosSimulatorArm64Test :ui:iosSimulatorArm64Test :storage:iosSimulatorArm64Test :protocol:iosSimulatorArm64Test
xcodebuild -project ../iosApp/iosApp.xcodeproj -scheme iosApp -destination 'generic/platform=iOS Simulator' -configuration Debug ARCHS=arm64 build
```

- 처음 한 번 `crypto/build-libcrypto.sh` 가 OpenSSL 공식 소스를 받아 해시를 확인하고 `crypto/build/openssl` 에 `libcrypto.a` 를 만든다.
- `iosApp` 은 로그인·온보딩·대화·카드·승인·통화까지 된다. Xcode 로 `iosApp/iosApp.xcodeproj` 를 열어 시뮬레이터에서 실행한다. 빌드 단계가 Gradle 로 `PickleShared` 프레임워크(`ui`)를 만든다.
- 서버 주소는 빌드 설정 `PICKLE_SERVER_URL`, 개발용 콜백 스킴은 `PICKLE_APP_SCHEME`(Debug 기본 `pickleclone-dev`, Release 는 빈 값)이다. 저장소의 기본 주소는 예시라 로컬 서버를 쓰려면 `xcodebuild … PICKLE_SERVER_URL=http://localhost:<API_PORT>` 처럼 넘긴다. 직접 조작은 `PICKLE_LIVE_URL=http://localhost:<LIVE_BIND_PORT>`(기본 18421)를 함께 넘겨야 열린다. http 는 Debug 빌드에서 로컬 주소만 된다. 이메일 로그인에 필요한 서버 값은 `LOGIN_METHODS=password` 와 메일 설정이다.
- 실제 아이폰 시험은 `iosApp/DeviceTest.xcconfig` 를 덮어 짓는다. 본 앱과 다른 번들 id 로 깔리고 빌드 때 넣은 http 서버에 붙는다. `xcodebuild -project iosApp/iosApp.xcodeproj -scheme iosApp -destination 'generic/platform=iOS' -configuration Debug -xcconfig iosApp/DeviceTest.xcconfig DEVELOPMENT_TEAM=<팀 ID> PICKLE_SERVER_URL=<서버 주소> -allowProvisioningUpdates build`. 본 앱의 프로파일이 이미 있으면 위젯 확장만 `-scheme PickleWidget` 과 `-allowProvisioningUpdates` 로 한 번 빌드해 프로파일을 받고, 본 앱은 그 옵션 없이 빌드한다. 번들 id 가 겹치면 `PICKLE_BUNDLE_SUFFIX=<접미사>` 를 함께 넘긴다. 홈 화면 위젯도 함께 깔리며 App ID `<번들 id>.widget` 하나가 더 든다(무료 계정은 App ID 수에 제한이 있다). `PICKLE_WIDGET=0` 을 넘기면 위젯을 뺀다. `PICKLE_OTHER_SERVER_URL=<운영 서버 주소>` 를 넘기면 운영 링크를 열 때 그렇다고 알린다(본 앱은 같은 설정에 시험 서버 주소를 넣는다).
- 홈 화면 위젯은 `iosApp/PickleWidget`(확장)과 `iosApp/WidgetShared`(앱과 함께 쓰는 인텐트)다. 앱이 이름·모습·그림을 쓰고 확장은 읽기만 한다. 읽지 못하면 위젯은 기본 그림과 「피클」을 보이고 버튼은 동작한다.
- 공유 받기는 `iosApp/PickleShare`(확장)가 App Group 의 `share-inbox` 에 담고 앱이 채팅에 들어올 때 비운다. App Group 이 없는 `DeviceTest.xcconfig` 구성에는 들어가지 않는다.
- 넘기는 길은 빌드 설정 `PICKLE_WIDGET_SHARE` 가 고른다. `appgroup`(기본, Release·유료 팀)은 App Group 폴더, `keychain`(`DeviceTest.xcconfig`)은 키체인 공유 그룹의 항목 하나다. `keychain` 은 앱을 덮어 깐 뒤 앱을 한 번 열어야 위젯에 값이 다시 나온다.
- App Group 을 쓰려면 Xcode 화면(Signing & Capabilities)이나 Apple 개발자 사이트에서 그룹을 등록해야 한다. `-allowProvisioningUpdates` 는 App ID 에 App Groups 기능만 켠다.
- CI 는 `pr-check` 의 `ios` 잡이 `app` 잡과 함께 돈다. 저장소 변수 `PICKLE_IOS` 가 `false` 면 돌지 않는다.
- 새 OpenSSL 3.5.x 가 나오면 `openssl-check` 워크플로가 이슈를 연다.

- Compose 는 Compose Multiplatform 좌표를 쓴다(`gradle/libs.versions.toml`). 화면 테스트가 effect 디스패처를 따로 다뤄야 하면 `androidx.compose.ui.test.junit4.v2` 규칙을 쓴다.
- debug 빌드도 앱 목록의 아이콘은 「피클 클론」 하나다. debug 전용 미리보기 둘은 `adb` 로 연다(`<설치 ID>` 의 기본값은 `app.pickleclone.android`, staging 빌드는 뒤에 `.staging`).

| 화면 | 여는 명령 |
|---|---|
| 번들 미리보기(`schema/fixtures` 의 작업 카드를 상태별로) | `adb shell am start -n <설치 ID>/app.pickleclone.debug.BundlePreviewActivity` |
| [디자인 시스템](design/system.md) 미리보기 | `adb shell am start -n <설치 ID>/app.pickleclone.debug.DesignPreviewActivity` |

- 화면과 `AppController` 는 `ui` 모듈에 있다([명세 13](spec/13-multiplatform.md)). `app` 에는 `MainActivity`, `PickleApp`, `CallService`, `push/`, `scan/` 같은 안드로이드 컴포넌트와 어댑터 구현만 둔다. `ui` 는 `app` 을 참조할 수 없으므로 `app` 쪽 기능은 인터페이스·슬롯·`CompositionLocal` 로 받는다. 화면 문구는 `ui/src/commonMain/composeResources` 에 둔다. `app/src/main/res` 에는 알림·서비스·매니페스트가 리소스 id 로 읽는 문구만 둔다.
- 서명이 다른 APK(직접 빌드한 것과 릴리스에서 받은 것)는 덮어 설치할 수 없다. 지우고 다시 설치한다.
- `google-services.json` 은 커밋하지 않는다. 없으면 FCM 없이 빌드한다.
- README 의 화면 그림(`docs/design/screenshots/app-*.png`)은 화면 테스트가 그린 것이다. `./gradlew :app:testProdDebugUnitTest --tests '*ScreenshotTest' -Ppickle.screenshotDir=<폴더>` 로 다시 만든다(`chat-basic-light`, `card-permission-open`, `permit-level`).

## 컴퓨터 작업(로컬)

컴퓨터 작업(브라우저·파일)을 로컬에서 돌리려면 worker 와 launcher 를 컨테이너로 실행한다. 윈도·맥 호스트에서는 작업마다 생기는 컴퓨터 컨테이너의 IP 에 닿을 수 없어서, 그 컨테이너에 접속하는 worker 도 같은 docker 안에 있어야 한다. API 서버(`pnpm start`)와 mock IdP 는 호스트에서 그대로 돈다.

```sh
pnpm dev:up
pnpm migrate
docker pull ghcr.io/farrar142/pickle-clone@sha256:10e86f7bf2dae0334b93545d3fd8c958c0b9c2d00d92a2959b8994558058d036   # 컴퓨터 이미지(.env 의 COMPUTER_IMAGE 와 같은 값). 작업 시작 때는 받지 않는다
docker compose --profile computer up -d --build                         # launcher·worker
```

- `.env` 에 모델 키(`ANTHROPIC_API_KEY` 또는 `AI_*` 페더레이션 값과 `PICKLE_AUTH_ISSUER`)가 있어야 작업이 돈다. 컨테이너 안에서 DB·Redis·MinIO·launcher 주소는 compose 가 `db`·`redis`·`minio`·`launcher` 로 덮어쓴다.
- launcher 는 8090 을 호스트에 열지 않는다(mock IdP 의 `DEV_IDP_PORT=8090` 과 겹치지 않는다). worker 와는 `launcher` 내부 네트워크로만 이어진다.
- launcher 는 같은 compose 프로젝트의 `worker` 컨테이너를 작업 네트워크에 연결한다. 프로젝트 이름은 `DEV_PROJECT_NAME`(기본 `pickle-dev`).
- 동시 실행·메모리·CPU 는 `COMPUTER_MAX_CONCURRENT`·`COMPUTER_MEM_LIMIT`·`COMPUTER_CPUS`. 컴퓨터 없이 함께 도는 작업 수는 `TASK_MAX_WITHOUT_COMPUTER`(기본 4).
- 끝낼 때 `docker compose --profile computer down`. 남은 컴퓨터 컨테이너는 worker 가 1분마다 정리한다.

## 직접 조작(로컬)

```sh
docker compose --profile computer --profile live up -d --build   # live http://127.0.0.1:18421, coturn
```

api(호스트)와 worker 의 `.env` 에 `LIVE_PUBLIC_URL=http://127.0.0.1:18421`, `LIVE_INTERNAL_TOKEN=dev-live-token-fake`, `LIVE_TURN_SECRET=dev-turn-secret-fake`, `LIVE_TURN_URLS=turn:<LIVE_TURN_IP>:3478` 을 둔다. 영상까지 지나가게 하려면 리눅스에서 `LIVE_TURN_IP` 를 컨테이너에서 닿는 호스트 주소로 준다.

## 메일·일정 연결(mock Google)

```sh
docker compose --profile vault --profile vault-setup run --rm -T vault-setup < deploy/vault-node/setup.sh
docker compose --profile vault --profile llm --profile google up -d --build --wait
```

「로그인」의 값에 더해 `.env` 에 아래를 둔다.

```
CONNECTIONS_ENABLED=1
ANTHROPIC_API_KEY=fake-dev-llm-key
ANTHROPIC_BASE_URL=http://127.0.0.1:8092/v1
DEV_LLM_ALLOW=1

VAULT_GATE_URL=http://127.0.0.1:48090
VAULT_GATE_API_TOKEN=dev-api-token-fake
VAULT_GATE_WORKER_TOKEN=dev-worker-token-fake
VAULT_LOG_NAME=pickle-log
VAULT_LOG_READ_ACCESS_KEY=devreaduser
VAULT_LOG_READ_SECRET_KEY=dev-read-secret-fake
MINIO_ENDPOINT=http://127.0.0.1:49000
MINIO_ROOT_USER=pickle
MINIO_ROOT_PASSWORD=pickle-local-only

GOOGLE_CLIENT_ID=dev-google-client
GOOGLE_CLIENT_SECRET=dev-google-secret
GOOGLE_AUTH_URL=http://127.0.0.1:8094/o/oauth2/v2/auth
GOOGLE_TOKEN_URL=http://127.0.0.1:8094/token
GOOGLE_REVOKE_URL=http://127.0.0.1:8094/revoke
GMAIL_API_URL=http://127.0.0.1:8094
CALENDAR_API_URL=http://127.0.0.1:8094/calendar/v3
```

에뮬레이터는 `adb reverse tcp:8094 tcp:8094` 를 더한다. 앱에서 Google 을 연결하면 동의 화면에 「가짜 Google」이 뜨고, 메일·일정은 만들어 낸 것이다. 아침 브리핑은 가입을 마치면 켜져 있다.

## 테스트용 쇼핑몰

```sh
docker compose --profile shop up -d --build dev-shop   # http://127.0.0.1:8091 (DEV_SHOP_PORT)
curl http://127.0.0.1:8091/__hits                      # 페이지별 요청 횟수
```

## 스텁 모델 서버

```sh
docker compose --profile llm up -d --build dev-llm   # http://127.0.0.1:8092/v1 (DEV_LLM_PORT)
```

worker 의 env 와 알아듣는 말은 [dev-llm.md](dev-llm.md).

## 서버 주소와 포트

| 어디서 | 주소 |
|---|---|
| 앱 | 기본 주소는 `android/app/build.gradle.kts` 에 있다(헬스 `/healthz`). 빌드 때 `./gradlew assembleProdDebug -Ppickle.serverUrl=http://127.0.0.1:8080` 또는 환경 변수 `PICKLE_SERVER_URL` 로 바꾼다(App Link 필터·평문 허용도 그 값을 따른다) |
| 운영 | 프록시 → `127.0.0.1:18420`(`.env` 의 `API_BIND_PORT`) → 컨테이너 api 8080 |
| `start.sh` 로 배포한 서버 | `https://api.<PICKLE_DOMAIN>` → 프록시 443 → 컨테이너 api 8080 |
| 로컬 `pnpm start` | `127.0.0.1:8080`(`API_HOST`·`API_PORT`). 에뮬레이터에서는 `adb reverse tcp:8080 tcp:8080` |

## 구성

| 경로 | 내용 |
|---|---|
| `server/apps/api` | HTTP·WebSocket 서버 |
| `server/packages/db` | Drizzle 스키마·마이그레이션·`appendEvent` |
| `server/packages/protocol` | 서버 주도 UI 식 해석기·번들 검증기·이벤트 타입 |
| `android/` | Kotlin·Compose 앱: `app`·`protocol`·`interpreter`(번들 해석·렌더, KMP)·`designsystem`(토큰·컴포넌트, KMP)·`storage`(KMP)·`ui`(화면과 화면 상태, KMP)·`vault`(보관함, KMP)·`crypto`(암호 어댑터, KMP) |
| `iosApp/` | 아이폰 앱(Xcode 프로젝트, Swift 셸) |
| `schema/` | UI 번들·이벤트 JSON Schema와 공용 fixtures |
| `deploy/`, `docker-compose.prod.yml`·`docker-compose.live.yml`, `Jenkinsfile` | 운영 배포 |

전체 구성은 [README 의 아키텍처](../README.md#아키텍처), 그림은 [diagrams](diagrams/README.md).
