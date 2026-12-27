# 아홉째 조각: 로그인 방식 고르기

> 셀프 서버용 따로 둔 구성(`compose.self.yaml`, 접속 코드·지문 고정)은 없앴다. 지금은 운영과 같은 compose 파일을 도메인과 함께 띄운다([README](../../README.md#셀프호스팅)). 아래의 그 부분은 만들 때의 기록이다.

## 1. 바탕

| 항목 | 내용 |
|---|---|
| 문제 | 로그인이 배포마다 하나로 굳어 있다. 외부 OIDC 는 발급자 하나의 주소 꼴과 버튼 두 개가 코드에 박혀 있고, 셀프 서버는 접속 코드뿐이다 |
| 풀이 | 로그인 방식을 어댑터로 나누고, 서버를 띄우는 사람이 설정으로 고른다. 앱은 서버가 알려 준 방식만 보인다 |
| 쓰임 | 교보재. 학생이 자기 서버에서 고르고 바꿔 본다. 운영은 외부 OIDC 그대로다 |

### 대표의 말

「로그인은 자체 로그인/ 외부 oidc 등을 선택 할 수있게 해줘, 자체 로그인은 smtp로 필요한 이메일 서비스를 선택해서 복구코드, 인증 코드등을 발송 할 수 있게」

### 낱말

| 낱말 | 뜻 |
|---|---|
| 방식 | `oidc`(외부 OIDC)·`password`(자체 로그인: 이메일+비밀번호) |
| 발급자 | 외부 OIDC 의 issuer 하나와 그 client 설정. 여러 개를 둘 수 있다 |
| 버튼 | 앱에 보이는 외부 로그인 단추. 발급자 하나에 여러 개가 붙을 수 있다 |
| 확인 코드 | 메일로 보내는 짧게 사는 숫자. 가입·재설정·새 기기에 쓴다 |
| 복구 코드 | 가입 때 한 번 보여 주는 일회용 코드 묶음. 메일을 못 볼 때 쓴다 |
| 믿는 기기 | 로그인을 끝낸 적이 있어 확인 코드를 다시 묻지 않는 기기 |

## 2. 사용자 이야기

1. 서버를 띄우는 사람은 설정 몇 줄로 로그인 방식을 하나 이상 켠다.
2. 서버를 띄우는 사람은 메일 서비스 이름을 고르고 계정·비밀번호(서비스에 따라 보내는 주소)를 넣는다.
3. 서버를 띄우는 사람은 명령 하나로 검사 메일을 보내 설정이 맞는지 본다.
4. 학생은 가입 없이 자기 컴퓨터의 메일함에서 확인 코드를 읽어 자체 로그인을 해 본다.
5. 사용자는 초대 코드, 이메일 확인 코드, 비밀번호 순으로 가입하고 복구 코드를 받는다.
6. 사용자는 새 기기에서 비밀번호 뒤에 메일 코드를 넣는다.
7. 사용자는 비밀번호를 잊으면 메일 코드나 복구 코드로 새로 정하고, 다른 기기는 로그아웃된다.
8. 서버 주인은 메일이 고장 나도 명령으로 계정을 살린다.
9. 운영의 외부 OIDC 사용자는 바뀐 것을 느끼지 않는다.

## 3. 구성

```mermaid
flowchart LR
  app[앱] -- "GET /v1/auth/methods" --> api
  subgraph server[api]
    api[로그인 입구] --> oidc[oidc 어댑터]
    api --> password[password 어댑터]
    oidc --> session[세션 발급<br>issueSession]
    password --> session
    password --> mail[메일 보내기 어댑터]
  end
  oidc -- discovery·code 교환 --> idp[외부 발급자]
  mail --> smtp[SMTP 서비스 · Mailpit]
```

- 어느 방식이든 끝은 지금의 `issueSession`(`routes/session.ts`) 하나다. 토큰·갱신·로그아웃·WebSocket·금고의 다시 로그인 확인은 방식을 모른다.
- 방식 어댑터는 자기 라우트를 등록하고 `/v1/auth/methods` 에 낼 설명을 돌려준다. 꺼진 방식의 라우트는 없다(404).

### 설정

| 키 | 값 | 비었을 때 |
|---|---|---|
| `LOGIN_METHODS` | `oidc`,`password` 를 쉼표로 | `oidc` |

- 필수 값 검사는 켠 방식에만 한다. 빠지면 api 는 키 이름을 말하고 시작하지 않는다.
- `PUBLIC_BASE_URL` 은 `oidc` 를 켰을 때만 필수다. 비면 자리값을 쓰고 초대 링크는 만들지 않는다.
- 운영·스테이징 compose 검사(`compose_check.sh`)는 `LOGIN_METHODS` 의 `code` 도 막는다.

`GET /v1/auth/methods`(로그인 없음):

```json
{
  "methods": [
    { "type": "oidc", "buttons": [{ "id": "google", "label": "Google 로 계속" }] },
    { "type": "password", "signup": true, "inviteRequired": true },
    { "type": "code" }
  ]
}
```

## 4. 외부 OIDC

### 발급자 설정

`OIDC_PROVIDERS` 에 이름을 쉼표로 적고, 이름마다 아래를 둔다. `<N>` 은 이름의 대문자다.

| 키 | 뜻 |
|---|---|
| `OIDC_<N>_ISSUER` | 발급자 주소. `<주소>/.well-known/openid-configuration` 에서 나머지를 읽는다 |
| `OIDC_<N>_CLIENT_ID`·`_CLIENT_SECRET` | 발급자 콘솔에서 받은 값 |
| `OIDC_<N>_REDIRECT_URI` | 비면 `PUBLIC_BASE_URL/auth/callback/<이름>` |
| `OIDC_<N>_SUBJECT_KEY` | `auth_identities.provider` 에 적는 값. 비면 이름. 발급자끼리 겹치거나 `self`·`password` 면 시작하지 않는다 |
| `OIDC_<N>_SCOPE` | 비면 `openid profile email` |
| `OIDC_<N>_BUTTONS` | `id:라벨` 쉼표 목록. `id` 는 모든 발급자를 통틀어 하나뿐이다. 비면 `<이름>:<이름> 로 계속` |
| `OIDC_<N>_BUTTON_<ID>_PARAMS` | 인가 요청에 더할 인자(`key=value&…`). 발급자가 뒷단 공급자를 인자로 고를 때. `client_id`·`redirect_uri`·`response_type`·`scope`·`state`·`nonce`·`code_challenge*` 는 못 덮는다 |
| `OIDC_<N>_BUTTON_<ID>_ENTRY` | 인가 주소 앞에 다른 화면을 거쳐야 하는 발급자의 주소 틀. `{authorize_path}` 자리에 인가 주소의 경로+쿼리를 인코딩해 넣는다 |

- `PICKLE_AUTH_*` 에서 로그인 설정을 만들어 내는 대체 경로는 없다. `oidc` 가 켜졌는데 `OIDC_PROVIDERS` 가 비면 시작하지 않는다.
- 지금 운영의 발급자는 표준 discovery 를 낸다(2026-12-24 확인). 공급자 고르기는 `_BUTTON_<ID>_ENTRY` 로, 버튼 `id` 는 `google`·`kakao`, `SUBJECT_KEY` 는 지금 코드의 상수 값, `REDIRECT_URI` 는 지금의 `/auth/callback` 주소로 적는다. 발급자 전용 코드는 남기지 않는다.
- `PICKLE_AUTH_*` 는 지우지 않는다. 모델 인증(`AI_IDENTITY_TOKEN_URL` 이 빈 배포)과 되돌린 옛 서버가 읽는다.

### 흐름과 검증

- `GET /auth/start?provider=<버튼 id>` 는 지금과 같은 꼴이다. 옛 앱이 그대로 붙는다.
- 아이폰 앱은 `platform=ios` 를 더한다. 개발용 앱 스킴(`IOS_DEV_APP_SCHEME`)을 켠 서버는 콜백을 `<스킴>://<서버 호스트>/app/ticket` 으로, 그 밖에는 `https` 주소로 보낸다([13](13-multiplatform.md#서버에-더할-것)).
- PKCE(S256)·`state`·`nonce` 는 지금처럼 쓴다. 진행 값(`auth_flows`)에 발급자 이름을 더한다. 콜백은 그 발급자의 token 주소로만 코드를 바꾸고, 콜백 경로의 이름이 진행 값과 다르면 거절한다.
- discovery 문서의 `issuer` 가 설정값과 같아야 한다. 주소는 모두 HTTPS(개발용 가짜 발급자만 `OIDC_<N>_ALLOW_HTTP=1`).
- `id_token` 은 서명(RS256·PS256·ES256·EdDSA)·`iss`·`aud`(여러 개면 `azp`)·만료·`nonce` 를 확인한다. client 인증 방식은 discovery 를 따른다.
- discovery 를 못 읽으면 서버는 뜨고 그 버튼만 「로그인 중 문제가 생겼어요」가 된다. 다음 시도에서 다시 읽는다.

### 신원

- 신원은 (`SUBJECT_KEY`, `sub`) 다. 이메일로 찾지 않는다.
- `auth_identities.issuer` 열을 더한다. 빈 옛 행은 다음 로그인 때 채운다. 채운 값과 지금 발급자가 다르면 로그인을 거절하고 로그에 남긴다.
- 시작할 때 `auth_identities` 에 외부 신원이 있는데 설정의 `SUBJECT_KEY` 와 하나도 맞지 않으면 api 는 시작하지 않는다(설정 실수로 모두가 「초대 코드가 필요해요」를 보는 것을 막는다).

### 셀프 서버에서

공인 인증서가 있는 도메인이 있어야 한다. 외부 발급자는 보통 집 안 IP 를 돌아올 주소로 받지 않는다([Google 규칙](https://support.google.com/cloud/answer/15549257)). 도메인이 없는 학생은 `password` 를 쓴다.

| 바꿀 것 | 내용 |
|---|---|
| 프록시 | 지금 Caddyfile 은 자체 서명 파일만 쓴다. `.env` 의 `SELF_DOMAIN` 이 있으면 그 이름으로 공인 인증서를 받는 설정을 쓴다(80·443 열기 필요) |
| 인증서 검사 | 앱과 PC 프로그램은 지문 고정 대신 평소 검사를 쓴다. 첫 화면에서 넣은 주소의 인증서가 공인된 것이면 지문 확인을 건너뛰고 「고정 없음」으로 저장한다(공인 인증서는 갱신 때 지문이 바뀐다) |
| 앱으로 돌아오기 | App Link 는 빌드 때 도메인이 정해진다. 셀프 앱은 전용 scheme 을 쓰고, 복귀 주소 판정(`AuthLink.parse`)이 저장한 서버의 이 scheme 을 받는다. 서버는 `APP_RETURN=scheme`(compose.self.yaml 만)일 때만 그 주소를 만든다 |

- 전용 scheme 은 다른 앱도 가로챌 수 있다. 티켓은 지금처럼 `appVerifier` 를 가진 앱만 바꿀 수 있다.
- 이 셋이 들어가기 전의 셀프 서버는 `oidc` 를 켜면 시작하지 않는다.

## 5. 자체 로그인

### 가입

```mermaid
sequenceDiagram
  participant A as 앱
  participant S as api
  participant M as 메일
  A->>S: 초대 코드 확인
  S-->>A: inviteToken
  A->>S: signup/start(email, inviteToken)
  S-->>A: flowId (늘 같은 답)
  S->>M: 확인 코드
  A->>S: signup/verify(flowId, code)
  S-->>A: signupToken
  A->>S: signup/complete(signupToken, password, device)
  S-->>A: 세션 · 믿는 기기 토큰 · 복구 코드 10개
```

- 초대는 `signup/complete` 에서 계정·세션과 한 트랜잭션으로 쓴다. 초대 하나로는 주소 3개, 메일 5통까지 시작한다.
- 같은 주소의 계정이 이미 있거나 동시에 생기면 가입·추가는 실패한다. 기존 계정의 세션을 주지 않는다.
- 비밀번호는 코드 확인 뒤에 받는다. 남의 주소로 가입을 걸어 둔 사람의 비밀번호가 계정에 남지 않는다.
- 초대는 기본으로 필요하다. `PASSWORD_SIGNUP_INVITE=off` 면 초대 없이 가입한다. 누구나 가입하면 모델 요금이 서버 주인에게 나온다는 것을 안내에 적는다.
- 셀프 서버의 초대 코드는 `docker compose -f compose.self.yaml run --rm api invite` 로 받는다.

### 로그인

```mermaid
flowchart TD
  L[이메일 · 비밀번호] --> P{맞나}
  P -- 아니오 --> E[「이메일이나 비밀번호를 확인해 주세요」]
  P -- 예 --> T{믿는 기기}
  T -- 예 --> S[세션]
  T -- 아니오 --> C[메일 확인 코드 또는 복구 코드]
  C --> S2[세션 · 믿는 기기 토큰 · 알림 메일]
```

- 믿는 기기는 서버가 로그인 때 준 무작위 토큰으로 가린다(서버에는 해시). 앱이 보내는 기기 id 만으로는 믿지 않는다.
- 앱은 이 토큰을 서버 주소별로 암호화해 두고, 로그아웃해도 지우지 않으며, 다른 서버에는 보내지 않는다. 앱을 지우고 다시 깔면 새 기기다.

### 비밀번호

| 항목 | 값 |
|---|---|
| 저장 | argon2id, `m=19456 KiB, t=2, p=1`([OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)). 값은 해시 문자열에 남아 나중에 올릴 수 있다 |
| 길이 | 10~128자. 조합 규칙은 없다 |
| 막는 것 | 흔한 비밀번호 목록, 이메일과 같은 값 |
| 동시 해시 | 프로세스당 몇 개로 제한하고 넘으면 429 |

### 확인 코드

| 항목 | 값 |
|---|---|
| 꼴 | 숫자 8자리, 화면에는 4자리씩 |
| 유효 시간 | 10분. 새 코드를 보내면 앞의 것은 죽는다 |
| 시도 | 코드 하나에 5번, (주소, IP) 마다 하루 50번, 주소 전체는 그 10배 |
| 다시 보내기 | 60초 뒤. 주소 하나에 1시간 5통·하루 10통, (주소, IP) 마다 하루 6통, IP 하나에 1시간 30통. 재설정 시작은 IP 하나에 하루 15번 |
| 서버 전체 | `MAIL_DAILY_CAP`(기본 90통). 가입 메일은 그 절반까지만 써서 재설정 몫이 남는다 |
| 저장 | 서버 비밀값으로 만든 HMAC. 용도·`flowId`·주소·기기에 묶는다 |

- 메일에는 코드만 넣고 누르는 링크는 넣지 않는다. 앱이 있는 기기에서만 넣을 수 있고 집 안 서버에서도 된다.
- 횟수는 Redis 에 센다. api 를 다시 띄워도 남는다.

### 있는 주소인지 새지 않기

| 요청 | 없는 주소 | 있는 주소 |
|---|---|---|
| 가입 시작 | 확인 코드 메일 | 「이미 계정이 있어요」 메일. 초대는 쓰지 않는다 |
| 재설정 시작 | 메일 없음 | 코드 메일 |
| 로그인 | 가짜 해시를 한 번 계산하고 같은 오류 | 같은 오류 |

- 세 요청의 답(본문·상태·429)은 주소에 상관없이 같다. 메일은 답을 보낸 뒤에 보내 걸리는 시간이 같다.
- 메일 고장은 서버 전체 상태로만 알린다(§7). 보내기 실패는 화면에 내지 않고 전체 상태도 바꾸지 않는다. 하루 상한은 없는 주소의 요청도 같게 센다.

### 비밀번호 시도 제한

- (주소, IP) 마다 15분에 10번, 주소마다 하루 100번. 넘으면 429 와 기다릴 시간.
- 그 계정의 믿는 기기 토큰이 맞는 요청은 주소 한도 대신 토큰의 한도(15분에 10번)를 쓴다. 남이 틀린 비밀번호를 넣어 주인을 잠그지 못한다.
- `account recover` 로 낸 코드는 모든 주소·IP 한도를 건너뛴다(새 기기의 주인이 남의 시도에 막혀도 들어오는 길).
- 집 안 서버(Docker Desktop)에서는 폰들이 같은 IP 로 보일 수 있다. 구현 때 확인하고, 그렇다면 IP 한도를 넉넉히 둔다.
- 계정을 영영 잠그지 않는다.

### 재설정

- 주소를 넣고, 메일 코드 **또는** 복구 코드를 넣고, 새 비밀번호를 정한다.
- 성공하면 한꺼번에 끊고, 이 기기는 새 세션과 믿는 기기 토큰을 받는다.

| 끊는 것 | 서버가 하는 일 |
|---|---|
| 세션 | 폐기하고 푸시 토큰을 지운다. 열린 WebSocket 은 지금 토큰 만료까지 남으므로, 세션 폐기를 Redis 로 알려 바로 닫는 길을 새로 둔다(로그아웃·`account logout` 도 같이) |
| 믿는 기기·진행 중 로그인 | `trusted_devices`, 그 계정의 `auth_codes`·`auth_tickets` |
| 복구 코드 | 모두 버리고 새 10개를 답에 실어 준다 |
| 통화 | 열린 통화를 모두 닫는다(아래 「통화」). 아직 울리지 않은 대행 전화(대기·허락 기다림)는 취소한다 |
| PC | 모두 해제, 연결 끊기, 대기 중 등록 삭제(명세 08 §5) |
| 금고 | `accessUntil` 을 지금으로, 로그인 상태 삭제. 노드의 위임은 폰의 서명 없이는 끌 수 없어 만료까지 남는다. worker 가 `accessUntil` 이 지난 계정의 `release` 를 부르지 않게 한다 |
| 도는 작업 | 멈춘다 |
| 예약·자동화·「항상 허락」 | 지우지 않고 멈춘다(아래 「멈춤」) |

- 권한을 끊는 일과 주는 일(로그인·확인 코드·티켓 교환·복구 코드 만들기·PC 등록)은 사용자 행을 잠가 한 줄로 세운다. 겹쳐 온 요청은 잠근 뒤에 근거를 다시 본다.
- 알림 메일을 보낸다.
- 금고의 항목은 남는다. 기기 키가 없는 새 폰은 지금 규칙대로 「이 휴대폰의 암호화 키가 달라요」를 본다.
- [보관함 키를 옮긴](13-multiplatform.md#보관함-키-옮기기) 적이 있으면 재설정 뒤 화면에 「다른 기기에 보낸 보관함 키는 거둘 수 없어요. 잘못 보냈으면 새 키를 만들고, 저장했던 비밀번호를 사이트에서 바꿔 주세요.」를 보인다. 진행 중인 옮기기 요청과 봉인한 값은 재설정·세션 끊기와 함께 지운다.
- 로그인한 채 비밀번호를 바꿀 때는 지금 비밀번호를 받고, 다른 세션·믿는 기기·진행 중 로그인만 끊고 복구 코드를 새로 준다. 예약·자동화·「항상 허락」은 그대로 둔다.

#### 멈춤

재설정(계정 복구 포함)은 사용자 없이 도는 것을 멈춰 둔다. 재설정과 같은 트랜잭션에서 하고, 예약을 잡는 일·신호를 작업으로 잇는 일과 같은 사용자 잠금이라 겹쳐도 새 실행이 생기지 않는다.

| 대상 | 멈춘 모습 | 다시 켜기 |
|---|---|---|
| 켜진 예약 | `state='paused'`, `paused_reason='reset'` | 예약 화면의 「다시 시작」 |
| 켜진 자동화, 로그인을 마치면 스스로 켜지는 자동화(`login`·`code`) | `state='paused'`, `paused_reason='reset'`. 아직 잇지 않은 신호는 버린다 | 자동화 화면 |
| 「항상 허락」 | `permission_rules.paused_at`. 모델에 싣지 않는다. 번호와 한도에는 센다 | 「피클이 아는 것」. 사용자가 같은 말을 다시 해도 켠다 |

- 그 계정의 끝나지 않은 실행(줄 선 것·도는 것)은 `cancelled`.
- 사용자가 스스로 멈춘 것은 건드리지 않는다. 화면은 재설정 때문에 멈춘 것에 「비밀번호를 다시 정해서 멈췄어요」를 붙인다.
- 멈춘 것이 있으면 채팅에 몇 개를 멈췄는지 한 줄을 남긴다.

#### 통화

통화에는 걸거나 받은 로그인 세션을 적는다(`calls.session_id`). 세션이 끊기면 그 통화를 닫는다.

| 일 | 닫는 통화 |
|---|---|
| 재설정·`account logout` | 모두 |
| 비밀번호 바꾸기 | 남는 세션의 것만 빼고 |
| 로그아웃, `account remove-email` | 끊기는 세션의 것 |

LiveKit 이 꺼져 있거나 답이 없어도 위의 일은 성공한다. 방 지우기는 기다리지 않는다(`account` 명령은 시한까지 기다린다).

### 복구 코드

| 항목 | 값 |
|---|---|
| 꼴 | 10개, 각 12자(초대 코드와 같은 32글자, 60비트). 서버에는 해시 |
| 쓰임 | 새 기기의 메일 코드 대신, 재설정의 메일 코드 대신. 하나에 한 번 |
| 보기 | 만들 때 한 번. 화면은 「저장했어요」를 눌러야 넘어간다 |
| 다시 만들기 | 「나의 피클」에서 지금 비밀번호를 넣고. 앞의 것은 모두 죽는다 |
| 시도 | (주소, IP) 마다 하루 10번, 주소 전체는 그 10배 |

2개 이하로 남으면 「나의 피클」의 로그인 줄에 남은 수를 겨자색 배지로 보인다.

### 금고의 다시 로그인 확인

금고 키를 바꾸기 전의 확인(`reauth.ts`)은 「이 세션이 5분 안의 로그인으로 만들어졌는가」다. 자체 로그인도 이메일·비밀번호를 다시 넣어 새 세션을 만들면 된다. 믿는 기기라 메일 코드는 묻지 않는다. 앱은 다시 로그인한 계정이 앞의 계정과 다르면 금고 작업을 잇지 않는다.

[보관함 키 옮기기](13-multiplatform.md#보관함-키-옮기기) 요청을 만들 때도 같은 확인을 쓴다. 옮기기가 끝나면 이메일 로그인이 있는 계정에 알림 메일을 보낸다.

## 6. 접속 코드

없앴다. 이메일 로그인(`password`)으로 가입한다. 접속 코드로 만든 계정(`self` 신원)의 자료는 남지만 들어올 길이 없고, api 시작 로그의 「들어올 수 없는 계정」 수에 든다.

## 7. 메일

### 어댑터

`MailSender.send({ to, subject, text })` 하나다. 구현은 SMTP 와 시험용 메모리 둘이다. 본문은 글만 쓴다.

| 키 | 뜻 |
|---|---|
| `MAIL_PRESET` | `mailpit`·`gmail`·`naver`·`resend`·`sendgrid`·`ses`·`custom` |
| `MAIL_USER`·`MAIL_PASSWORD` | SMTP 인증. `resend`·`sendgrid` 는 `MAIL_USER` 가 정해져 있다 |
| `MAIL_FROM` | 보내는 주소. `gmail`·`naver` 는 비면 `MAIL_USER`, `mailpit` 은 비면 `pickle@localhost`, 나머지는 필수(네이버는 아이디만 넣으면 `@naver.com` 을 붙인다) |
| `MAIL_HOST`·`MAIL_PORT`·`MAIL_TLS` | `custom` 필수, 다른 것은 덮어쓸 때만. `MAIL_TLS` = `tls`·`starttls`·`none` |
| `MAIL_REGION` | `ses` 의 지역 |

- `starttls` 는 암호화가 안 되면 끊는다. `none` 은 `mailpit` 과, 직접 적은 `custom` 에서만 쓰고 시작 로그에 경고를 남긴다.
- `.env` 의 비밀번호에 `$` 가 있으면 작은따옴표로 감싼다(compose 가 바꿔 읽는다).

### 미리 정한 값

| 이름 | 호스트 | 포트·TLS | 아이디 / 비밀번호 | 도메인 인증 | 무료 한도 |
|---|---|---|---|---|---|
| `mailpit` | `mailpit` | 1025, 없음 | 없음 | 필요 없음. 밖으로 나가지 않는다 | 없음 |
| `gmail` | `smtp.gmail.com` | 465 tls | Gmail 주소 / [앱 비밀번호](https://support.google.com/accounts/answer/185833)(2단계 인증 필요) | 필요 없음 | [하루 500통](https://support.google.com/mail/answer/22839) |
| `naver` | `smtp.naver.com` | 465 tls | 네이버 아이디 / [애플리케이션 비밀번호](https://help.naver.com/service/30029/contents/21342), 환경설정에서 SMTP 사용 켜기 | 필요 없음 | 공식 문서에서 수치를 찾지 못했다 |
| `resend` | `smtp.resend.com` | 465 tls | `resend` / API 키([SMTP](https://resend.com/docs/send-with-smtp)) | 남에게 보내려면 [필요](https://resend.com/docs/knowledge-base/403-error-resend-dev-domain). 없으면 자기 주소로만 | [하루 100통·월 3,000통](https://resend.com/pricing) |
| `sendgrid` | `smtp.sendgrid.net` | 587 starttls | `apikey` / API 키([SMTP](https://www.twilio.com/docs/sendgrid/for-developers/sending-email/integrating-with-the-smtp-api)) | [보내는 주소 하나 또는 도메인 인증](https://www.twilio.com/docs/sendgrid/ui/sending-email/sender-verification) | 무료 요금제는 [2025-05-27 부터 종료](https://www.twilio.com/en-us/changelog/sendgrid-free-plan) |
| `ses` | `email-smtp.<지역>.amazonaws.com` | 587 starttls | SES 의 SMTP 자격 증명 | 필요. 처음(sandbox)에는 [확인한 주소로만 24시간 200통](https://docs.aws.amazon.com/ses/latest/dg/request-production-access.html) | 요금제를 따른다 |

한도는 2026-12-24 에 확인했고 바뀔 수 있다. `naver` 의 호스트·포트는 구현 때 검사 메일로 확인한다.

### 학생의 기본 메일함

| 안 | 좋은 점 | 나쁜 점 |
|---|---|---|
| Mailpit 을 기본으로 | 가입·키 없이 5분 안에 흐름 전체를 본다. 진짜 주소로 새지 않는다 | 코드를 폰이 아니라 컴퓨터 화면에서 읽는다. 진짜 설정은 따로 배운다 |
| 진짜 서비스를 처음부터 | 실제 그대로다 | 2단계 인증·앱 비밀번호·도메인에서 막힌다 |

Mailpit 을 쓴다. compose.self.yaml 의 `mail` 프로필이고 `.env` 에 아래를 더한다.

```
LOGIN_METHODS=password,code
COMPOSE_PROFILES=mail
MAIL_PRESET=mailpit
```

`COMPOSE_PROFILES` 는 한 줄만 읽힌다. 연습용 모델을 함께 쓰면 `COMPOSE_PROFILES=stub,mail`. 가입하려면 초대 코드를 먼저 받는다(§5).

- `mailpit` 서비스는 `default` 망에 두고 1025 는 게시하지 않는다.
- 메일함 화면은 `127.0.0.1:8025` 에만 연다. 같은 Wi-Fi 의 다른 사람은 코드를 볼 수 없다.
- `PUBLIC_BASE_URL` 을 둔 서버에서는 `mailpit` 으로 시작하지 않는다.

### 검사 메일

```sh
docker compose -f compose.self.yaml run --rm api mail-test me@example.com
```

연결 → TLS → 인증 → 보내는 주소 → 접수 중 어디서 멈췄는지와 고칠 키를 말한다. 「접수」까지 됐는데 안 오면 스팸함을 보라고 말한다.

### 실패와 지연

| 상황 | 동작 |
|---|---|
| 시작할 때 SMTP 연결·인증 실패 | api 는 뜬다(다른 방식은 된다). 로그에 단계와 고칠 키, 메일 상태 = 고장 |
| 보내기 실패 | 서버 로그에 단계와 고칠 키만 남긴다(주소 없이). 상태는 그대로 |
| 고장 상태 | 1분마다 연결 검사, 되면 정상 |
| 응답이 느림 | 연결 10초·보내기 20초에서 끊는다. 화면은 「다시 보내기」가 60초 뒤 켜진다. 자동 재시도는 없다(코드를 대기열에 남기지 않는다) |
| 하루 상한 | 고장과 같이 다루고 로그에 상한 |
| 고장 때의 답 | 가입·추가의 시작은 503 `mail_unavailable`. `login`·`reset/start` 는 주소에 상관없이 같은 꼴로 `flowId` 와 `mail: false` 를 준다. 복구 코드와 `account recover` 코드는 메일과 상관없이 쓸 수 있다 |

| 화면 | 글 |
|---|---|
| 코드 입력 | 「{주소}로 코드를 보냈어요」, 「메일이 안 오면 스팸함을 확인해 주세요」, 「다시 보내기」, 「복구 코드 쓰기」(새 기기·재설정) |
| `mail_unavailable`·`mail: false` | 「지금은 메일을 보낼 수 없어요. 잠시 뒤에 다시 하거나 서버 관리자에게 알려 주세요」, 새 기기·재설정에는 「복구 코드 쓰기」 |

### 로그

- 남기는 것: 용도, 단계, SMTP 응답 코드 숫자, 사용자 id, `flowId`.
- 남기지 않는 것: 주소, 확인·복구·초대 코드, 비밀번호, 메일 본문, SMTP 비밀번호, 서버 응답 글(주소가 섞여 온다), 요청 본문.
- api 는 `logger: false` 라 `req.log` 가 아무것도 남기지 않는다. 로그인·메일 로그는 `console` 로 남긴다.
- 로그인 라우트의 DB 오류는 오류 코드만 남기고(오류 객체에 값이 실린다), 500 응답은 정해 둔 글이다.

## 8. 계정 잇기

- 이메일이 같아도 계정을 합치지 않는다. 외부 OIDC 계정과 같은 주소로 자체 가입하면 다른 계정이 된다.
- 로그인한 계정에 **이메일 로그인 추가**: 「나의 피클」 → 「로그인」 → 「이메일 로그인 추가」. 5분 안의 로그인을 요구하고(아니면 다시 로그인), 주소를 확인 코드로 확인한 뒤 비밀번호를 정한다. 복구 코드를 받고 알림 메일이 간다. 이미 다른 계정이 쓰는 주소는 「이미 계정이 있어요」 메일만 간다.
- 로그인한 계정에 외부 OIDC 를 잇는 것, 두 계정의 자료를 합치는 것, 이은 방식을 떼는 것, 이메일 바꾸기는 하지 않는다.
- 방식을 끄면 그 방식만 쓰던 계정은 못 들어온다. 시작 로그에 그런 계정 수를 남긴다.
- `sessions` 에 방식을 적고, 끈 방식의 세션은 갱신을 거절한다(갱신할 때마다 만료가 늘어나므로). 방식이 빈 옛 세션은 `account logout` 으로 끊는다.

## 9. 관리 명령

서버 컴퓨터에서 `docker compose … run --rm api <명령>` 으로 돌린다. 네트워크 API 는 만들지 않는다.

| 명령 | 하는 일 |
|---|---|
| `invite [--count N]` | 초대 코드 발급(지금의 `pnpm invite`) |
| `mail-test <주소>` | §7 |
| `account list` | id, 이메일, 방식, 마지막 로그인 |
| `account recover <이메일>` | 15분짜리 일회용 복구 코드 하나를 화면에 낸다. 앱의 「비밀번호를 잊었어요」에 넣는다. 메일이 없어도 된다 |
| `account logout <id>` | 세션·믿는 기기·진행 중 로그인을 모두 끊고 저장해 둔 복구 코드를 버린다(`recover` 가 낸 것은 남는다). 통화도 닫는다 |
| `account remove-email <이메일>` | 더한 이메일 로그인을 지운다. 비밀번호·복구 코드·믿는 기기·진행 중 코드를 지우고 비밀번호로 연 세션(방식을 적기 전의 세션 포함)을 끊는다. 계정에 남은 주소로 알린다. 다른 로그인 방법이 없는 계정이면 거절한다 |

`server/entrypoint.sh` 에 `invite`·`mail-test`·`account` 역할을 더한다. 지금은 모르는 역할을 그대로 실행한다.

## 10. 저장·API

| 테이블 | 열 |
|---|---|
| `auth_identities` | `issuer` 를 더한다. 자체 로그인은 `provider='password'`, `subject`=정리한 주소(앞뒤 빈칸 빼고 소문자) |
| `password_credentials` | `user_id`(기본 키), `password_hash`, 시각들 |
| `auth_codes` | `flow_id`, `purpose`, 주소, `device_id`, `code_hmac`, `invite_id`, `user_id`, `attempts`, `expires_at`, `used_at`. 만료분은 새로 만들 때 지운다 |
| `recovery_codes` | `user_id`, `code_hash`, `expires_at`, `used_at` |
| `trusted_devices` | `user_id`, `device_id`, `token_hash`, `last_used_at` |
| `auth_flows` | 발급자 이름을 더한다 |
| `sessions` | `method` 를 더한다 |
| `calls` | `session_id` 를 더한다 |
| `schedules` | `paused_reason` 을 더한다(`reset`) |
| `permission_rules` | `paused_at` 을 더한다 |

| 경로(`/v1/auth/password/…`) | 하는 일 |
|---|---|
| `signup/start`·`signup/verify`·`signup/complete` | §5 가입 |
| `login` | 세션, 아니면 `device_code_required` 와 `flowId`(코드 메일을 보낸다) |
| `login/verify` | 메일 코드 또는 복구 코드 |
| `reset/start`·`reset/complete` | §5 재설정 |
| `add`·`add/verify`·`change`·`recovery-codes` | 로그인 필요 |

코드를 넣는 입구는 모두 IP 횟수 제한을 건다. 주소는 ASCII 만 받고 줄바꿈이 있으면 거절한다.

## 11. 앱

`docs/design/system.md` 의 부품과 토큰만 쓴다.

```mermaid
flowchart TD
  I[초대 코드<br>「이미 가입했어요」] --> M{서버의 방식}
  M --> B[외부 로그인 버튼]
  M --> F[이메일 · 비밀번호]
  F --> D[새 기기 코드]
  F --> R[재설정]
  F --> U[가입: 이메일 → 코드 → 비밀번호 → 복구 코드]
```

| 화면 | 구성 | 부품 |
|---|---|---|
| 로그인 | 이메일·비밀번호 칸, 「로그인」, 「비밀번호를 잊었어요」. 외부 버튼은 아래 | `PickleField`, `PickleButton`(`Primary`·`Outline`·`Text`), `BottomDock` |
| 코드 입력 | 숫자 칸 하나, 「다시 보내기」(남은 초), 「복구 코드 쓰기」 | `PickleField`, `ErrorBox` |
| 복구 코드 | 10개, 「저장했어요」 | `CodeBlock`, `BottomDock` |
| 「나의 피클」 → 로그인 | 방식마다 한 줄, 「비밀번호 바꾸기」, 「복구 코드 다시 만들기」, 「이메일 로그인 추가」 | `ListRow`, `AskBadge`, `ScreenHeader` |

- 방식이 하나면 그 화면만 보인다. 운영은 지금 화면 그대로고 버튼 라벨만 서버에서 온다.
- `/v1/auth/methods` 를 못 읽으면 `LoadFailed`. 404(옛 서버)면 지금의 두 버튼.
- 비밀번호·코드 칸은 비밀번호 관리자·자동 채우기 힌트를 단다. 비밀번호·복구 코드 화면은 화면 캡처를 막는다. 지금의 `SecureScreen` 은 자동 채우기까지 끄므로 캡처만 막는 것을 따로 둔다.

## 12. 옮기기

| 누가 | 할 일 |
|---|---|
| 운영 | 병합·배포 **전에** `OIDC_PROVIDERS`·`OIDC_<N>_*`(client 값·돌아올 주소·버튼·`ENTRY`·`SUBJECT_KEY`)를 운영 환경에 넣는다. 발급자에 등록한 것과 `PICKLE_AUTH_*`·`AI_IDENTITY_*` 는 그대로 둔다. 사용자는 바뀌는 것이 없다 |
| 스테이징 | 가짜 발급자에 discovery 를 더한 판과 새 키 |
| 옛 앱 | 운영은 그대로 붙는다 |

되돌리기: 새 테이블·열은 더하기만 해서 옛 서버가 그대로 돈다. 그 사이 자체 가입한 계정은 옛 서버에 못 들어온다.

`compose.self.yaml` 의 api 는 `environment` 에 적은 것만 받는다. `LOGIN_METHODS`·`MAIL_*`·`OIDC_*`·`PASSWORD_SIGNUP_INVITE`·`PUBLIC_BASE_URL` 을 넘기는 줄을 더한다.

README 와 `docs/self-server.md` 는 구현 때 고친다.

## 13. 시험

진짜 메일·계정은 쓰지 않는다.

| 층 | 내용 | 언제 |
|---|---|---|
| 단위(vitest) | 코드 만료·횟수·다시 보내기, 주소 정리, 설정 검사(빠진 키·겹치는 버튼 id·`SUBJECT_KEY`), 로그에 주소·코드·비밀번호가 없는지 | PR 검사 |
| 부정 경로 | 있는/없는 주소의 답이 같음, 죽은 코드·쓴 복구 코드, 동시 소모, 재설정 뒤 옛 토큰·WebSocket·PC 거절, 콜백 발급자 바꿔치기, `issuer` 불일치 | PR 검사 |
| 통합 | 실제 Postgres·Redis, 가짜 SMTP(프로세스 안, 인증 실패·지연·끊김), 가짜 발급자(discovery 와 진입 주소 틀 둘 다) | PR 검사 |
| 표준 발급자 | Keycloak 컨테이너(시험용 realm 파일)와 discovery → 로그인 → 세션 한 바퀴 | oidc 어댑터 파일이 바뀐 PR 의 CI |
| 앱 | 방식 조합마다 화면, 320dp·글씨 200% | PR 검사 |
| 기기 | 셀프 서버 + Mailpit 으로 가입 → 새 기기 → 재설정 | 구현 끝에 한 번 |
| 기기(운영) | 배포 뒤 기존 계정 로그인 | 배포 때 한 번 |

## 14. 만드는 순서

```mermaid
flowchart LR
  T1[T1 방식 어댑터·methods] --> T2[T2 oidc 발급자 설정]
  T1 --> T3[T3 메일 어댑터]
  T1 --> T4[T4 password 가입·로그인]
  T3 --> T4
  T4 --> T5[T5 재설정·복구·관리 명령]
  T1 --> T6[T6 앱 방식 화면]
  T4 --> T7[T7 앱 자체 로그인]
  T5 --> T7
  T6 --> T7
  T4 --> T8[T8 셀프 서버 password·메일함]
  T5 --> T8
  T7 --> T8
  T2 --> T9[T9 셀프 서버 oidc]
  T8 --> T9
```

## 15. 범위 밖

- 소셜 로그인 중 OIDC 가 아닌 것
- 인증 앱(TOTP)·passkey
- 외부 OIDC 잇기, 계정 합치기, 이메일 바꾸기, 계정 삭제
- 웹 로그인 화면, 관리 화면
- 메일 대기열·반송 처리

### 대표가 정할 것

| # | 물음 | 선택지 | 추천 |
|---|---|---|---|
| 1 | 계정 잇기 범위 | (가) 로그인한 계정에 이메일 로그인 추가 (나) 외부 OIDC 잇기까지 (다) 없음 | 가. 접속 코드 서버의 자료를 지키는 데 필요하고, 그 이상은 쓰임이 없다 |
| 2 | 학생의 기본 메일 | (가) Mailpit (나) 처음부터 진짜 서비스 | 가 |
| 3 | 셀프 서버의 외부 OIDC | (가) 공인 도메인이 있는 서버에서 지원(T9) (나) 이번에는 빼고 T9 를 만들지 않기 | 가. 「서버를 띄우는 사람이 고른다」가 학생 서버에서도 되려면 필요하다. 마지막 티켓이라 빼도 앞 것은 그대로다 |
| 4 | 재설정·관리자 복구 때 끊는 것 | (가) 세션·PC 등록·금고 접근 모두 (나) 세션만 | 가. 메일함을 빼앗긴 것만으로 PC 명령과 저장한 로그인에 닿지 않게 한다 |
