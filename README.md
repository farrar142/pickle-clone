# pickle-clone

피클 서비스의 클론. 서버(TypeScript, Fastify)와 Android 앱 모노레포. 명세는 [docs/spec/01-first-slice.md](docs/spec/01-first-slice.md), 운영은 [docs/operations.md](docs/operations.md).

## 필요한 것

- Node.js 22.9 이상, pnpm 10(`corepack enable`)
- Docker(로컬 Postgres·Redis·MinIO와 통합 시험)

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

스키마(`server/packages/db/src/schema.ts`)를 바꾼 뒤에는 `pnpm --filter @pickle/db generate` 로 새 마이그레이션을 만든다. 접속 정보는 `DATABASE_URL`, 없으면 `DB_USER`·`DB_PASSWORD`·`DB_NAME`(+`DB_HOST`·`DB_PORT`).

## 초대 코드 발급

```sh
pnpm build && pnpm --filter @pickle/db invite --count 5 --by 이름   # 코드를 화면에 한 번만 찍는다(DB 에는 해시만 남는다)
```

## 실행

```sh
pnpm start       # 빌드 후 API 서버. 기본 127.0.0.1:8080
curl http://127.0.0.1:8080/healthz
```

주소·포트는 아래 「서버 주소와 포트」.

## 시험·검사

```sh
pnpm lint
pnpm typecheck
pnpm test        # DB 통합 시험은 TEST_DATABASE_URL 필요(.env.example 에 로컬 값이 있다)
bash scripts/ci/check_public.sh      # 공개 저장소 검사
bash scripts/ci/compose_check.sh     # 운영 compose·.env.example 검사
bash deploy/deploy_test.sh           # 배포 스크립트 시험
```

## Android 앱

필요한 것: JDK 17 이상, Android SDK(플랫폼 36). `ANDROID_HOME` 을 잡거나 `android/local.properties` 에 `sdk.dir=<SDK 경로>` 를 적는다.

```sh
cd android
./gradlew test assembleDebug       # JVM 시험(해석기·fixtures·Compose 화면)과 debug APK
./gradlew lintDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

- debug 빌드에는 런처 아이콘이 둘 있다. 「피클 번들 미리보기」는 `schema/fixtures` 의 작업 카드를 상태별로 보여 주는 debug 전용 화면이다. 일반 「피클」은 아직 빈 화면이다.
- GitHub Release 에서 받은 APK 도 `adb install -r` 로 판끼리 업데이트된다. 릴리스 키가 등록되기 전에는 저장소의 고정 debug 키(`android/app/pickle-debug.keystore`, 공개 값)로 서명하고, 등록된 뒤에는 릴리스 키로 서명하므로 그 전환 때 한 번은 지우고 다시 깔아야 한다.
- `google-services.json` 은 커밋하지 않는다. 없으면 FCM 없이 빌드한다.

## 서버 주소와 포트

| 어디서 | 주소 |
|---|---|
| 앱 | 기본 `https://pickle.sandcorp.co.kr` (헬스 `/healthz`). 빌드 때 `./gradlew assembleDebug -Ppickle.serverUrl=http://127.0.0.1:8080` 또는 환경 변수 `PICKLE_SERVER_URL` 로 바꾼다(App Link 필터·평문 허용도 그 값을 따른다) |
| 운영 | 프록시 → `127.0.0.1:18420`(`.env` 의 `API_BIND_PORT`) → 컨테이너 api 8080 |
| 로컬 `pnpm start` | `127.0.0.1:8080`(`API_HOST`·`API_PORT`). 에뮬레이터에서는 Android 문서의 호스트 루프백 별칭으로 8080 |

앱이 로컬 서버를 보게 하는 설정(debug 전용 `BASE_URL`·cleartext 예외)은 앱이 서버를 부르기 시작하는 티켓에서 넣는다.

## 구성

| 경로 | 내용 |
|---|---|
| `server/apps/api` | HTTP·WebSocket 서버 |
| `server/packages/db` | Drizzle 스키마·마이그레이션·`appendEvent` |
| `server/packages/protocol` | 서버 주도 UI 식 해석기·번들 검증기·이벤트 타입 |
| `android/` | Kotlin·Compose 앱: `app`·`protocol`·`interpreter`(번들 해석·렌더)·`storage` |
| `schema/` | UI 번들·이벤트 JSON Schema와 공용 fixtures |
| `deploy/`, `docker-compose.prod.yml`, `Jenkinsfile` | 운영 배포 |
