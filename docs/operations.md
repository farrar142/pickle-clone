# 운영

## 배포 흐름

1. PR 이 main 에 병합되면 `release.yml` 이 검사를 돌리고(PR 에서 같은 내용이 통과한 검사는 건너뛴다 — `scripts/ci/checked.sh`) amd64·arm64 이미지를 `ghcr.io/farrar142/pickle-clone` 에 올린다. 모델 다리 이미지(arm64)는 같은 패키지에 `<sha>-bridge` 태그로 나란히 올린다.
2. 검사와 이미지가 통과하면 `scripts/ci/promote.sh` 가 `production` 브랜치를 그 커밋으로 fast-forward 한다.
3. `production` push 로 Jenkins 가 `deploy/deploy.sh` 를 부른다: pull → db·redis·minio → 기록 버킷·계정 → 마이그레이션 → vault-gate·vault-node·api·worker·launcher 교체 → 헬스.

종료 코드: 1 교체 전 실패(살아 있는 서비스는 그대로), 2 교체 중·뒤 실패.

## 배포 확인

개인 저장소라 커밋 상태 `sandcorp/deploy` 는 쓸 수 없다. 대신 둘을 본다.

- `https://pickle.sandcorp.co.kr/healthz` 가 200
- `production` 브랜치 머리가 배포하려던 main 커밋과 같다: `git ls-remote origin refs/heads/production`

## 되돌리기

`production` 은 앞으로만 간다(강제 push·삭제 금지). 되돌리려면 main 에 revert PR 을 병합한다. 새 커밋이 같은 흐름으로 승격·배포된다.

## 모델 다리(임시)

정해 둔 계정의 모델 호출만 `claude -p`(구독)로 처리하는 `claude-bridge`.

| 키 | 두는 곳 | 값 |
|---|---|---|
| `COMPOSE_PROFILES` | `.env` | `claude-bridge` |
| `MODEL_BRIDGE_URL` | `.env` | `http://claude-bridge:8093` |
| `MODEL_BRIDGE_TOKEN` | `.env` | 16자 이상의 임의 값(worker·다리가 함께 쓴다) |
| `MODEL_BRIDGE_USER_IDS` | `.env` | 구독 주인의 사용자 id(쉼표) |
| `CLAUDE_CODE_OAUTH_TOKEN` | `.env.claude-bridge` | `claude setup-token` 의 값 |

- 배포는 `COMPOSE_PROFILES` 에 켠 때만 이 커밋의 `<sha>-bridge` 를 받는다. 배포 기계에서 짓지 않는다.
- Claude Code 버전은 `server/apps/claude-bridge/Dockerfile` 의 `CLAUDE_CODE_VERSION` 이다.
- 끄기: `MODEL_BRIDGE_USER_IDS` 를 비우고 다시 배포한다.
- 구독 토큰으로는 그 구독 주인의 요청만 처리할 수 있다. 다른 사람의 id 를 넣지 않는다.
- 다리가 실패하면 그 요청은 실패한다. 다른 공급자로 넘어가지 않는다.

## 컴퓨터 이미지

`COMPUTER_IMAGE`(`docker-compose.prod.yml` 기본값)는 onkernel 공식 `chromium-headless` 를 다이제스트로 고정한 값이다. 올릴 때는 새 다이제스트(arm64 포함 여부 확인)로 compose 기본값·`.env.example`·명세를 같이 바꾼다. 운영 `.env` 에 값이 있으면 그것이 우선한다.

## 비밀 보관

### env 파일

배포 폴더에 둔다. `.env` 에는 노드·KMS 비밀값을 넣지 않는다.

| 파일 | 읽는 서비스 | 이름 |
|---|---|---|
| `.env.minio` | minio | `MINIO_KMS_SECRET_KEY` |
| `.env.vault-node` | vault-node, vault-setup | `CREDENTIAL_ENCLAVE_LOG_ACCESS_KEY_ID`(영문·숫자), `CREDENTIAL_ENCLAVE_LOG_SECRET_ACCESS_KEY` |
| `.env.vault-gate` | vault-gate | `VAULT_GATE_API_TOKEN`, `VAULT_GATE_WORKER_TOKEN`(서로 달라야 한다) |
| `.env.vault-api` | api, vault-setup | `VAULT_GATE_API_TOKEN`, `VAULT_LOG_READ_ACCESS_KEY`, `VAULT_LOG_READ_SECRET_KEY` |
| `.env.vault-worker` | worker | `VAULT_GATE_WORKER_TOKEN` |

`.env` 의 `VAULT_GATE_URL`(`http://vault-gate:8090`)이 없으면 비밀 도구·화면이 꺼진 채 돈다.

### 기록 버킷·계정

`deploy.sh` 가 배포마다 돌린다. 여러 번 돌려도 결과가 같다. 손으로 돌릴 때는 `deploy.sh` 와 같은 compose 인자에:

```sh
docker compose … run --rm -T vault-setup < deploy/vault-node/setup.sh
```

### 주의

- `.env.minio` 의 KMS 키는 한 번 켠 뒤 빼거나 바꾸지 않는다. MinIO 가 계정 목록과 기록을 읽지 못한다. 이 키를 쓰기 전의 compose 로 되돌리지 않는다.
- vault-node 는 접근을 메모리에만 둔다. 다시 만들거나 다시 시작하면 앱이 다시 열릴 때까지 접근이 없다. 이미지·설정·env 가 같으면 배포해도 그대로다.
- vault-node 에는 vault-gate 를 거쳐서만 닿는다. 노드 포트를 열거나 `vault-node` 네트워크에 다른 서비스를 붙이지 않는다.

### 백업

DB, 기록 버킷(`pickle-log-0000`, `<8자리>-pickle-log-0000`), KMS 키를 함께 백업해야 의미가 있다.
