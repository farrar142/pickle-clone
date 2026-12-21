# 운영

## 배포 흐름

1. PR 이 main 에 병합되면 `release.yml` 이 검사를 돌리고 amd64·arm64 이미지를 `ghcr.io/farrar142/pickle-clone` 에 올린다.
2. 검사와 이미지가 통과하면 `scripts/ci/promote.sh` 가 `production` 브랜치를 그 커밋으로 fast-forward 한다.
3. `production` push 로 Jenkins 가 `deploy/deploy.sh` 를 부른다: pull → db·redis·minio → 마이그레이션 → api·worker·launcher 교체 → 헬스.

종료 코드: 1 교체 전 실패(살아 있는 서비스는 그대로), 2 교체 중·뒤 실패.

## 배포 확인

개인 저장소라 커밋 상태 `sandcorp/deploy` 는 쓸 수 없다. 대신 둘을 본다.

- `https://pickle.sandcorp.co.kr/healthz` 가 200
- `production` 브랜치 머리가 배포하려던 main 커밋과 같다: `git ls-remote origin refs/heads/production`

## 되돌리기

`production` 은 앞으로만 간다(강제 push·삭제 금지). 되돌리려면 main 에 revert PR 을 병합한다. 새 커밋이 같은 흐름으로 승격·배포된다.

## 컴퓨터 이미지

`COMPUTER_IMAGE`(`docker-compose.prod.yml` 기본값)는 onkernel 공식 `chromium-headless` 를 다이제스트로 고정한 값이다. 올릴 때는 새 다이제스트(arm64 포함 여부 확인)로 compose 기본값·`.env.example`·명세를 같이 바꾼다. 운영 `.env` 에 값이 있으면 그것이 우선한다.
