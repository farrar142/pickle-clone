# 내 서버로 운영하기

[설치](self-server.md)한 서버가 곧 운영 구성이다. `compose.self.yaml` 은 운영 파일(`docker-compose.prod.yml`)의 서비스를 그대로 쓰고, 이미지는 받지 않고 이 폴더의 코드로 빌드한다.

```mermaid
flowchart LR
  app["앱"] --> proxy["HTTPS 프록시"] --> api
  api --- db[("PostgreSQL")] & redis[("Redis")] & minio[("MinIO")]
  worker --- db & redis & minio
  worker --> launcher --> computer["작업 컴퓨터"]
  worker --> bridge["claude-bridge<br>claude -p"]
  api & worker --> gate["vault-gate"] --> node["vault-node<br>비밀번호 보관소"]
```

## 코드를 고친 뒤

처음 띄울 때와 같은 명령이다. 바뀐 이미지만 다시 빌드하고 그 컨테이너를 바꾼다.

```sh
docker compose -f compose.self.yaml up -d --build
```

amd64 와 arm64 에서 된다(CI 가 둘 다 빌드한다).

비밀값(세션 서명 키, 저장소 암호 열쇠, 내부 토큰, 접속 코드, 인증서)은 첫 실행에 만들어 Docker 볼륨에 둔다. `down -v` 는 이 볼륨과 자료를 함께 지운다.

## 내 도메인으로 열기

> **앱에 메일 가입 화면이 아직 없어, 이 구성으로 띄운 서버에는 폰으로 로그인할 수 없다.** 서버 쪽 구성만 미리 둔다. CI 는 공인 인증서 없이 띄워 열린 포트와 닫힌 길을 본다. 실제 도메인에서는 확인하지 않았다.

준비: 공인 IP 가 있는 리눅스 서버, 그 IP 를 가리키는 도메인, 메일을 보낼 SMTP 계정.

| 포트 | 무엇에 |
|---|---|
| 80 | 인증서 확인, https 로 넘기기 |
| 443 | 앱과 PC 프로그램 |

이 둘만 연다. DB·큐·저장소·문지기는 바깥에 열지 않는다.

`.env` 에 [모델](self-server.md#2-모델-고르기)과 함께 적는다.

```sh
SELF_ADDRESS=domain
SELF_DOMAIN=<도메인>
MAIL_PRESET=gmail        # gmail · naver · resend · sendgrid · ses · custom
MAIL_USER=<보내는 계정>
MAIL_PASSWORD=<앱 비밀번호나 API 키>
```

```sh
docker compose -f compose.self.yaml up -d --build
docker compose -f compose.self.yaml run --rm --no-deps api invite   # 가입에 쓸 초대 코드
```

인증서는 프록시(Caddy)가 받는다. 접속 코드 로그인은 꺼지고 초대 코드가 있는 메일 가입만 열린다.

## 자동 배포

포크의 `main` 에 합치면 GitHub Actions 가 검사한 뒤 내 서버에서 그 커밋을 받아 다시 띄운다(`.github/workflows/deploy.yml`). **실제 포크와 서버로는 확인하지 않았다.**

1. 서버에 포크를 `git clone` 하고 [한 번 띄운다](self-server.md#3-띄우기).
2. 포크의 Actions 탭에서 워크플로를 켠다.
3. 배포 전용 SSH 키를 만들어(`ssh-keygen -t ed25519 -f deploy_key -N ''`) 공개 키를 서버의 `~/.ssh/authorized_keys` 에 더한다.
4. 「Settings」→「Secrets and variables」→「Actions」에 넣는다.

| 종류 | 이름 | 값 |
|---|---|---|
| 변수 | `DEPLOY_HOST` | 서버 주소. 비어 있으면 배포를 건너뛴다 |
| 변수 | `DEPLOY_USER` | SSH 사용자(docker 를 쓸 수 있어야 한다) |
| 변수 | `DEPLOY_DIR` | 서버의 저장소 폴더. 안 적으면 `pickle-clone` |
| 비밀 | `DEPLOY_SSH_KEY` | `deploy_key` 파일의 내용 |
| 비밀 | `DEPLOY_KNOWN_HOSTS` | `ssh-keyscan <서버 주소>` 의 출력 |

이 키로는 서버에서 무엇이든 할 수 있다. 다른 곳에 쓰지 않는다.

## 아직 없는 것

| 기능 | |
|---|---|
| 화면 직접 조작 | 아직 |
| 통화·연습 전화 | 아직 |
| 푸시 알림(Firebase) | 앱을 직접 빌드해야 한다([키와 계정](keys.md#firebase푸시-알림)). 확인하지 않았다 |
| 윈도우·macOS 에서의 작업 컴퓨터 | 확인하지 않았다 |
