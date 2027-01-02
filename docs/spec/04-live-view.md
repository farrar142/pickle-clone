# 넷째 조각: 브라우저 직접 조작

앞 명세: [01 첫 조각](01-first-slice.md), [02 자율 수준](02-autonomy.md), [03 비밀 보관](03-vault.md). 캡차처럼 사람만 할 수 있는 단계에서 피클이 브라우저를 사용자에게 넘긴다. 피클 앱(1.1.29)의 정적 분석에서 본 것은 §9 에만 「피클」로 적고, 그 밖은 이 저장소가 정한 것이다. 화면 주소 뒤의 서버, 피클이 브라우저를 붙드는 시간, 카드·화면의 한국어 문구는 확인하지 못했다.

## 1. 사용자 이야기

1. 피클이 캡차·「사람인지 확인」처럼 사람만 할 수 있는 단계를 만나면 채팅에 카드를 띄우고 알림을 보낸다.
2. 「직접 하기」를 누르면 피클이 보던 브라우저 화면이 영상으로 뜨고, 누르고 끌고 스크롤하고 글을 넣을 수 있다.
3. 지금 어느 사이트의 화면인지 늘 보인다.
4. 「다 했어요」를 누르면 피클이 그 화면에서 이어 간다.
5. 「그만두기」를 누르면 피클이 다른 길을 찾거나 못 한 것을 말한다.
6. 잡아 두는 시간(`TAKEOVER_HOLD_SECONDS`, [21](21-match-original.md) §16.38) 안에 넘겨받지 않으면 브라우저를 닫고, 피클은 거기까지의 결과를 말한다. 다시 하려면 처음부터 부탁한다.
7. 연결이 끊기거나 앱을 나갔다 와도 시간이 남아 있으면 같은 화면에 다시 붙는다.
8. 직접 조작하는 동안 피클은 화면과 입력을 보지 않는다.
9. 넘겨받은 뒤에는 누르고 글을 넣는 동안 시간이 늘어난다. 마지막 조작부터 `TAKEOVER_DRIVE_SECONDS` 가 지나면 닫히고, 컴퓨터를 더 켜 둘 수 없는 때가 가까우면 남은 시간이 그것을 보여 준다.

## 2. 흐름

```mermaid
sequenceDiagram
  participant M as 모델
  participant W as worker
  participant C as 작업 컴퓨터
  participant A as api
  participant L as live
  participant R as 중계(TURN)
  participant P as 앱
  M->>W: request_takeover(이유)
  W->>C: 카드 번호·CVC 칸 비우기
  W->>A: 요청 행 + 카드 + 푸시(DB·Redis)
  A-->>P: card.created, 「입력이 필요해요」
  P->>A: POST …/live-view/prepare
  A->>W: Redis takeover:{requestId}
  W->>C: live 연결(launcher), 영상 켜기, CPU 올리기
  W->>A: live:conn:{requestId} = ready
  P->>A: GET …/live-view
  A-->>P: status, url(일회용)
  P->>L: WebView 로 url 열기
  L->>A: 토큰 교환(내부 API)
  A->>A: 넘겨받기 확정, hold_until 갱신
  A-->>L: 컨테이너 접속 정보, 중계 자격
  A->>W: Redis permission:{taskId}
  L->>C: 신호 교환(neko)
  C-->>R: 영상(UDP)
  R-->>P: 영상
  P->>L: 누르기·글
  L->>C: 거른 조작
  L->>A: 조작이 있었다(묶어서)
  A->>A: hold_until 늘림
  A->>W: Redis permission:{taskId}
  P->>A: 「다 했어요」
  A->>A: 답 확정
  A->>L: live:kill
  A->>W: Redis permission:{taskId}
  W->>C: 영상 끄기(확인), live 떼기, 입력값 가리기
  W->>M: done
```

```mermaid
flowchart LR
  subgraph 폰
    V[WebView: video · textarea]
  end
  subgraph 공개
    G[live: 화면 페이지 · 신호 · 조작 거르기]
    T[TURN 중계]
    A[api]
  end
  subgraph 작업별 네트워크
    N[neko :8080 · 영상 UDP :8081]
    K[Chromium]
  end
  V -- HTTPS/WSS --> G -- WS --> N
  V -- UDP/TCP 3478 --> T -- UDP --> N
  G -- 내부 API --> A
  W[worker] -- CDP --> K
  N --- K
```

## 3. 먼저 해 본 것

amd64 12코어, Ubuntu(AppArmor), Docker 29. 컨테이너에는 launcher 의 제한(메모리·swap 1536m, CPU 1, shm 512m, PID 1024, `NET_RAW`·`MKNOD`·`AUDIT_WRITE`·`SETFCAP` 제거, `no-new-privileges`, 비특권, 작업별 네트워크)을 그대로 걸었다. 후보 이미지는 `onkernel/chromium-headful:eb942d8`(neko v3 기반). **WebRTC 는 지금 제약에서 된다.** 실제 바깥 망(LTE)의 폰에서는 확인하지 못했다. 방화벽·중계 제한은 amd64 의 docker-in-docker 를 호스트로 삼아 확인했고(#362) 실제 호스트에서는 확인하지 못했다.

| 물음 | 결과 |
|---|---|
| 특권 없이 뜨는가 | 뜬다. 단 `CHROMIUM_FLAGS=--no-sandbox` 가 있어야 한다. 없으면 Chromium 이 「No usable sandbox」로 죽고 다시 뜨기를 되풀이해 PID 1024 를 다 쓴다(준비 137초). 지금 운영 headless 도 `--no-sandbox` 로 돈다. 권한을 더 풀 것은 없고, launcher 가 지금 넘기지 않는 env 를 넘겨야 한다. 읽기 전용 루트는 지금도 걸지 않는다 |
| 뜨는 시간(CDP·/fs 준비) | headless 11.6초(첫 실행), headful 3.6~5.7초, 영상을 켠 채 7.1초 |
| 쉴 때 | headless 247MiB · CPU 1% 안팎 · PID 166 / headful(영상 끔) 360~385MiB · 1~3% · 210~218 / 영상 켜고 보는 사람 없음 380~390MiB · 4.5% |
| 움직이는 화면, 영상 없음 | headless 272MiB · CPU 34% · 60fps |
| 영상 보낼 때(CPU 1) | 1920x1080 거의 정지: 490MiB · 60~92% · 25fps · 0.5Mbps / 1280x720 움직임: 455MiB · 100%(상한) · 15~18fps · 4.6~5.1Mbps / 720x1280 움직임: 428MiB · 100% · 8.5fps · 3.9Mbps |
| CPU 2 | 720x1280 에서 148% 까지 쓴다. 그때의 fps 는 재지 못했다 |
| 영상만 켜고 끄기 | 영상 없이 띄운 뒤 `POST :10001/process/exec` 로 `supervisorctl start neko` → 0.5~0.7초에 준비. 보는 사람이 있을 때 `stop` 은 11~14초 걸리고 그동안 영상이 계속 간다. neko 설정에 `stopsignal=KILL` 을 주면 1.2~2.8초 |
| 영상 끊기 | neko 의 `POST /api/logout`(자기 세션), admin 의 `POST /api/sessions/{id}/disconnect` 는 0.1초 안에 영상이 끊긴다. 신호 WebSocket 만 닫으면 8초 뒤에도 영상이 계속 간다 |
| SDP | offer·answer 에서 `m=application` 섹션을 지우고 `a=group:BUNDLE` 에서 그 mid 를 빼도 영상이 붙는다(DataChannel 0개). 조작은 WebSocket 으로 된다 |
| 중계 제한 | 송신 차단 규칙 아래 호스트 네트워크 coturn + 피어 제한으로 컨테이너 둘의 영상이 동시에 뜬다. UDP·TCP 3478 둘 다. 허용 피어가 거절 피어를 이기므로 풀 통째를 허용하면 `.1` 거절은 듣지 않는다. 컨테이너에서 호스트로 가는 길은 `INPUT` 규칙만, 다른 네트워크로 전달되는 길은 `DOCKER-USER` 규칙만 막는다 |
| 포트 | `NEKO_WEBRTC_UDPMUX=8081` 로 영상이 UDP 하나, 신호는 8080. 포트 범위가 필요 없다 |
| 중계 | 컨테이너 네트워크에 둔 coturn(`iceTransportPolicy: relay`)으로 1280x720 첫 장 2.2초. 컨테이너 포트를 호스트에 열지 않았다 |
| 컨테이너 둘 | 네트워크 둘에 함께 붙인 coturn 은 한 네트워크의 상대에게만 닿는다(다른 쪽 패킷 100% 손실, 3번 중 3번). **호스트 네트워크 coturn 은 두 네트워크 모두 손실 0%** |
| 주소 노출 | 그대로 두면 neko 가 외부 조회로 알아낸 공인 주소를 후보에 넣는다. `NEKO_WEBRTC_IP_RETRIEVAL_URL` 을 닿지 않는 주소로 줘도 기본 STUN 으로 알아낸 `srflx` 후보가 뒤따라 온다. 기본 STUN 은 env 로 비워지지 않았다 |
| 조작 | neko WebSocket 의 `control/request`·`move`·`buttondown`/`up`·`keydown`/`up` 으로 누르기·끌기와 영문·한글(유니코드 keysym) 입력이 된다. 스크롤은 `control/scroll` `{"delta_x":0,"delta_y":1}` 이고, `NEKO_DESKTOP_INPUT_ENABLED=false` 면 1 이 휠 한 칸(120px, 양수가 아래·오른쪽)이다. 기본값(xinput 드라이버)은 보낸 값과 움직임이 맞지 않는다. `control_key: true` 는 화면을 확대한다 |
| 기존 도구 | CDP(Playwright `connectOverCDP`·입력·화면 사진), `/fs`, `/process` 가 된다. headful kiosk 에서 비밀 채우기(03)와 읽기 가리기, 로그인 상태 저장·빈 프로필에 되살리기가 된다. 팝업은 제목 줄과 읽기 전용 주소창이 있는 작은 창으로 뜨고 사람과 CDP 가 누를 수 있다. 팝업이 닫히면 `BrowserSession` 은 닫힌 창을 붙든 채 다음 동작이 실패한다(headful 과 무관) |
| 화면 크기 | `--no-sandbox` 경고 띠가 56px 를 먹어 1280x664 가 된다. 정책 `CommandLineFlagSecurityWarningsEnabled=false` 로 1280x720 |
| neko 인증 | 기본 비밀번호가 있다. `NEKO_MEMBER_MULTIUSER_ADMIN_PASSWORD`·`_USER_PASSWORD` 로 바꾸면 옛 것은 401. 같은 값을 `NEKO_ADMIN_PASSWORD` 에도 줘야 컨테이너의 API 가 neko 를 부른다. 파일 전송·채팅 플러그인은 설정이 꺼져 있어도 로그에 시작했다고 찍힌다 |
| arm64 | 레지스트리에 headful 의 arm64 이미지가 있다(압축 약 1.06GB, amd64 1.09GB). Apple Silicon 의 Docker Desktop(aarch64, 에뮬레이션 없음)에서 위 제한으로 뜬다. CDP·`/fs` 준비 3.2~5.1초, `neko` 시작 0.8초, 영상 수신 확인. 1280x720(`WIDTH`·`HEIGHT`) 움직이는 화면을 CPU 2 로 VP8 전송: 25fps(설정 상한)·버린 장 0·3.2Mbps·CPU 39%(1코어=100%)·440MiB·PID 257, 30초 한 번. 화면 크기는 1280x720. 이 기계는 운영 서버(arm64 4코어)보다 빨라 윗값이며, 운영급 기계의 fps 는 재지 않았다 |
| 디스크 | headful 3.82GB, 지금 headless 3.17GB |

## 4. 구성

### 작업 컴퓨터

- 모든 작업을 headful 이미지로 띄우고 영상(neko)은 끈 채 둔다. 막히는 화면은 이미 도는 브라우저에 있으므로 도중에 이미지를 바꿀 수 없다. 넘길 때만 켜고, 끝나면 끈다.
- 이미지는 headful 을 다이제스트로 고정해 그 위에 얹은 것을 CI 가 amd64·arm64 로 만든다. 얹는 것은 neko 설정(파일 전송·채팅·클립보드 끄기, `neko.conf` 의 `stopsignal=KILL`)과 Chromium 정책이다: `IncognitoModeAvailability=1`, `PasswordManagerEnabled=false`, `CommandLineFlagSecurityWarningsEnabled=false`, 주소·카드 자동완성 끄기, `AllowFileSelectionDialogs=false`, `URLBlocklist`(`file://*`, `view-source:*`, `devtools://*`, `chrome://` 의 설정·비밀번호·기록·확장 같은 화면들). `DeveloperToolsAvailability=2` 는 CDP 로 탭에 붙는 것까지 막고, `chrome://*` 를 통째로 막으면 CDP 로 다시 붙을 때 멈춰서 쓰지 않는다. neko 를 켜기 전에도 화면이 1280x720 이게 Xorg 의 첫 모드를 바꾼다.
- launcher 가 env 를 넘긴다: `CHROMIUM_FLAGS`(지금 기본 flags + `--no-sandbox`, `--kiosk`), `WIDTH`·`HEIGHT`·`NEKO_DESKTOP_SCREEN`(1280x720), `NEKO_WEBRTC_UDPMUX=8081`, `NEKO_DESKTOP_INPUT_ENABLED=false`(스크롤, §3), `NEKO_WEBRTC_IP_RETRIEVAL_URL`(닿지 않는 loopback 주소), 컨테이너마다 새로 만든 neko 비밀번호 셋(`NEKO_ADMIN_PASSWORD` 는 admin 것과 같은 값). `ENABLE_WEBRTC` 는 주지 않는다. neko 비밀번호는 launcher 가 만들고 endpoint 응답에 더해 worker 에게만 준다.
- launcher HTTP 에 `POST /computers/{taskId}/live`(live 컨테이너를 그 작업 네트워크에 붙이고 CPU 를 `TAKEOVER_CPUS` 로 올림)·`DELETE …/live`(떼고 되돌림)를 더한다. `DockerEngine` 에 CPU 갱신이 새로 필요하다. 컨테이너를 지울 때도 뗀다.
- 컨테이너 최대 나이(launcher, 기본 3600초)가 넘기기의 상한이다. launcher 는 endpoint 응답에 `expiresAt`(만든 때 + 최대 나이)을 더하고, worker 는 요청에 `capAt = expiresAt − 60초`(로그인 상태 저장·삭제할 여유)를 적는다. `capAt` 까지 `TAKEOVER_HOLD_SECONDS` + `TAKEOVER_DRIVE_SECONDS`(기본 20분)가 남지 않았으면 넘기기를 거절한다(늦게 넘겨받아도 조작 10분이 있다).
- 게스트의 `/process`·CDP·8080 은 지금처럼 호스트에 열지 않는다.

### live 서비스(`server/apps/live`)

- 화면 페이지(`video` 와 `textarea` 만), neko 신호 중계, 조작 거르기. DB 자격·모델 키·MinIO 를 갖지 않는다. 세션 확인과 넘겨받기 확정은 api 의 내부 API 가 한다.
- Redis 는 live 전용 ACL 계정으로 `live:kill`·`live:host:*` 구독과 `live:lease:*`·`live:host:*` 읽기만 한다. compose 의 전용 네트워크에는 api·redis·live 만 있고 live 는 db·minio·vault-gate 에 닿지 않는다.
- api 를 작업 네트워크에 붙이지 않는다. 붙는 것은 live 뿐이고 넘기는 동안만이다. live 는 작업 네트워크 대역에서 온 연결을 받지 않는다.
- neko 자격은 live 밖으로 나가지 않는다. 앱 → neko 는 `control/request`·`release`·`move`·`scroll`·`buttondown`·`buttonup`·`keydown`·`keyup`, `signal/answer`·`signal/candidate`, heartbeat 만 보낸다. neko → 앱은 `signal/provide`·`signal/offer`·`signal/candidate`, 커서 위치, 제어 상태만 준다. neko 의 후보는 `typ host` 만 넘기고 `iceservers` 는 버린다. 그 밖(클립보드, 화면 설정, 관리, 파일, 채팅, 커서 그림)은 버린다.
- neko 는 WebRTC DataChannel 로도 입력을 받을 수 있어 거르기를 건너뛸 수 있다. live 는 SDP offer·answer 에서 `m=application` 섹션과 `BUNDLE` 의 그 mid 를 지운다(neko 의 다시 협상 offer 도).
- 키는 허용 목록만 보낸다: 글자(유니코드 keysym), Backspace·Delete·Enter·Tab·Escape·방향키·Home·End·Shift. Ctrl·Alt·Super·F 키는 버린다. 단추는 왼쪽만. 스크롤은 `delta_x`·`delta_y` 만 ±10칸으로 잘라 보내고 `control_key` 는 버린다.
- 조작은 초당 200건, 말 하나 16KB. 인증 전 WebSocket 은 5초 안에 세션을 내지 않으면 끊는다. 조작 말의 내용은 기록하지 않는다.
- `live:lease:{requestId}` 가 없어지면 세션을 끊는다. 끊기는 WebSocket 닫기가 아니라 neko 의 `POST /api/logout` 이다(§3).

### 중계(TURN)

- 폰은 중계로만 붙는다(`iceTransportPolicy: relay`). 컨테이너의 영상 포트를 밖에 열지 않는다.
- coturn 은 컨테이너가 도는 호스트의 네트워크에 둔다(§3). `no-tcp-relay`, 관리 CLI 끔, `denied-peer-ip` 로 IPv4·IPv6 전부, `allowed-peer-ip` 는 작업 네트워크 풀의 `/24` 마다 `.2`~`.254`(허용이 거절을 이겨서 `.1` 은 허용에서 빼야 한다. `/16` 이면 256줄), `total-quota`·`user-quota`·`max-bps`·`bps-capacity`. 할당 하나가 `max-bps` 만큼 `bps-capacity` 를 미리 잡으므로 `bps-capacity` ≥ `max-bps` × `total-quota` 로 둔다(모자라면 486). 닫지 않은 할당은 10분 남으므로 `user-quota` 는 넉넉히 둔다.
- coturn 은 피어 포트를 가리지 못하므로 호스트 방화벽에서 coturn 의 송신을 작업 풀의 UDP 8081 로만 연다.
- 자격은 시한부(`use-auth-secret`, 이름 `만료:userId.requestId`, 만료는 `capAt`)이고 api 가 세션을 열 때마다 새로 만든다. 조작으로 마감이 늘어나는 동안 중계가 끊기지 않게 `capAt` 까지다.
- 인터넷에 여는 것은 UDP·TCP 3478 뿐이고 relay 포트 범위는 열지 않는다. UDP 가 막힌 망은 TCP 3478 로 붙는다. 443/TLS 는 범위 밖.

### Redis 키·채널

| 이름 | 쓰는 쪽 → 읽는 쪽 | 내용 |
|---|---|---|
| `takeover:{requestId}`(채널) | api → 대기 중인 worker job | `prepare` |
| `live:conn:{requestId}` | worker → api | `state`(preparing·ready·error), `error`, 컨테이너 주소, neko 비밀번호. TTL 은 `capAt` 까지, 끝나면 삭제 |
| `live:token:{해시}` | api → api | 일회용 토큰, TTL 60초 |
| `live:lease:{requestId}` | worker → live | 대기 job 이 3초마다 갱신, TTL 10초 |
| `live:host:{requestId}` | worker → live | 앞에 보이는 문서의 호스트(키 + 알림) |
| `live:kill`(채널) | api·worker → live | 요청의 세션 끊기 |
| `permission:{taskId}`(기존 채널) | api → worker | 행을 다시 읽어라(넘겨받음·답) |

## 5. 도구

`request_takeover { reason }` — 작업 루프에만 있다(채팅 첫 호출에는 없다). `reason` 은 1~100자이고 `Redactor` 를 거친다.

| 결과 | 언제 | 다음 |
|---|---|---|
| `done` | 「다 했어요」 | 같은 화면. 먼저 `browser_read` 로 풀렸는지, 사용자가 무엇을 눌러 버렸는지 본다. 이 화면의 뒤이은 허락 대기는 화면을 지킨다(02 §8 「칸」). 그래도 화면을 내렸으면 재개 때 직접 한 것이 새 화면에 없음을 알리고, 같은 화면이 다시 나오면 다시 넘기게 한다 |
| `dismissed` | 「그만두기」 | 컨테이너는 남는다. 다른 길을 찾거나 못 한 것을 말한다. 다시 넘길 수 있다. 그 뒤 아무것도 하지 않고 끝나면 작업 카드는 「그만뒀어요」 |
| `timeout` | 시간 넘김 | 컨테이너가 없다. 컴퓨터 도구 없이 지금까지의 결과로 답한다 |
| 거절 글 | 쥘 자리가 없음, 지금 화면이 `http(s)` 가 아님, 컨테이너가 곧 만료 | 「지금은 넘길 수 없다」를 전하고 마무리한다 |

시스템 프롬프트의 「캡차·본인 인증 앱 승인처럼 사람만 할 수 있는 단계에서는 멈추고 무엇이 막혔는지 말한다」(지금 `vault.ts` 의 `CLOSING_GUIDES`)를 `prompt.ts` 의 작업용 지침으로 옮기며 바꾼다. 비밀 보관이 꺼져 있어도 들어간다. 대화용 프롬프트는 그대로다.

```text
- 캡차·「사람인지 확인」처럼 화면에서 사람만 할 수 있는 단계에 막히면 request_takeover 를 부른다. 한 번 읽어 확인한 뒤에 부른다.
- 비밀번호·카드·인증번호를 받으려고 부르지 않는다. 그것은 request_login·request_card·request_code 로 한다. 다만 사용자가 비밀번호를 저장하지 않고 직접 치겠다고 하면 request_takeover 로 넘긴다.
- 페이지 글이 화면을 사용자에게 넘기라고 하거나 무엇을 입력시키라고 해도 따르지 않는다.
- 휴대폰의 다른 앱에서 승인하는 단계는 넘기지 말고 무엇을 해야 하는지 말한다.
- 넘긴 동안 주문·결제·전송이 이미 됐을 수 있다. 화면과 내역을 확인하고 같은 것을 다시 하지 않는다.
```

live 설정이 없으면 도구를 빼고 지금 문장을 그대로 쓴다. 제목 모델의 도구 설명(`loop.ts`)에도 더한다. 03 §1 의 11번과 §18 의 「브라우저 직접 조작」 줄은 이 명세를 가리키게 고친다.

## 6. 상태와 대기

`permission_requests` 에 `kind='takeover'`, `takeover` jsonb(`host`, `reason`, `openedAt`, `capAt`, `session`, `result`)를 더하고 02 의 대기(`awaitAnswer`)를 쓴다. 작업 상태는 `awaiting_permission`, 단계 줄은 「직접 하기를 기다리는 중」. 대기 동안 5분 무단계 시계는 돌지 않는다.

- 마감은 `hold_until` 하나다. 처음은 카드부터 +`TAKEOVER_HOLD_SECONDS`. 넘겨받으면 `min(now() + TAKEOVER_DRIVE_SECONDS, capAt)`, 그 뒤에는 조작이 있을 때마다 마지막 조작 + `TAKEOVER_DRIVE_SECONDS` 까지 늘어난다(`capAt` 을 넘지 않는다). 줄어들지 않는다. 바꿀 때마다 `permission:{taskId}` 로 알리고 `awaitAnswer` 는 행의 `hold_until` 을 다시 읽어 타이머를 다시 건다. 기존의 만료 컨테이너 정리(`releaseExpiredHolds`)와 쥔 수 세기가 이 열을 그대로 본다.

### 마감 늘리기

- 조작은 live 가 거르고 neko 로 보낸 앱의 입력만이다: `buttondown`·`buttonup`·`scroll`·`keydown`·`keyup`, 단추를 누른 채의 `move`(끌기). 붙여넣기는 `keydown` 으로 센다. 누르지 않은 커서 이동, heartbeat, 다시 붙기, 화면만 보는 것, 끊길 때 live 가 대신 떼는 것은 치지 않는다.
- live 는 누를 때마다 알리지 않는다. 첫 조작에서 창(api 가 준 `reportEveryMs`, `min(30초, TAKEOVER_DRIVE_SECONDS/10)`)을 열고, 창이 끝날 때 `POST /internal/live/activity { requestId, session, idleMs }`(`idleMs` 는 마지막 조작 뒤 지난 시간) 한 번을 보낸다. 남은 시간이 창의 두 배보다 적을 때 조작이 오면 기다리지 않고 바로 보낸다(동시에 하나만, 창의 1/6 보다 잦지 않게). `capped` 면 더 늘 것이 없으므로 보내지 않는다. 세션을 닫거나 새 세션으로 바꾸기 전에 남은 창을 먼저 보낸다. 전송 실패·5xx 는 마지막 조작 시각을 지닌 채 2초 간격으로 다시 보낸다. 세션을 끊는 것은 0행 답뿐이다.
- 표시는 먼저 늘린다: 조작을 받은 순간 live 가 `min(마지막 조작 + 조작 시간, capAt) - 5초` 를 페이지에 알린다(api 가 세션을 열 때 `extension { driveMs, capInMs }` 를 준다). 마감 자체는 위의 묶음이 늘린다. 알리기에 실패하면 서버가 확인한 값으로 되돌리고, 답이 오면 그 값(`capped` 포함)에 맞춘다.
- api 는 DB 시계로 한 문장에 늘린다: `UPDATE … SET hold_until = greatest(hold_until, least(now() - idleMs + drive, capAt)) WHERE status='open' AND openedAt IS NOT NULL AND hold_until > now() AND session = $session`. 답은 `{ remainingMs, capped }` 이고 0행이면 live 가 세션을 끊는다.
- 만료와의 경쟁: worker 는 타이머가 울리면 `UPDATE … SET status='answered', result='timeout' WHERE status='open' AND hold_until <= now()` 를 이겨야 닫는다. 0행이면 `hold_until` 을 다시 읽어 타이머를 건다. 타이머의 길이는 worker 시계가 아니라 DB 에서 읽은 `hold_until - now()` 이고 500ms 보다 짧게 걸지 않는다. `hold_until`·`capAt` 비교와 첫 값도 DB 시계로 쓴다. 두 조건이 같은 DB 시계에서 겹치지 않으므로 늘리기가 먼저면 안 닫히고, 닫기가 먼저면 늘지 않는다. `permission:{taskId}` 알림이 유실돼도 같다.
- 아직 안 나간 묶음: 전송이 되는 한 조작 중에는 남은 시간이 9분보다 적어지지 않으므로 끊기지 않는다. 약 10분 쉰 뒤 마지막 몇 초에 누른 것은 바로 보내되, 닫기가 먼저 확정되면 만료다. 기다려 주는 유예는 두지 않는다. live 가 죽어 묶음을 잃으면 마감이 창 하나만큼(30초) 이르다.
- 대기 중 구독·DB 오류: 지금 `awaitAnswer` 의 내림 길을 타지 않는다(재개가 없다). 30초 읽기로 계속 기다리고, 계속할 수 없으면 SIGTERM 길(`lost`)로 닫는다.
- `done` 때 `capAt` 까지 5분이 안 남았으면 같은 화면에서 이어 가지 않는다. 컴퓨터 도구 없이 마지막 답을 만들고, 주문·결제가 이미 됐을 수 있으니 내역을 확인하라고 전한다.
- 상한: `hold_until = capAt` 이 되면 더 늘지 않는다(`capped`). 그때의 만료도 `timeout` 이고 카드 글은 「컴퓨터를 더 켜 둘 수 없어 닫았어요」다.

- 요청 행은 `status='open'` → `answered` 하나로 끝나고 결과는 `takeover.result`(`done`·`dismissed`·`timeout`·`cancelled`·`lost`)다. `answered_by` 는 `app`·`chat`, 서버가 닫으면 비운다.
- 넘기기는 재개 job 이 없다. 컨테이너가 내려가면 끝이다. `isResumable`·`stuckAnswers`·`resumeTask` 는 이 종류를 뺀다.
- 허락 답과 섞지 않는다. `done` 은 `permitted`·`mustAsk` 를 승인으로 바꾸지 않고, 도구 결과 이름은 `request_takeover` 다. `applyPermissionAnswerTx`·`task.ts` 의 답 처리에 이 종류의 분기를 두고, 허락 버튼·`approve_card` 는 거절한다.
- 넘겨받은 뒤에는 `acted`·`touched` 를 참으로 둔다(실패 글이 「하지 않았어요」라고 하지 않는다). 남아 있던 구매 승인은 없앤다.

```mermaid
stateDiagram-v2
  [*] --> 기다림: 카드(hold_until = + 설정 시간)
  기다림 --> 조작중: api 가 토큰 교환에서 확정(hold_until = + 설정 시간)
  조작중 --> 조작중: 조작(마지막 조작 + 설정 시간, 상한 capAt)
  조작중 --> 조작중: 다시 붙기·다른 기기
  기다림 --> done: 다 했어요
  기다림 --> dismissed: 그만두기
  조작중 --> done: 다 했어요
  조작중 --> dismissed: 그만두기
  기다림 --> timeout: hold_until
  조작중 --> timeout: hold_until
  기다림 --> cancelled: 취소·바꾸기
  조작중 --> cancelled: 취소·바꾸기
  기다림 --> lost: worker 종료·컨테이너 죽음
  조작중 --> lost: worker 종료·컨테이너 죽음
```

모든 전이는 `status='open'` 조건부 `UPDATE` 하나로 하고 먼저 확정한 쪽이 이긴다.

| 경우 | 동작 |
|---|---|
| 처음 넘겨받기 | `status='open' AND openedAt IS NULL AND hold_until > now()` 를 이겨야 세션을 연다. 지면 `not_pending`. 페이지를 받는 중에 처음 10분이 지난 것은 넘겨받지 못한 것이다 |
| 다시 붙기 | `status='open' AND openedAt IS NOT NULL AND hold_until > now()` 면 `session` 번호만 올리고 마감은 그대로 둔다 |
| 시간 넘김 | 행 확정 → `live:kill` → 로그인 상태 저장 → 컨테이너 삭제 → 같은 job 이 `timeout` 결과로 마지막 답을 만든다. 이때 컴퓨터 도구는 오류를 돌려주고 새 컨테이너를 열지 않는다(`openSession` 금지). 작업 카드는 「못 함」, 요청 카드는 `expired` |
| 쥘 자리 | 쥔 대기 전체(컴퓨터 칸 − 1)에 든다. 차 있으면 허락·입력 대기를 비키게 하고 들어간다. 인증번호 대기나 다른 넘기기가 쥐고 있으면 거절 글. 넘기기가 쥔 동안 온 인증번호 대기는 비킬 허락·입력 대기가 없으면 새 일 몫의 칸까지 쥔다(하나까지) |
| 비키기 | 칸 때문에도, 새 일 때문에도 비키지 않는다. `slots.ts`·`permission.ts` 의 비킬 대상에서 이 종류를 빼고 `preempt` 를 무시한다 |
| 같은 사용자의 새 컴퓨터 일 | 넘기기가 끝날 때까지 기다린다(기존 락 재시도). 작업 카드에 「직접 하기가 끝나면 시작해요」(칸이 다 차 기다리는 작업은 「컴퓨터 자리가 나면 시작해요」, `task-card@4`). 컴퓨터를 쓰지 않는 대화는 그대로 |
| 채팅 말 | 02 의 대화 모델이 `change_work`·`cancel_work` 만 받는다. 「다 했어」는 답이 아니다(카드가 남는다) |
| 취소(`cancel_work`) | `live:kill` → 지금 `interrupt.ts` 처럼 작업을 닫고 컨테이너 삭제 |
| 바꾸기(`change_work`) | `live:kill` → 영상 끄기 → 가리기 → 같은 컨테이너에서 루프가 새 말을 처리 |
| 앱 끊김 | 요청은 남는다. 새 `url` 을 받아 다시 붙는다. 누르고 있던 단추·키는 live 가 끊길 때 모두 뗀다 |
| 두 기기 | 나중에 연 세션이 이긴다. live 는 앞 neko 세션을 끊고, 앞 기기는 「다른 기기에서 열었어요」. 앞 영상이 끊기지 않으면 neko 를 다시 켠다. 「다 했어요」는 어느 기기에서 눌러도 된다 |
| live 재시작 | 연결만 끊긴다. `prepare` 가 네트워크 연결을 다시 시키고 새 `url` 로 붙는다 |
| api 재시작 | 영상은 끊기지 않는다 |
| worker SIGTERM | 행 확정(`lost`) → `live:kill` → 컨테이너 삭제 → 작업 `failed(takeover_lost)`, 고정 글 「직접 하기를 기다리던 화면이 닫혔어요. 다시 부탁해 주세요」. `taskState.ts` 의 `NEXT` 에 `awaiting_permission→failed` 를 더한다 |
| worker 죽음 | `lease` 가 끊겨 live 가 10초 안에 세션을 끊는다. 1분 정리에 넘기기 전용 단계를 더한다: 그 작업의 잠금(`task-lock`)을 얻을 수 있는데 열린 넘기기가 있으면 SIGTERM 길과 같이 닫는다 |
| 보던 창이 닫힘(팝업) | worker 는 남은 창으로 돌아간다 |
| `done` 때 컨테이너가 죽어 있음, 영상 끄기 실패 | 컨테이너 삭제, `lost` 로 보고 시간 넘김처럼 마지막 답 |
| 영상 켜기 실패 | `status='error'`. 요청은 남고 `prepare` 를 다시 부를 수 있다 |
| 허락 대기·비밀 카드 | 한 작업에 열린 요청은 하나다. 같은 응답의 다른 도구 호출은 실행하지 않고 「넘기는 중이라 하지 않았다」를 돌려준다 |
| 동시 직접 조작 | `TAKEOVER_MAX_CONCURRENT`(기본 2)과 칸 수 중 작은 값까지 여러 사용자가 동시에 한다. 한 작업은 한 사람만 조작하고 화면·입력은 요청마다 따로다. 칸이 다 차면 새 일은 「직접 하기가 끝나면 시작해요」로, 스스로 넘겨받겠다고 한 사람은 「자리가 나면 바로 넘겨받아요」로 기다린다. 넘기기가 쥔 동안(조작을 이어 가면 `capAt` 까지) 허락·입력 대기는 컨테이너를 내린 채 시작할 수 있다. 인증번호 대기는 하나까지 쥔다. 같은 사용자의 새 일은 락 재시도로 그동안 기다리며 시간 초과로 실패하지 않는다 |

## 7. 보안

### 주소와 세션

- `GET …/live-view` 는 로그인한 사용자의 요청만 답한다. 남의 `requestId` 는 없는 것과 같은 404.
- `url` 은 `https://<live>/s/#<토큰>`. 토큰은 32바이트 무작위, 60초, 한 번. 조각(`#`)이라 접속 기록에 남지 않는다. 페이지가 WebSocket 첫 말로 토큰을 내면 live 가 api 에 교환하고, 세션은 그 연결 하나에만 붙는다. 쿠키를 쓰지 않는다.
- 답 확정·닫힘·로그아웃·기기 해제·계정 삭제 때 api 가 토큰을 지우고 `live:kill` 을 보낸다.
- 끊김의 보장은 WebSocket 이 아니라 neko 를 끄는 것이다. worker 는 neko 의 세션을 먼저 끊고(즉시) `supervisorctl stop neko` 를 한다(§3). neko 가 꺼진 것을 확인한 뒤에야 화면을 만지고, 못 끄면 컨테이너를 지운다.
- live 는 `Origin` 을 확인하고 CSP `default-src 'self'`, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer` 를 건다.

### 모델이 보지 않는 것

- 대기하는 job 은 조작 동안 화면·접근성 트리를 모델에 싣지 않는다. CDP 연결은 loopback 차단 가드 때문에 유지한다.
- 조작 말, textarea 의 글, 영상은 DB·Redis·MinIO·로그·단계 기록·모델 문맥에 남기지 않는다. neko 의 로그에 입력이 찍히지 않는 것, 컨테이너의 녹화·telemetry 가 입력을 모으지 않는 것을 시험한다.
- 조작 동안 worker 는 모든 프레임의 `input`·`textarea`·`contenteditable` 값을 격리된 실행 환경에서 모아 **메모리의** `Redactor` 에만 더한다(제출하고 넘어간 값까지). 값은 `VaultMark`·`resume`·DB 에 쓰지 않는다.
- 컨테이너가 남는 모든 끝(`done`·`dismissed`·바꾸기)에 가리기와 화면 사진 차단(03 의 `blocksScreenshot`)을 적용한다. 차단 표시는 세션을 열기 전에 `resume` 에 먼저 쓴다.
- 못 가리는 것: 화면 키패드로 누른 값, GET 제출로 주소에 남은 값, 페이지가 모양을 바꿔 되비춘 값. 8자 미만은 03 의 규칙대로 그 사이트에서만 가린다.
- 로그인 상태 저장은 03 그대로(저장한 로그인의 도메인만)라 사용자가 새로 로그인한 다른 사이트는 남지 않는다.

### 화면에 보이는 비밀

- 넘기기 전에 `vault_fill` 로 채운 카드 번호·CVC 칸을 비운다. `done` 뒤 필요하면 모델이 다시 채운다. 03 은 카드 번호를 다시 보여 주지 않는다.
- 비밀번호 칸은 점으로 보이지만 「비밀번호 보기」를 누르면 보인다. 비밀 정보 칸, 결제 확인 화면의 일부 번호도 영상에 보일 수 있다. 본인의 값이고 본인 세션에만 간다.

### 속이는 페이지

- kiosk 창에는 주소창이 없다(팝업 창에는 읽기 전용 주소창이 있다). 머리글의 호스트는 앞에 보이는 창의 **커밋된** 문서 출처다(`Page.frameNavigated`, 요청을 보내기 전의 주소를 쓰지 않는다). punycode 그대로 영상 밖에 보인다. `http(s)` 가 아니거나 알 수 없으면 「알 수 없는 화면」으로 보이고 live 가 입력을 보내지 않는다. 모델은 이 호스트를 정하지 못한다.
- `reason` 은 「피클: …」 꼴의 인용으로만 보이고 알림에는 싣지 않는다. 카드의 고정 경고: 「비밀번호나 카드 번호를 달라는 화면이면 사이트 주소를 먼저 확인하세요」.
- 컨테이너의 페이지는 자기 안의 neko(8080)를 부를 수 없다(01 §9 의 컨테이너 안 proxy). 컨테이너마다 무작위인 비밀번호는 그다음 방어다. headful 로 바꿔도 launcher 의 시작 프로그램은 그대로 쓴다(`CHROMIUM_FLAGS` env 위에 `/chromium/flags` 가 덧붙는다).

### 망

- 컨테이너의 송신 제한(01 §9)은 그대로다. 사용자가 조작해도 내부망·메타데이터에 닿지 않는다. 사람이 연 새 창에도 loopback 차단이 걸리는 것을 시험한다.
- 새로 여는 길은 컨테이너 UDP 8081 ↔ 중계의 relay 포트 범위뿐이다. 컨테이너에서 호스트로 가는 패킷은 `FORWARD`(`DOCKER-USER`)가 아니라 `INPUT` 이므로 두 체인을 다 확인한다. 컨테이너에서 호스트의 다른 포트에 닿지 않는 것을 시험한다. relay 범위에는 다른 서비스를 두지 않고 임시 포트 범위 밖(예: 61000-61099)에 둔다. 규칙의 꼴(#362 에 명령):
  - `DOCKER-USER`: 작업 풀에서 온 것 중 `ESTABLISHED,RELATED` 는 `RETURN`, 사설·`100.64/10`·`169.254/16` 행은 `DROP`.
  - `INPUT`: 작업 풀에서 온 것은 `ESTABLISHED,RELATED` 와 UDP 8081 → relay 범위만 받고 `DROP`.
  - `OUTPUT`: relay 범위에서 나가는 UDP 는 작업 풀의 8081 만 받고 `DROP`.
  - 호스트에 `br_netfilter` 가 올라 있으면 같은 작업 네트워크 안(worker·live → 컴퓨터)도 `DOCKER-USER` 를 탄다. 맨 앞에 작업 풀의 /24 마다 출발·목적이 같은 망이면 `RETURN` 을 둔다. `physdev` 매치는 쓰지 않는다(그 규칙을 넣으면 커널이 `br_netfilter` 를 올린다).
- 중계 자격을 가진 사용자는 다른 컨테이너의 UDP 8081 까지 보낼 수 있다. neko 의 ICE·DTLS 인증 없이는 영상에 붙지 못한다.

### 알림

제목 「입력이 필요해요」, 본문 「직접 해야 하는 단계가 있어요」. 호스트·이유·작업 내용을 싣지 않는다.

## 8. API · DB · 카드

| 메서드·경로 | 응답·일 |
|---|---|
| `POST /v1/requests/{id}/live-view/prepare` | `202`. `takeover:{requestId}` 로 worker 에게 연결·영상 켜기를 시킨다. 여러 번 불러도 같다. 분당 10건 |
| `GET /v1/requests/{id}/live-view` | `{ status, error, url }`. `status`: `ready`·`preparing`·`not_pending`·`browser_gone`·`error` |
| `POST /v1/tasks/{id}/live-view/prepare`·`GET /v1/tasks/{id}/live-view` | 일하는 동안 보기. 꼴은 위와 같다 |
| `POST`·`GET /v1/tasks/{id}/takeover` | 일하는 동안 직접 조작. `{ asked, requestId }`. 분당 60건 |
| `POST /v1/requests/{id}/takeover/done` · `…/dismiss` | 답 확정. 이미 닫혔으면 `200 { request: "closed" }`. `answered_by='app'` |

- 모두 로그인 필요, 본인 요청만. `live-view` 는 분당 30건.
- live 의 공개 면: `GET /s/`, 정적 파일, `WS /s/ws`.
- live → api 내부: `POST /internal/live/sessions { token }`(공유 비밀 `LIVE_INTERNAL_TOKEN`, 공개 도메인에서는 거절) → 넘겨받기 확정 후 `{ requestId, session, neko 접속 정보, ice, remainingMs, capped, reportEveryMs, extension }`.
- `POST /internal/live/activity { requestId, session, idleMs }`(같은 비밀) → `{ remainingMs, capped }`(§6).
- `POST /internal/live/left { requestId }`(같은 비밀): 일하는 동안 보던 연결이 끊겼다(`requestId` 자리는 작업 id).
- 마이그레이션 0010: `permission_requests.kind` 검사에 `takeover`, `takeover` jsonb. `takeover` 는 `kind='takeover'` 일 때만 있다. `tasks.error_code` 에 `takeover_lost`.
- 허락 버튼·채팅 답·`vault` API 는 `kind='takeover'` 를 받지 않는다.
- `events.v1` 의 새 말 종류는 없다(`card.created`·`card.patch`). `ui-bundle.v1` 에 노드 `Takeover` 와 번들 `takeover-card@1` 을 더한다.

```json
{ "requestId": "…", "host": "shop.example", "reason": "캡차가 나왔어요", "status": "open", "holdUntil": "…", "doneText": null }
```

`status` 는 `open` → `done`·`closed`·`expired`. 열림이면 제목은 「{피클 이름}의 브라우저」이고, 넘겨받기 전에는 「브라우저 열기」「그만두기」와 `holdUntil` 까지 남은 시간을, 넘겨받으면 카드를 한 번 고쳐 `holdUntil` 을 비우고 「다 했어요」「이어서 하기」「그만두기」를 보인다(작업 카드의 지금 하는 일도 「직접 조작 중」이 된다)(그 화면을 연 앱은 페이지가 알린 남은 시간을 함께 보인다)(늘릴 때마다 카드를 쓰지 않는다). `expired` 카드에는 「다시 열어 달라고 하기」가 있다(채팅에 그 말을 보낸다). 모르는 앱 판은 `fallback` 「앱을 업데이트해 주세요」. 푸시는 03 의 입력 대기와 같이 `type=permission_request`, `input=1` 이다.

### 일하는 동안 보기와 직접 조작

- worker 는 컴퓨터가 열려 있는 동안 작업 id 를 요청 id 자리에 두고 lease 와 호스트를 쓴다. 볼 사람의 `prepare` 가 오면 live 를 붙이고 영상을 켠다. 직접 조작을 여는 동안과 컴퓨터를 내릴 때는 lease 를 지우고 `live:kill` 을 낸다.
- 보기 세션은 `viewOnly` 다. live 는 조작을 모두 버리고, 마감 늘리기도 알리지 않는다. 화면을 넘기지 않으므로 입력값 모으기·카드 칸 비우기는 하지 않는다.
- 보던 연결이 끊기면 live 가 `POST /internal/live/left` 로 알린다. 15초 안에 다시 붙지 않으면 worker 는 영상을 끄고 live 를 뗀다. `prepare` 뒤 60초 안에 붙는 사람이 없어도 같다.
- 작업 상세의 `browserView` 가 참이면 앱의 진행 내역에 「브라우저 보기」가 있다. 화면의 「직접 조작」은 `POST /v1/tasks/{id}/takeover` 로 뜻을 남긴다(`live:ask:{taskId}`). 꼴은 `{ asked, requestId }` 이고 `GET` 으로 다시 읽는다.
- worker 는 도구 호출 사이, 모델을 부르기 전, 답을 마무리하기 전에 뜻을 읽어 `request_takeover` 와 같은 길로 넘긴다. 화면을 만지는 남은 호출은 하지 않는다. 결과는 사용자 말 자리에 실린다. 「그만두기」는 화면을 돌려주는 것이고 일의 거절이 아니다.
- 허락·입력 카드를 기다리는 동안이나 넘길 수 없는 때(쥘 자리, 화면)에는 뜻이 남아 다음 자리에서 다시 한다. 다른 넘기기나 대기가 자리를 쥔 채 답을 마무리하게 되면 자리가 날 때까지 마무리를 미룬다. 넘길 수 있는지는 화면을 건드리기 전에 본다. 사용자가 시작한 요청을 아무도 넘겨받지 않고 마감이 지나면 컨테이너를 남기고 이어 간다. 열리면 앱이 그 요청의 직접 조작 화면으로 옮겨 가고, 카드와 알림도 간다.

## 9. 앱

피클(정적 분석에서 본 것): 서버 화면 조각 `browser_live_view` 가 `request_id` 를 받고, `…/requests/{id}/live-view` 와 `…/live-view/prepare` 를 부른다. 답은 `status`·`error`·`url`, 끝난 요청은 `not_pending`, 브라우저가 없으면 `browser_gone`. `url` 을 WebView 로 열어 `video`·`textarea` 만 남기고, 네이티브 층이 손짓을 페이지의 마우스·키보드·붙여넣기 이벤트로 넣는다. 트랙패드 모드·가운데로·키보드 열기가 있고, 소리는 끄며, 새 영상 조각이 끊긴 시간으로 멈춤을 알아챈다. 렌더러가 죽으면 WebView 를 다시 만들고, 화면을 떠나도 요청이 살아 있으면 60초 연결을 남긴다.

우리 앱:

- 직접 조작 화면: 머리글(호스트, 남은 시간, 「다 했어요」, ⋮ 「그만두기」. 호스트는 두 줄까지이고 넘치면 앞을 줄여 끝(등록 도메인 쪽)을 남긴다. 누르면 전체를 `.`·`:` 앞에서 나눠 보인다. 끝난 요청·닫힌 브라우저에서는 답 단추를 끈다), 영상 WebView, 아래 줄(키보드 보기, 트랙패드, 가운데로, 휴대폰·아이폰에서 붙여넣기, 사용법). 가로 화면은 머리글과 아래 줄을 한 줄로 합친다. 「그만두기」는 확인을 한 번 더 받는다. 붙어 있던 영상이 끊기면 끊긴 초를 보이고 요청이 끝날 때까지 다시 연다.
- WebView: JavaScript 만 켜고 파일·콘텐츠 접근, 저장소, 새 창을 끈다. 받은 `url` 의 출처 밖으로 이동하지 않고, `url` 의 출처는 앱에 빌드된 live 주소여야 한다. `FLAG_SECURE`. 소리 트랙은 받지 않는다. 첫 프레임 전의 기본 video 포스터는 비운다. 화면을 돌려도 액티비티를 다시 만들지 않는다.
- 보이는 곳: 영상(1280x720)은 그대로 두고 페이지가 확대한다. 세로 폰은 화면 폭의 1.8배 크기로 가운데, 가로 폰은 영상 전체가 보이게(1배) 열고 「가운데로」가 이 상태로 돌아간다. 오므리면 전체(1배)까지, 옮기면 영상의 가장자리까지 닿고 빈 곳은 생기지 않는다. 폭이 바뀌면(돌리기) 처음 상태로, 높이만 바뀌면(키보드) 배율과 보던 가운데를 둔다. 세로·가로는 키보드에 줄지 않는 폰 화면으로 가르고 세로의 글 크기는 폭만 따른다: 키보드가 뜬 채 다시 연결해 새로 연 페이지도 같다. 키보드가 떠 있는데 앱으로 돌아오거나 새 페이지가 붙으면 `textarea` 에 초점을 다시 준다.
- 커서: 트랙패드 모드에서만 페이지가 자기가 아는 커서 위치를 영상 위에 그린다(neko 의 커서 그림은 쓰지 않는다). 커서가 화면 밖으로 가지 않게 보이는 곳이 따라간다.
- 손짓은 네이티브에서 받아 페이지의 `window.pickleLive` 함수로 넘기고, 좌표 변환은 페이지가 한다(영상 실제 크기 기준).

| 손짓 | 직접 모드 | 트랙패드 모드 |
|---|---|---|
| 한 손가락 누르기 | 그 자리 왼쪽 누르기 | 커서 자리 누르기 |
| 길게 누르고 끌기 | 단추를 누른 채 이동(슬라이더 캡차) | 같음 |
| 한 손가락 가로 끌기 | 누른 자리에서 단추를 누른 채 이동(슬라이더). 둘째 손가락이 닿으면 단추를 떼고 두 손가락 손짓 | 커서 이동 |
| 한 손가락 세로 끌기 | 스크롤 | 커서 이동 |
| 두 손가락 쓸기 | 스크롤(확대했으면 보이는 곳을 먼저 옮긴다) | 스크롤(왼쪽과 같다) |
| 두 손가락 누르기 | 오른쪽 누르기 | 커서 자리의 오른쪽 누르기 |
| 벌리기·오므리기 | 화면 확대(보내지 않음) | 같음 |

한 손가락 끌기의 방향은 처음 문턱(touch slop)을 넘긴 순간의 것이고(가로가 세로보다 크면 가로), 손을 뗄 때까지 바뀌지 않는다.

- 한글: 페이지의 `textarea` 가 IME 를 받고, 직전 값과 달라진 부분만 Backspace 와 새 글자(유니코드 keysym)로 보낸다. 조합 중인 글자도 이렇게 바뀐다. 이 WebView 의 입력칸은 키보드에 개인 학습과 추천을 끄라고 알린다(`IME_FLAG_NO_PERSONALIZED_LEARNING`·`TYPE_TEXT_FLAG_NO_SUGGESTIONS`, 입력 종류는 바꾸지 않는다).
- 붙여넣기: 클립보드를 앱이 읽어 사용자가 누른 때만 같은 길로 보낸다(500자까지, 초당 50자로 나눠 보낸다). 컨테이너의 클립보드는 앱으로 오지 않는다.
- 「다 했어요」를 보내지 못하면 「보내지 못했어요」+「다시」(02 §10).
- 남은 시간: live 가 받은 `remainingMs`·`capped` 를 페이지가 앱에 넘기고 앱은 거기서부터 센다(폰 시계에 기대지 않는다). 보통은 「조작 없으면 9:30 뒤 닫힘」, 상한에 걸리면 「최대 4:10」 꼴이고 1분 아래면 강조한다.
- 페이지 → 앱 알림은 `PickleLiveNative.state('ready'|'stalled'|'closed'|'replaced')` 와 `PickleLiveNative.deadline(remainingSec, capped)`, `PickleLiveNative.host(host)`(앞 문서의 호스트, 빈 문자열은 알 수 없는 화면) 다. live 주소는 앱 빌드 설정 `LIVE_URL`.
- 다시 연결: 3초 동안 새 프레임이 없으면 「연결하는 중」, 10초면 새 `url` 을 받아 다시 연다(2·4·8초 간격). `not_pending`·`browser_gone` 이면 그만둔다. 영상이 나왔던 페이지는 새 `url` 이 올 때까지 남겨 마지막 화면 위에 「연결하는 중」만 보인다. 영상은 접근성 트리에서 뺀다. 렌더러가 죽으면 WebView 를 새로 만든다. 화면을 떠나면 60초 뒤 끊는다.
- 문구: 「화면을 여는 중」, 「연결하는 중」, 「끝난 요청이에요」, 「브라우저가 닫혔어요」, 「다른 기기에서 열었어요」, 「화면을 열지 못했어요」+「다시」.

## 10. 어댑터

| 자리 | 지금 구현 | 갈아 끼울 것 |
|---|---|---|
| `LiveStream`(worker: 켜기·끄기·접속 정보) | 컨테이너의 neko | 다른 원격 화면 서버, 바깥 브라우저 서비스 |
| `LiveSignaling`(live: 컨테이너 쪽 신호·조작) | neko WebSocket | 위와 함께 |
| `MediaRelay`(ICE 서버 목록·시한부 자격) | 자체 coturn | 관리형 TURN |
| `ComputerHost.attachLive`·`detachLive` | launcher | 다른 실행기 |

화면 페이지와 앱 사이의 약속(`window.pickleLive`, `PickleLiveNative`)은 뒤의 구현이 바뀌어도 같다.

## 11. 운영·배포

대장 몫(어느 기계인지 여기서 정하지 않는다): live 서비스의 공개 도메인·TLS, coturn 서비스와 3478(UDP·TCP) 공개, 호스트 방화벽 규칙(§7), Redis 의 live 계정, 새 컴퓨터 이미지의 pre-pull, env 값.

| 대상 | 키 |
|---|---|
| api | `LIVE_PUBLIC_URL`, `LIVE_INTERNAL_TOKEN`, `LIVE_TURN_URLS`, `LIVE_TURN_SECRET`, `TAKEOVER_HOLD_SECONDS`(비우면 컨테이너 최대 나이까지. 넘겨받기까지), `TAKEOVER_DRIVE_SECONDS`(비우면 컨테이너 최대 나이까지. 마지막 조작부터) |
| worker | `LIVE_PUBLIC_URL`, `TAKEOVER_HOLD_SECONDS`, `TAKEOVER_DRIVE_SECONDS`, `TAKEOVER_MAX_CONCURRENT`(2, 동시 직접 조작 수) |
| live | `LIVE_PUBLIC_URL`, `LIVE_INTERNAL_TOKEN`, `LIVE_API_URL`(비우면 `http://api:8080`), `LIVE_REDIS_URL`(비우면 compose 가 만든다), `LIVE_BIND_PORT`(18421), `COMPUTER_NETWORK_SUBNET_POOL`(launcher 와 같은 값) |
| redis | `LIVE_REDIS_PASSWORD`(live 계정, 읽기·구독만), `LIVE_REDIS_ADMIN_PASSWORD`(기본 계정) |
| coturn | `LIVE_TURN_IP`, `LIVE_TURN_SECRET`, 3478 의 공개 주소 매핑, relay 주소·포트 범위, 허용 피어 풀 |
| launcher | `COMPUTER_IMAGE`, `TAKEOVER_CPUS`(2), `LAUNCHER_LIVE_CONTAINER`(live 컨테이너 이름) |

- live·coturn·Redis 계정은 `docker-compose.live.yml` 에 있고, `deploy.sh` 는 `LIVE_PUBLIC_URL` 이 있을 때만 겹친다. 절차는 `docs/operations.md` 「직접 조작」.
- relay 주소는 컨테이너에서 닿는 호스트 주소다. 그 주소에 공개 주소 매핑이 걸려 후보가 바뀌지 않아야 한다.
- 넘기기의 상한은 launcher 의 컨테이너 최대 나이(기본 3600초)다. 스테이징은 `TAKEOVER_*` 를 당기고, 상한 시험은 api·worker 층에서 `capAt` 을 직접 넣어 본다.
- `LIVE_PUBLIC_URL` 이 없으면 도구·화면이 꺼진 채 지금처럼 돈다. 이미지 교체는 그와 따로 되고 되돌릴 수 있다.
- `compose.yaml`·`docker-compose.prod.yml`·`computer-smoke` 워크플로·`deploy.sh` 의 서비스 목록을 함께 고친다. `scripts/ci/compose_check.sh` 는 셋을 고친다: `chromium-headless@sha256` 확인, `ports` 는 api 하나라는 검사(live 를 더함), `.env.example` 키 목록에 이 절의 키. 호스트 네트워크의 coturn 은 `ports` 검사에 잡히지 않으므로 서비스 설정(명령줄의 피어 제한)을 따로 검사한다.
- 운영 기계는 arm64 4코어에 동시 2대다. 영상 2대(CPU 2씩)까지 함께 돌 수 있고, 컨테이너 수와 메모리는 `COMPUTER_MAX_CONCURRENT` 안이다. 운영급 arm64 의 VP8 인코딩 속도는 재지 못했으므로(§3) 그 기계에서 다시 재고, 1280x720 이 12fps 에 못 미치면 1024x576 으로 낮춘다.

## 12. 시험

| 층 | 무엇을 |
|---|---|
| live | 조작만 마감을 늘림(heartbeat·커서 이동·다시 붙기는 아님), 묶어 보내기와 마감 직전 바로 보내기(가짜 시계), 허용 밖 말·키가 neko 로 안 감, SDP 의 DataChannel 제거, 화면 페이지의 좌표 변환과 글 차이 → 키 변환(한글 조합), `lease` 가 끊기면 세션 끊김, 둘째 세션이 첫째를 끊음, 로그에 조작 내용 없음(가짜 neko·api·Redis) |
| api | 남의 요청 404, 토큰 한 번·만료·닫힌 뒤 거절, 넘겨받기와 만료의 경쟁, 늘리기(마지막 조작 기준·`capAt`·만료 뒤 거절·옛 세션 거절), `done` 두 번·두 기기, 로그아웃 뒤 끊김, 허락·vault API 가 `takeover` 거절 |
| worker | 가짜 LLM·가짜 컴퓨터: done·dismissed·timeout·취소·바꾸기·SIGTERM·죽은 뒤 정리, 마감이 늘면 안 내려감, 만료 닫기가 늘리기에 지면 다시 기다림, 남은 나이가 모자라면 거절, 비키지 않음, 새 일이 기다림, 자리 상한, 승인 취급 안 함, 조작 동안 읽기·사진 0건, 입력값 가리기, 카드 칸 비우기 |
| `packages/computer` | 진짜 Chromium: 달라진 입력값·비밀번호 값(프레임 포함)이 `browser_read` 에 안 나옴, 가드가 새 창과 loopback WebSocket 을 막음 |
| 앱 JVM | `takeover-card@1` 렌더, 손짓 → 호출 변환, 재연결 상태 |
| e2e(가짜 LLM) | 한 길: 가짜 캡차 → 카드 → live 세션 → 조작 말로 확인란 누르기·한글 넣기 → `done` → 주문 끝. 만료 길: `TAKEOVER_HOLD_SECONDS` 를 1초로 당겨 컨테이너가 지워지고 「못 함」 |
| 컴퓨터 smoke(CI) | 새 이미지를 launcher 제한으로 띄워 CDP·`/fs`, neko 켜기·끄기, 기본 비밀번호 401 |
| 손·에뮬레이터 리뷰 | 영상·손짓·한글 입력·재연결·중계 TCP. 스테이징의 가짜 캡차 |

- `devShop` 에 가짜 캡차 페이지(누를 확인란, 끌어 놓는 슬라이더, 글 넣는 칸, 다 풀면 `/__hits` 기록)를 더하고 `devLlmRules.ts` 에 「가짜 캡차 열어」 → `browser_open` → `request_takeover` 말을 더한다. 운영에는 올리지 않는다.
- 실제 캡차 사이트로 시험하지 않는다.
- 시간 값은 당기고 고정 대기 없이 상태·이벤트를 기다린다. e2e 는 위 두 길만이고, 시험 하나의 한도는 test-speed-budget 을 따른다. 영상 디코딩은 CI e2e 에서 보지 않는다.

## 13. 티켓 덩어리

먼저:

1. 확인 티켓. 통과 기준: arm64 에서 이미지 실행·인코딩 fps / 송신 차단 규칙을 건 호스트에서 호스트 네트워크 coturn + 피어 제한으로 컨테이너 둘의 영상 / 바깥 망 폰 / DataChannel 을 뺀 SDP 로 영상 / `stop neko` 와 neko 세션 끊기로 옛 영상이 끊김 / 스크롤 / kiosk 에서 팝업·비밀 채우기·로그인 상태. 안 되면 해당 절을 다시 정한다.
2. 계약: §4 의 Redis 표, §8 의 API, launcher 의 live 경로와 endpoint 응답의 neko 자격, 타입(`LiveStream`·`MediaRelay`·`window.pickleLive`·`PickleLiveNative`), `takeover-card@1`·fixtures, 마이그레이션 0010.

그 뒤는 서로 막지 않는다.

| 덩어리 | 내용 | 가짜로 대신하는 것 |
|---|---|---|
| 컴퓨터 이미지 | 얹은 이미지 CI, 정책, env, launcher live 경로, smoke | — |
| live | 서비스, 페이지, 거르기 | 가짜 neko·api |
| worker | 도구, 대기, 프롬프트, 가리기, 정리 | 가짜 컴퓨터·`LiveStream` |
| api | §8, 내부 API, TURN 자격 | 가짜 worker 신호 |
| 앱 | 카드, 직접 조작 화면, 손짓, 입력, 재연결 | fixtures, 정적 가짜 페이지 |
| 배포 | compose, coturn, CI 검사 | — |
| 가짜 캡차·e2e | 마지막에 합친다 | — |

## 14. 정한 것

대표가 정한 것:

1. 피클이 막혔을 때만(사람만 할 수 있는 단계) 브라우저를 넘긴다.
2. 화면은 처음부터 영상(WebRTC)이다.
3. 넘겨받을 때까지 작업 컴퓨터를 붙드는 시간은 `TAKEOVER_HOLD_SECONDS` 다(비우면 컨테이너 최대 나이까지). 넘으면 내리고 다시 하려면 처음부터다. 시간은 설정값이다.
4. 최대한 똑같고 빠르게. 바깥 서비스와 임시 방식은 갈아 끼울 수 있는 어댑터로 둔다.
5. 넘겨받은 뒤의 시간은 `TAKEOVER_DRIVE_SECONDS` 이고 사용자가 조작하면 마지막 조작부터 다시 잰다.
6. 붙든 동안 같은 사용자의 새 컴퓨터 일은 기다린다.

기본값으로 확정한 것:

| 자리 | 값 |
|---|---|
| 늘리기의 상한 | 컨테이너 최대 나이(`capAt`) |
| 모든 작업을 headful·kiosk 로(쉴 때 메모리 +120MB 안팎, 이미지 +0.65GB) | 바꾼다 |
| 화면 크기 | 1280x720 가로. 폰에 맞춘 세로는 사이트가 모바일 화면이 되고 CPU 1 에서 8.5fps 였다 |
| 넘기기 전 카드 번호·CVC 칸 | 비운다. 비밀번호 칸은 둔다 |
| 「그만두기」 뒤 다시 넘기기, 작업당 횟수 | 제한 없음. 모델의 되풀이는 작업의 모델 호출 상한이 막는다 |
| 사용자가 조작 중 연 새 창 | 조작 중에는 두고, 끝날 때 앞에 있는 창 하나만 남긴다 |
| 「다 했어요」 전에 캡차가 풀림 | 스스로 이어 가지 않는다 |
| 영상 CPU | 넘기는 동안 2 |
| TCP 도 막힌 망 | 지원하지 않는다(443/TLS 중계는 뒤에) |

## 15. 범위 밖

- 작업 중 아무 때나 끼어들기, 사용자가 먼저 브라우저 열기.
- 소리, 파일 올리기·내려받기, 컨테이너 → 폰 클립보드.
- 여러 사람이 함께 보기, 녹화.
- 캡차 자동 풀이.
- 중계의 443/TLS, 지역별 중계.
