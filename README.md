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

주소·포트는 `API_HOST`·`API_PORT`.

## 시험·검사

```sh
pnpm lint
pnpm typecheck
pnpm test        # DB 통합 시험은 TEST_DATABASE_URL 필요(.env.example 에 로컬 값이 있다)
bash scripts/ci/check_public.sh      # 공개 저장소 검사
bash scripts/ci/compose_check.sh     # 운영 compose·.env.example 검사
bash deploy/deploy_test.sh           # 배포 스크립트 시험
```

## 구성

| 경로 | 내용 |
|---|---|
| `server/apps/api` | HTTP·WebSocket 서버 |
| `server/packages/db` | Drizzle 스키마·마이그레이션·`appendEvent` |
| `server/packages/protocol` | 서버 주도 UI 식 해석기·번들 검증기·이벤트 타입 |
| `schema/` | UI 번들·이벤트 JSON Schema와 공용 fixtures |
| `deploy/`, `docker-compose.prod.yml`, `Jenkinsfile` | 운영 배포 |
