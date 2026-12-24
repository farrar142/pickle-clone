# 여덟째 조각: 내 윈도우 PC 에서 일 시키기

## 1. 바탕

| 항목 | 내용 |
|---|---|
| 문제 | 피클의 컴퓨터는 서버의 빈 컨테이너다. 사용자의 PC 에 있는 파일·프로그램과, 사용자가 이미 로그인해 둔 크롬을 쓸 수 없다 |
| 풀이 | 사용자 윈도우 PC 에 작은 실행 프로그램(PC 프로그램)과 크롬 확장을 둔다. 판단(모델·대화·기록)은 서버가 하고, PC 는 명령·파일·탭 조작을 실행하며 허락이 필요한지를 스스로 판정한다 |
| 쓰임 | 교보재. 학생은 자기 서버를 띄워 자기 PC 를 붙이고, 대표는 운영 서버에 붙인다. 서버·앱·PC 프로그램은 주소만 바꿔 붙는다 |

### 대표가 정한 것

| # | 결정 |
|---|---|
| 1 | 목적은 사용자 윈도우 PC 의 파일·프로그램·shell 까지 시키는 것. 웹사이트 조작도 PC 에서 한다 |
| 2 | 격리 공간(WSL·VM) 없이 윈도우에서 바로 실행한다 |
| 3 | 허락은 지금의 자율 수준을 따른다. 최소는 모든 명령, 중간은 정해 둔 읽기 명령만 바로 하고 나머지는 물음, 최고는 대부분 바로 하고 삭제·설치·설정 변경·관리자 권한만 물음. 같은 일에서 웹페이지나 메일을 읽은 뒤에는 모든 명령을 묻는다. 카드에 명령 원문과 쉬운 설명을 함께 보인다 |
| 4 | 브라우저는 사용자가 평소 쓰는 크롬이고 확장으로 다룬다. 사이트는 묻지 않고 모두 연다(예외는 10·11). 피클이 연 탭만 다룬다. 주문·결제·글 올리기·보내기는 지금의 허락 카드. 사이트별 차단 목록을 더할 자리만 둔다 |
| 5 | 한 사람이 PC 여러 대를 등록하고 이름을 붙인다. 앱에서 켜짐·꺼짐을 보고 한 대씩 끊는다. 등록은 PC 에 뜬 코드를 폰에서 승인 |
| 6 | 어디서 할지는 피클이 고른다. 어디서든 되는 일은 서버, PC 가 필요한 일은 말에 나온 PC → 켜진 한 대 → 여러 대면 한 번 물음. 「내 PC 에서 해」는 그대로 따른다. 고른 PC 가 꺼져 있으면 바꾸지 않고 알린 뒤 켜지면 이어 간다 |
| 7 | 프로그램은 명령으로 되는 것만. 화면을 보고 마우스·키보드를 움직이는 것은 하지 않는다 |
| 8 | PC 마다 「피클」 폴더 안은 묻지 않고 읽고 쓴다(예외는 12). 밖은 3번 규칙. 비밀번호·인증서·SSH 키 같은 비밀 폴더는 늘 막는다 |
| 9 | 확장은 폴더를 끌어다 놓는 설치, 설치 파일은 서명 없이 윈도우 경고가 떠도 된다 |
| 10 | 웹을 읽은 일이 내 PC 파일도 읽은 뒤 새 사이트를 열 때는 묻는다. 최고 수준에서도 |
| 11 | `localhost`·집 안 주소를 열 때는 묻는다. 이름이 집 안 주소로 풀리거나 넘겨짚기(redirect)로 도착해도 같다. 최고 수준에서도 |
| 12 | 「피클」 폴더에 실행 파일을 만들 때는 묻는다. 이름 바꾸기·압축 풀기로 생기는 것도 같다. 최고 수준에서도 |

### 낱말

| 낱말 | 뜻 |
|---|---|
| PC 프로그램 | 사용자 PC 에서 도는 실행 프로그램. DB·Redis·다른 사용자의 것에 닿지 않는다 |
| 확장 | 크롬 확장. 피클이 연 탭에만 `chrome.debugger` 로 붙는다 |
| 판정 | 요청 하나를 「바로·물음·막음」으로 가르는 것. PC 프로그램만 한다 |
| 오염 | 이 일이 바깥 글(웹·메일·내려받은 파일)을 읽었다는 표시. 한번 켜지면 그 일에서 꺼지지 않는다 |
| 폰 열쇠 | 앱이 Android Keystore 에 만든 서명 열쇠. PC 는 등록 때 그 공개 열쇠를 받는다 |
| 상한 | 폰이 서명해 PC 에 준 자율 수준. 서버가 올릴 수 없다 |
| PC 파일 읽음 | 이 일이 `pc_list`·`pc_read`·`pc_search`·`pc_run` 의 결과를 받았다는 표시(「피클」 폴더 포함). 꺼지지 않는다 |
| 집 안 주소 | 이 PC 자신이나 같은 망의 장비를 가리키는 주소(§6) |
| 실행 파일 | §8 의 「실행·설정 파일」 |

## 2. 사용자 이야기

1. 사용자는 앱에서 「PC 추가」를 누르고 PC 에 뜬 코드를 넣어 그 PC 를 등록한다.
2. 사용자는 PC 에 「거실」「노트북」 같은 이름을 붙이고 고친다.
3. 사용자는 앱에서 PC 마다 켜짐·꺼짐과 마지막으로 본 때를 본다.
4. 사용자는 PC 한 대를 끊는다. 끊긴 PC 는 더는 아무것도 받지 않는다.
5. 사용자는 PC 앞에서도 연결을 끊을 수 있다(확장 화면·시작 메뉴).
6. 사용자는 「다운로드 폴더에서 이번 달 영수증 찾아 줘」라고 말하고 결과를 받는다.
7. 사용자는 「그 파일 나한테 보내 줘」라고 말해 PC 파일을 보관함으로 받는다.
8. 사용자는 「피클」 폴더에 결과 파일을 묻는 일 없이 받는다.
9. 사용자는 「내 PC 에서 이 프로젝트 시험 돌려 줘」라고 말하고, 카드에서 명령 원문을 보고 실행한다.
10. 사용자는 거절하면 그 명령이 돌지 않았다는 것을 안다.
11. 사용자는 평소 크롬에 로그인해 둔 사이트의 일을 비밀번호를 다시 넣지 않고 시킨다.
12. 사용자는 피클이 내 다른 탭을 읽지 않는다는 것을 믿을 수 있다.
13. 사용자는 주문·결제·글 올리기·보내기 전에 허락 카드를 받는다.
14. 사용자는 로그인·인증 화면을 만나면 PC 에서 직접 하고 「다 했어요」를 누른다.
15. 사용자는 PC 가 여러 대 켜져 있으면 어느 PC 인지 한 번만 고른다.
16. 사용자는 PC 가 꺼져 있으면 그렇다는 말을 듣고, 켜면 일이 이어진다. 기다리던 일을 취소할 수 있다.
17. 사용자는 도는 명령을 앱에서 멈춘다.
18. 사용자는 PC 에서 무슨 명령이 언제 돌았고 어떻게 끝났는지 본다.
19. 학생은 명령 하나로 자기 서버를 띄우고, 앱에 주소를 넣고, 자기 PC 를 붙인다.
20. 학생은 자기 API 키, 로컬 모델, 모델 스텁 가운데 하나를 고른다.
21. 사용자는 프로그램과 확장을 지운다(「피클」 폴더의 파일은 남는다).
22. 운영자는 사용자마다 이 기능을 켠다. 값이 비면 아무에게도 보이지 않는다.

## 3. 구성

```mermaid
flowchart LR
  subgraph phone[폰]
    app[앱<br>승인 서명]
  end
  subgraph server[서버]
    api[API<br>PC 연결 받기]
    worker[worker<br>모델·작업·카드]
  end
  subgraph pc[사용자 윈도우 PC]
    agent[PC 프로그램<br>판정·실행·기록]
    host[native host<br>중계만]
    ext[확장<br>피클 탭만]
    chrome[크롬]
  end
  app -->|HTTPS| api
  api <-->|Redis| worker
  agent -->|밖으로 WebSocket| api
  agent <-->|named pipe| host
  host <-->|native messaging| ext
  ext -->|chrome.debugger| chrome
  agent --> files[파일·PowerShell·프로그램]
```

### 코드의 이음새

| 자리 | 지금 | 이 조각 |
|---|---|---|
| `server/apps/worker/src/computer.ts` `ComputerProvider`·`ComputerSession` | 작업마다 `open` → `run(tool,input,{seq})` | `PcComputer` 가 같은 모양을 구현하고, 작업의 `tasks.pc_id` 가 있으면 `LauncherComputer` 대신 쓴다. 서버 컴퓨터의 동작은 바뀌지 않는다 |
| `server/apps/worker/src/launcherComputer.ts` `Connection` | `execute`·`close`·`waitingAt` | PC 쪽 `PcConnection` 이 같은 모양을 구현한다. `vault`·`takeover` 는 비운다 |
| `server/packages/computer/src/launcher.ts` `Launcher` | 컨테이너 만들기·지우기 | 구현하지 않는다. PC 는 띄우는 것이 아니라 접속해 오는 것이라 `PcDirectory`(목록·켜짐·보내기) 이음새를 따로 둔다. 구현은 `WsPcDirectory`(실제)와 `FakePc`(시험) |
| `server/packages/computer/src/browser.ts` `BrowserSession` | `connectOverCDP(주소)` | PC 프로그램이 그대로 쓴다. 주소는 PC 안의 중계(§6) |
| `server/packages/computer/src/tools.ts` `ComputerTools` | browser 5개 + `file_write` | PC 프로그램이 `browser_*` 를 그대로 쓰고 `OutputStore` 만 바꾼다. `file_write` 는 `normalizeTaskPath`·`/workspace` 접두사에 묶여 있어 PC 용은 `pc_write` 로 보내는 따로 된 구현이다(상대 경로는 「피클」 폴더 기준) |
| `server/packages/computer/src/{redact,paths}.ts` | 가리기, 작업 폴더 경로 | `redact` 는 그대로 쓴다. `paths` 의 이름 규칙은 공백·괄호를 거절해 윈도우 파일에 못 쓰므로 윈도우 경로 판정은 새 코드(§9) |
| `server/apps/worker/src/task.ts` | 시작할 때 도구 묶음을 만들고 컨테이너를 연다(지연 열기는 예약만), `resume.flags` | PC 작업은 컨테이너를 열지 않고 PC 용 도구 묶음·시스템 프롬프트로 만든다(`vault_*`·`live` 직접 하기 없음, 로그인 상태 저장 없음). 오염 표시와 「PC 기다림」 대기를 더한다 |
| `server/apps/worker/src/turn.ts` | 컴퓨터 도구·`ask_permission` 이 불려야 작업을 만든다 | 채팅 도구에 `use_pc` 를 더한다. 불리면 `handOff` 한다 |
| `server/apps/worker/src/main.ts` | `LAUNCHER_URL` 이 없으면 작업 큐를 넘기지 않아 작업이 안 생긴다. 큐의 동시 실행 수 = 서버 컴퓨터 칸 | 작업 큐는 launcher 가 있거나 `PC_USER_IDS` 가 있으면 넘긴다. launcher 가 없으면 `browser_*` 는 `use_pc` 뒤에만 보인다. PC 작업은 별도 큐 `pc-task` 에서 돌아 서버 칸을 쓰지 않는다 |
| `server/apps/worker/src/permission.ts` | 작업당 물음 5번, 대기 5개 | PC 카드는 따로 센다: 작업당 30번, 한 번에 한 장, 늘 job 을 내려놓고 기다린다 |
| `server/apps/worker/src/slots.ts` | 서버 컴퓨터 자리 | 서버에서 돌던 일이 `use_pc` 를 부르면 지금의 「내려놓고 이어 가기」(`resume`)로 컨테이너·job·자리를 놓고 `pc-task` 큐에 다시 넣는다. 지금의 재개는 답이 온 `permission_requests` 행이 있어야 돌므로, PC 로 옮기기·PC 기다림에서 이어 가는 재개 길을 새로 둔다. 도중에 도구를 바꿔 끼우지 않는다 |
| `server/apps/api/src/app.ts` | WebSocket `maxPayload` 64KB | 늘리지 않는다. 큰 결과는 HTTP 로 올린다(§13) |
| `server/packages/db/src/schema.ts` | | 표 추가(§14) |

새 코드의 자리: `server/packages/pc-protocol`(메시지 형식, 서명 바이트), `pc/agent`(TypeScript), `pc/extension`, `pc/install`(`pnpm-workspace.yaml` 에 더한다).

## 4. PC 프로그램

### 언어와 꼴

| 후보 | 크기 | 판단 |
|---|---|---|
| **TypeScript + 공식 Node 22 `node.exe`** (고름) | 압축 약 40MB 안팎(`node.exe` 만 87MB, Node 윈도우 zip 35MB, [배포본](https://nodejs.org/dist/latest-v22.x/)) | 브라우저 도구(`browser.ts`·`tools.ts`)를 다시 짜지 않는다. `node.exe` 는 Node 쪽이 서명한 파일이라 서명 없는 exe 를 만들지 않는다 |
| Node 단일 실행 파일([SEA](https://nodejs.org/docs/latest-v22.x/api/single-executable-applications.html)) | 비슷 | `playwright-core` 를 한 파일에 묶는 수고가 들고, 결과가 서명 없는 exe 가 된다 |
| .NET·Go·Rust | 작다 | 브라우저 조작을 처음부터 다시 짜고 서버와 판정·메시지 형식을 두 벌 갖는다 |

창 없는 백그라운드 프로세스 하나다(`node.exe` 는 콘솔 프로그램이라 그냥 띄우면 창이 남는다. 숨겨 띄우는 런처가 필요하다). 화면은 확장의 팝업(연결 상태·끊기)과 등록 때의 콘솔 창(코드)뿐이다. 트레이 아이콘은 만들지 않는다.

### 설치·시작·갱신·지우기

| 일 | 방법 |
|---|---|
| 받기 | 공개 저장소 GitHub Releases 의 zip 하나(`node.exe`, 프로그램, 확장 폴더, `install.cmd`, 해시 목록). 서버가 내려주지 않는다: 서버가 뚫리면 PC 의 방어까지 바뀐다 |
| 설치 | `install.cmd` → 끝에 등록 창. `%LOCALAPPDATA%\Pickle\` 에 복사, 서버 주소를 묻고, native host 를 `HKCU` 에 등록([문서](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)), 확장 폴더를 탐색기로 연다. 관리자 권한이 필요 없다 |
| 자동 시작 | `HKCU\...\Run`([문서](https://learn.microsoft.com/en-us/windows/win32/setupapi/run-and-runonce-registry-keys)). 로그인한 사용자 세션에서 돈다(윈도우 서비스 아님). `conhost.exe --headless` 로 띄워 창을 만들지 않는다(로그인 때 깜빡임이 없는지는 실제 윈도우에서 확인한다) |
| 갱신 | 자동으로 받지 않는다. 서버가 「이 버전부터 받는다」를 알리면 앱과 확장에 「PC 프로그램을 새로 받아 주세요」가 뜬다. 새 zip 의 `install.cmd` 가 열쇠·설정을 둔 채 덮어쓴다. 확장은 버전이 다르면 `chrome.runtime.reload()` 로 다시 읽는다 |
| 지우기 | 시작 메뉴의 「피클 지우기」: 프로세스 멈춤, `Run`·native host 등록 삭제, 확장에 `chrome.management.uninstallSelf()` 요청, 프로그램 폴더 삭제. 「피클」 폴더는 남긴다. 서버의 등록은 앱에서 끊는다 |
| 윈도우 경고 | 내려받은 `install.cmd` 에는 실행 경고가 뜬다. 서명 없는 파일은 [SmartScreen](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation) 에서 「실행」을 눌러야 한다. 「스마트 앱 컨트롤」이 켜진 PC 는 파일별 예외가 없어 설치가 막힐 수 있다(스크립트까지 막히는지 미확인). 안내 문서에 적는다 |

## 5. 등록·열쇠·끊기

PC 프로그램은 설치 마지막 단계와 시작 메뉴의 「피클 PC 등록」에서 Ed25519 열쇠 쌍과 16자(80비트) 코드를 만들어 창에 띄운다. 만료되면 그 창에서 새 코드를 만든다. 끊은 뒤 다시 등록할 때도 같은 길이다. **코드는 서버에 보내지 않는다.**

```mermaid
sequenceDiagram
  participant P as PC 프로그램
  participant S as 서버
  participant A as 앱
  P->>P: 열쇠 쌍, 코드 생성
  P->>S: 등록 대기(코드의 해시, PC 공개 열쇠, HMAC(코드, PC 열쇠))
  A->>S: 사용자가 넣은 코드의 해시
  S->>A: PC 공개 열쇠, HMAC("pc" 표지)
  A->>A: HMAC 확인
  A->>S: 폰 공개 열쇠, 사용자 id·표시 이름, 상한(서명), HMAC("phone" 표지)
  P->>S: 답을 기다림(2초마다 조회)
  S->>P: 그대로 전달
  P->>P: HMAC 확인 후 저장
```

| 항목 | 값 |
|---|---|
| 서버가 뚫린 채 등록하면 | 코드를 모르므로 가짜 폰 열쇠를 끼울 수 없다. 두 HMAC 은 표지("pc"·"phone")가 달라 되돌려 쓸 수 없다 |
| 열쇠 종류 | 폰: ECDSA P-256([Android Keystore](https://developer.android.com/privacy-and-security/keystore), 지금 `minSdk` 26). PC: Ed25519 |
| 연결된 계정 | 확장 팝업에 폰이 증명한 표시 이름을 보인다 |
| 코드 수명·시도 | 10분, 한 번 쓰면 끝, 계정당 10분에 5번 |
| 한도 | 계정당 PC 5대, 이름 1~20자(같은 이름 불가) |
| 접속 증명 | 접속 때마다 서버가 준 난수에 PC 열쇠로 서명 |
| PC 열쇠 보관 | `%LOCALAPPDATA%\Pickle` 의 사용자 전용 파일. 같은 사용자로 도는 다른 프로그램은 읽을 수 있다 |
| 앱에서 끊기 | 서버가 등록을 지우고 연결을 닫는다. PC 는 그 말을 받으면 저장한 열쇠를 지운다. 꺼져 있었으면 다음 접속이 거절된다 |
| PC 에서 끊기 | 확장 팝업·시작 메뉴. 서버 말 없이 PC 가 열쇠를 지운다. 서버를 못 믿게 됐을 때의 길 |
| 폰을 바꾸면 | 새 폰은 승인할 수 없다. PC 에서 다시 등록하면 옛 폰 열쇠를 버린다. 폰을 잃었으면 PC 에서 끊는다(그 전까지 PC 는 옛 열쇠를 믿는다) |

## 6. 브라우저

### 확장과 프로그램의 연결

| 후보 | 판단 |
|---|---|
| **native messaging** (고름) | 크롬이 `allowed_origins` 에 적힌 확장에만 host 를 띄워 준다. 여는 포트가 없어 웹페이지가 닿을 길이 없다 |
| 확장이 loopback WebSocket 에 접속 | 웹페이지·다른 프로그램이 같은 포트를 두드릴 수 있고 `Origin` 검사와 토큰에 기대게 된다 |

- 크롬은 host 를 새 프로세스로 띄운다. host 는 판정을 하지 않는 중계이고, named pipe 로 도는 PC 프로그램에 잇는다. pipe 는 설치 때 만든 난수 토큰을 먼저 보내야 열린다(named pipe 의 [기본 권한](https://learn.microsoft.com/en-us/windows/win32/ipc/named-pipe-security-and-access-rights)은 다른 계정의 읽기를 허용한다).
- host → 확장 메시지는 1MB, 반대는 64MiB 까지([문서](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)). 넘는 것은 나눠 보낸다.
- `connectNative` 연결이 있으면 확장의 service worker 가 살아 있다([수명](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)). PC 프로그램이 없으면 host 는 끝나지 않고 pipe 를 다시 두드린다. host 가 끝나면 확장이 바로 새로 띄우고, 띄우지 못하면 `chrome.alarms` 30초로 다시 붙는다.
- **같은 윈도우 계정으로 도는 악성 프로그램은 막지 못한다.** 그 프로그램은 이미 사용자의 파일과 크롬 프로필에 닿는다.

### `chrome.debugger` 로 지금 도구를 이어 쓸 수 있는가

이어 쓸 수 있다. Playwright 의 [공식 확장](https://github.com/microsoft/playwright/tree/main/packages/extension)이 같은 길이다: 확장이 `chrome.debugger`·`chrome.tabs` 위에 CDP 를 흉내 내고, Playwright 는 `connectOverCDP` 로 붙는다. PC 프로그램은 자기 프로세스 안에 `127.0.0.1` 임의 포트 중계를 열어 `BrowserSession` 을 붙인다. 중계는 경로에 넣은 난수 토큰이 없거나 `Origin` 헤더가 있으면 거절한다.

`chrome.debugger` 는 [일부 CDP 영역만](https://developer.chrome.com/docs/extensions/reference/api/debugger) 주고 브라우저 대상이 없다. `Browser.getVersion`·`Target.setAutoAttach`·`Target.getTargetInfo`·`Target.createTarget`·`Target.closeTarget` 은 PC 프로그램의 중계가 흉내 낸다(확장은 자기가 연 탭인지만 본다). `browser.ts` 의 새 탭 확인(`newCDPSession`)이 부르는 `Target.attachToBrowserTarget`·`Target.attachToTarget` 은 **피클 탭에 한해** 흉내 내고, `connectOverCDP` 가 보내는 `Browser.setDownloadBehavior` 는 빈 성공으로 답한다(내려받기 위치는 바뀌지 않는다). 다른 출처 프레임은 `Target.setAutoAttach` 를 프레임마다 다시 부른다(Chrome 125 이상).

| 도구·기능 | PC 에서 | 안 되면·대안 |
|---|---|---|
| `browser_open` | 됨. `http`·`https` 만. 집 안 주소와, 두 표시가 켜진 일의 새 사이트는 묻는다 | `file:`·`chrome:`·확장 화면·웹 스토어는 거절. 파일은 파일 도구로 |
| `browser_read`(접근성 트리, ref) | 됨 | 다른 출처 프레임 안도 읽고 누르고 적는다 |
| `browser_click`·`browser_type` | 됨 | 최소화한 창에서는 시간 초과가 난다. 확장이 피클 창을 되살린 뒤 입력한다 |
| `browser_screenshot` | 됨 | 뒤에 가려진 탭은 느려지거나 멈춘다. 확장이 피클 창 안에서 그 탭을 올린 뒤 찍는다. 다른 창이 피클 창을 덮은 것은 상관없다 |
| `file_write` | 브라우저와 무관. 「피클」 폴더에 쓴다 | |
| 내려받기 | `Browser.setDownloadBehavior` 가 실제로는 먹지 않는다 | 크롬의 다운로드 폴더에 받아진다. 그 파일은 「인터넷에서 받음」 표시가 있어 읽으면 오염 |
| 금고 입력(`BrowserVault`) | 하지 않는다 | §11 |
| 화면 넘기기(`BrowserTakeover`) | 하지 않는다 | §11 |
| 컨테이너 보호(`guard.ts`) | 쓰지 않는다 | 사이트는 연다(결정 4, 묻는 둘은 아래). `blocked` 판정 자리를 사이트별 차단 목록의 자리로 남긴다 |

### 피클이 연 탭만

- 확장은 `chrome.tabs.create` 로 만든 탭과, 그 탭이 링크·`window.open` 으로 연 탭(`webNavigation.onCreatedNavigationTarget`. `tabs.onCreated` 의 `openerTabId` 는 쓰지 않는다)에만 붙는다. 탭은 사용자의 창이 아닌 피클 창에 열고, 탭 묶음 「피클」에 넣는다. 사용자가 묶음에 끌어다 넣은 탭은 붙지 않는다.
- 중계가 받는 CDP 명령은 허용 목록이다. 쿠키·저장소·권한을 읽거나 바꾸는 명령(`Network.getCookies`, `Network.getAllCookies`, `Storage.*`, `Browser.grantPermissions`, 피클 탭이 아닌 대상의 `Target.attachToTarget` 등)은 거절한다.
- 서버는 CDP 를 보내지 못한다. 서버가 보내는 것은 `browser_*` 도구 호출뿐이다.

### 열 때 묻는 주소

피클 탭의 문서 요청(주 화면과 프레임)은 `browser_open`, 클릭, 입력 뒤 보내기, 넘겨짚기 가운데 어느 길이든 보내기 전에 PC 프로그램이 멈춰 세워 본다(CDP [`Fetch`](https://chromedevtools.github.io/devtools-protocol/tot/Fetch/)). 넘겨짚기는 단계마다 다시 본다.

- `chrome.debugger` 의 `Fetch` 는 링크·스크립트 이동·폼 보내기·같은 프로세스와 다른 출처의 프레임 이동·리다이렉트의 다음 단계를 보내기 전에 멈춘다.
- **새 탭·팝업의 첫 요청은 디버거가 붙기 전에 나간다.** 확장이 [`declarativeNetRequest`](https://developer.chrome.com/docs/extensions/reference/api/declarativeNetRequest) 세션 규칙으로 피클 탭의 호스트가 새로 연 탭의 집 안 꼴 주소를 막아 두고, PC 프로그램이 허락하면 다시 연다. 이름을 풀어야 아는 주소의 새 탭 첫 요청은 이 규칙에 걸리지 않는다.

| 묻는 때 | 뜻 |
|---|---|
| 집 안 주소 | `localhost`·`*.localhost`·`*.local`·점 없는 이름, `127.0.0.0/8`·`0.0.0.0`·`::1`·`::`, `10.0.0.0/8`·`172.16.0.0/12`·`192.168.0.0/16`·`169.254.0.0/16`·[RFC 6598](https://www.rfc-editor.org/rfc/rfc6598) 공유 대역, `fc00::/7`·`fe80::/10`, IPv4 를 품은 IPv6. 표준 URL 해석기로 정리한 뒤 본다 |
| 이름이 집 안 주소로 풀림 | 보내기 전에 PC 가 이름을 풀어 하나라도 집 안 주소면 묻는다. 응답이 오면 실제 접속 주소도 보고, 집 안 주소면 화면에 넣기 전에 막고 묻는다(접속한 포트가 주소의 포트와 다르면 프록시를 거친 것이라 이름 풀이만 본다) |
| 새 사이트 | 「오염」과 「PC 파일 읽음」이 둘 다 켜진 일에서, 그 뒤로 허락받지 않은 사이트(스킴·호스트·포트). 앞서 열었던 사이트도 한 번은 묻는다 |

- 승인은 그 일·그 사이트에 한해 PC 가 기억한다. 카드에는 주소 전체를 보인다.
- 클릭·보내기·넘겨짚기에서 걸리면 그 요청은 취소하고, 승인 뒤 PC 가 그 주소를 연다. 폼 보내기는 다시 보내지 않고 모델이 다시 한다.
- 사용자가 「직접 하기」 중일 때는 멈춰 세우지 않는다(로그인은 여러 사이트를 오간다). 직접 하기는 다음 브라우저 도구가 오면 끝난 것으로 본다.
- 안쪽 프레임의 집 안 주소는 묻지 않고 막는다. 승인해 열면 주 화면이 그 주소로 바뀌기 때문이다.
- 문서가 아닌 요청(이미지·스크립트·`fetch`)은 보지 않는다. 열려 있는 화면에 적는 것도 묻지 않는다.

### 설치·ID·경고·꺼진 크롬

| 항목 | 내용 |
|---|---|
| 설치 | `chrome://extensions` → 개발자 모드 → 압축해제된 폴더를 끌어다 놓기. 폴더는 설치 위치에 고정한다(옮기면 확장이 깨진다) |
| `--load-extension` | 정식 크롬은 137부터 [받지 않는다](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ). 설치를 자동으로 할 길이 없다 |
| 원격 디버깅 포트 | 136부터 기본 프로필에서는 [무시된다](https://developer.chrome.com/blog/remote-debugging-port). 확장이 필요한 까닭 |
| 다른 확장의 프레임 | 비밀번호 관리자처럼 다른 확장이 페이지에 자기 프레임을 넣으면 크롬이 디버거를 떼고 명령을 모두 거절한다. 확장이 **피클 탭에서만** 그 프레임을 떼고 다시 붙는다. 피클 탭에서는 그 확장의 페이지 안 화면이 보이지 않고, 떼이는 순간의 명령 하나는 실패할 수 있다 |
| 압축해제 확장 확인 | 윈도우 러너의 정식 크롬은 디버깅 pipe 의 `Extensions.loadUnpacked`, 시험용 크롬은 `--load-extension` 으로 올렸다. 끌어다 놓기와 도구 동작은 같다고 보지만, 개발자 모드 경고와 알림 띠의 「취소」는 러너에서 확인할 수 없다 |
| 확장 ID | `manifest.json` 의 [`key`](https://developer.chrome.com/docs/extensions/reference/manifest/key) 에 공개 열쇠를 넣어 고정한다. native host 의 `allowed_origins` 가 이 ID 다. 직접 만든 열쇠 쌍의 공개 열쇠로 된다 |
| 디버깅 알림 띠 | 붙어 있는 동안 모든 창에 띠가 뜬다([문서](https://developer.chrome.com/docs/extensions/reference/api/debugger)). 사용자가 「취소」를 누르면 「PC 에서 멈췄어요」로 일을 멈춘다. 띠를 숨기지 않는다 |
| 개발자 모드 | 끄면 압축해제 확장이 꺼질 수 있고, 시작할 때 경고 창이 뜨는지는 크롬 버전에 따라 다를 수 있다(미확인). 안내에 「끄지 마세요」 |
| 크롬이 꺼진 때 | PC 프로그램이 크롬을 평소처럼 연다(확장을 넣은 프로필). 창 없이(`--no-startup-window`) 띄우면 윈도우에서는 확장이 붙지 않는다. 20초 안에 확장이 붙지 않으면 「크롬과 피클 확장을 확인해 주세요」. 파일·명령 일은 크롬 없이 된다 |
| 회사 정책 | 정책이 개발자 모드나 `debugger` 를 막으면 브라우저 일은 못 한다 |

## 7. PC 에 시키는 도구

PC 를 고른 작업에만 보인다.

| 도구 | 하는 일 | 한도 |
|---|---|---|
| `use_pc(name?, reason)` | 이 일을 PC 에서 한다(채팅 차례와 서버 작업에도 보인다) | |
| `pc_list(path)` | 폴더 목록 | 500줄 |
| `pc_read(path, offset?)` | 글 파일 읽기 | 파일 10MB, 모델에는 20,000자 |
| `pc_search(path, name?, text?)` | 이름·내용 찾기 | 200건, 60초 |
| `pc_info(kind)` | 도는 프로그램·설치된 프로그램·디스크·시스템 | |
| `pc_write(path, content, append?)`·`file_write` | 파일 쓰기 | 1,000,000바이트(지금 `MAX_FILE_BYTES`) |
| `pc_delete(path)` | 휴지통 없이 지우기 | 파일 하나 또는 빈 폴더 |
| `pc_send_file(path)` | 보관함으로 보내기(아래) | 10MB, 일마다 10개 |
| `pc_run(command, explain, cwd?, timeout?)` | PowerShell 실행(프로그램 열기 포함) | 명령 4,000자, `explain` 200자, 기본 120초·최대 600초 |
| `browser_*` | §6 | 지금과 같음 |

지금 보관함은 `.md` 만 저장하고(`worker/src/artifacts.ts`) 뷰어도 markdown 으로 그린다(`api/src/routes/artifacts.ts`). `pc_send_file` 을 위해 형식 그대로 저장·내려받기 API 와, 앱의 파일 화면(이름·크기·「저장」·「공유」, 그리지 않음)을 더한다.

다른 사용자의 부탁 작업(피클끼리)에는 PC 도구를 주지 않는다. PC 작업의 시스템 프롬프트는 명령·파일에 `ask_permission` 을 부르지 말라고 한다(카드는 PC 가 정한다. 주문·보내기만 지금대로). 잘못된 입력은 실행하지 않고 까닭을 돌려준다.

## 8. 허락

### 어디서 지키나

| 후보 | 서버가 뚫리면 | 판단 |
|---|---|---|
| 서버만 판정 | PC 가 다 열린다 | 버림 |
| PC 에서 규칙만 다시 판정(물음은 서버 카드) | 「허락받았다」를 서버가 지어낸다 | 버림 |
| PC 앞에서 창으로 묻기 | 막힌다 | 폰에서 시키는 쓰임이 사라진다 |
| **PC 가 판정하고, 물어야 하는 것은 폰 서명이 있어야 실행** (고름) | 명령 승인을 지어내지 못한다 | 판정 코드가 한 곳(PC)이다 |

```mermaid
sequenceDiagram
  participant W as worker
  participant P as PC 프로그램
  participant A as 앱
  W->>P: 요청(작업, 순번, 도구, 입력, 오염, 원하는 수준)
  alt 바로
    P->>W: 결과(+오염 여부)
  else 막음
    P->>W: 거절과 까닭
  else 물음
    P->>W: 물음(정리한 명령, 폴더, 까닭, 난수)
    W->>A: PC 명령 카드
    A->>A: 「실행」 → 화면에 보인 값을 앱이 직접 직렬화해 서명
    A->>W: 서명
    W->>P: 요청 + 서명
    P->>W: 확인 후 결과
  end
```

서명에 담는 것: PC id, 작업 id, 순번, 도구, 입력 전체의 해시, 작업 폴더, PC 가 준 난수, 만료(10분). 해시는 앱이 받은 입력 전체에서 스스로 계산하며 서버가 준 해시를 쓰지 않는다.

PC 명령 카드는 서버가 주는 번들(`pc-command@1` 같은 UI 번들)이 아니라 **앱에 든 고정 화면**이다(금고 카드와 같은 까닭, [03 금고](03-vault.md)). 서버는 값만 보낸다. 파일 쓰기 승인은 내용 전체를 펼쳐 볼 수 있고, 100,000자를 넘는 쓰기는 승인 대상이면 거절한다.

- 되풀이: PC 는 쓴 난수를 만료까지 기억하고 자기가 주지 않은 난수는 거절한다. 다른 PC·다른 명령에는 서명이 맞지 않는다.
- 수준: PC 가 쓰는 수준 = `min(폰이 서명한 상한, PC 고정 상한, 서버가 말한 수준)`. 상한은 폰이 서명해 준 값(번호가 커지는 것만 받고, 30일이 지나면 「매번」으로 돌아감)이고, 등록 때 기본은 「매번」이다. 자율 수준은 설정 화면뿐 아니라 채팅으로도 바뀐다(`worker/src/settings.ts`). 앱은 서명해 둔 상한과 지금 수준이 다르면, 낮추는 것은 바로 서명하고 올리는 것은 「PC 에도 적용」 확인을 받아 서명한다. 만료 7일 전부터 앱을 열 때 같은 수준을 다시 서명한다. 확장 팝업에 지금 상한을 보이고 거기서 낮출 수 있다. PC 에서 낮춘 값은 따로 저장한 「PC 고정 상한」이라 폰의 서명으로 올라가지 않고, PC 에서만 푼다. 전화에서 온 일의 낮춤(`strictAutonomy`)은 서버가 말한 수준으로 들어간다.
- 오염: PC 는 서버가 말한 오염과 자기가 본 오염 가운데 하나라도 켜지면 켠다(§10). PC 의 모든 응답은 `tainted` 를 싣고, worker 는 켜진 것을 `tasks.tainted` 에 저장한다. 그래야 말풍선·예약·다른 PC 로 넘어간다.
- 카드의 승인은 버튼만이다. 채팅의 「응」(`gate.ts`)으로는 승인되지 않는다.
- **승인 대상은 가리지 않는다.** 카드에는 실행할 입력 그대로를 보낸다(가린 글에는 서명이 맞지 않고, 사용자가 원문이 아닌 것을 승인하게 된다). 가리기는 모델에 가는 출력, 명령 기록, 로그에만 한다. 대기 중인 요청 행의 원문은 답이 오면 가린 것으로 바꾼다.
- 카드의 PC 이름은 서버가 준 글이 아니라, 앱이 등록 때 저장한 「PC id → 이름·PC 공개 열쇠」에서 그린다. 앱이 모르는 PC id 는 승인할 수 없다.
- 카드는 PC 가 돌려준 명령 원문을 그대로, 접지 않고, 제어 문자·방향 바꿈 문자를 `‮` 꼴로 드러내 보인다. 「피클의 설명」은 원문과 따로 표시한다. 설명은 모델이 쓴 글이라 틀릴 수 있고, 서명은 원문에만 한다.

### 서버가 뚫렸을 때 PC 가 지키는 것과 못 지키는 것

| 지킨다 | 못 지킨다 |
|---|---|
| 물어야 하는 명령·파일 변경은 폰 없이는 안 된다 | 「바로」인 것(「피클」 폴더의 보통 파일, 상한이 허락하는 읽기·명령)은 시킬 수 있다 |
| 비밀 폴더를 파일 도구로 읽지 못한다. §6 의 묻는 주소와 「피클」 폴더의 실행 파일은 폰 없이 열거나 만들지 못한다 | 피클 탭에서 사용자의 로그인으로 웹을 조작할 수 있다. 주문·보내기 카드는 모델과 서버가 띄우는 것이라 PC 가 강제하지 못한다 |
| 상한을 올리지 못한다. 등록 때 가짜 폰 열쇠를 끼우지 못한다. 낮춘 상한을 감춰도 30일 뒤 「매번」이 된다 | 오염이 서버에만 있는 것(메일)을 「깨끗하다」고 말할 수 있다 |

### 판정 표

| 요청 | 매번(`ask_always`) | 되돌리기 힘든 일만(`ask_irreversible`) | 필요할 때만(`ask_when_needed`) | 오염 뒤 |
|---|---|---|---|---|
| 「피클」 폴더 안 읽기, 보통 파일 쓰기 | 바로 | 바로 | 바로 | 바로 |
| 「피클」 폴더의 실행·설정 파일 만들기·덮어쓰기·덧붙이기 | 물음 | 물음 | 물음 | 물음 |
| 밖 읽기(`pc_list`·`pc_read`·`pc_search`·`pc_info`·`pc_send_file`) | 물음 | 바로 | 바로 | 물음 |
| 밖에 새 보통 파일 만들기 | 물음 | 물음 | 바로 | 물음 |
| 밖에 새 실행·설정 파일 만들기 | 물음 | 물음 | 물음 | 물음 |
| 밖의 덮어쓰기·덧붙이기, 지우기(`pc_delete` 는 「피클」 폴더 안도) | 물음 | 물음 | 물음 | 물음 |
| `pc_run` | 물음 | 물음 | 아래 분류 | 물음 |
| 비밀 폴더, PC 프로그램 폴더, 네트워크 경로 | 막음 | 막음 | 막음 | 막음 |
| `browser_*` | 바로(주문·결제·올리기·보내기는 지금의 `ask_permission`) | 같음 | 같음 | 같음 |
| 집 안 주소 열기(§6) | 물음 | 물음 | 물음 | 물음 |
| 「PC 파일 읽음」인 일의 새 사이트 열기(§6) | 오염 전에는 바로 | 오염 전에는 바로 | 오염 전에는 바로 | 물음 |

- 되돌리기 힘든 일만 = 결정 3의 「중간」. 「정해 둔 읽기 명령」은 `pc_list`·`pc_read`·`pc_search`·`pc_info` 다. **shell 은 읽기처럼 보여도 묻는다.**
- 실행·설정 파일: 실행 확장자(`.ps1`·`.psm1`·`.bat`·`.cmd`·`.exe`·`.com`·`.scr`·`.msi`·`.dll`·`.vbs`·`.js`·`.wsf`·`.hta`·`.py`·`.lnk`·`.reg` 등), 점으로 시작하는 이름, PowerShell 프로필·모듈 폴더, `.git` 안, 시작 프로그램 폴더. 덧붙이기도 프로필 한 줄로 코드가 되므로 덮어쓰기와 같이 친다. 이름 바꾸기·옮기기·복사의 새 이름이 여기 들거나 압축을 풀어 생기는 것도 만들기다(「피클」 폴더 안 포함).
- `pc_send_file` 은 파일이 PC 밖으로 나가지만 가는 곳이 사용자의 보관함뿐이라 읽기로 친다.

### 읽기와 위험을 가르는 법

| 후보 | 판단 |
|---|---|
| 글자 무늬로 가르기 | 별칭, 파이프, 하위 식, 인용으로 빠져나간다. 버림 |
| **정해진 읽기 도구를 따로 두기** (중간 수준에 고름) | shell 을 해석할 일이 없다 |
| **PowerShell 구문 나무**(최고 수준에 고름) | [`Parser.ParseInput`](https://learn.microsoft.com/en-us/dotnet/api/system.management.automation.language.parser.parseinput) 은 실행하지 않고 나무를 만든다. 실행할 바로 그 `powershell.exe`(`-NoProfile`)에서 가른다. 명령을 풀다가 모듈 코드가 돌지 않게 [모듈 자동 로드](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_modules?view=powershell-5.1)를 끄고(`$PSModuleAutoLoadingPreference='None'`), `PSModulePath` 를 시스템 폴더로 좁히고, 분류표에 적은 시스템 모듈만 미리 올린다. 바로 하는 명령은 실행도 같은 설정, 허락받은 명령은 시스템 모듈 폴더 안에서만 자동 로드한다. 입출력은 UTF-8 |

최고 수준에서 `pc_run` 이 바로 도는 것은 **아래를 모두 지킬 때뿐**이다. 하나라도 어긋나거나 못 가르면 묻는다.

| 조건 | 어긋나는 예 |
|---|---|
| 구문 오류가 없다 | |
| 모든 명령 이름이 글자 그대로이고, 분류표에서 「읽기·만들기」다 | `& $x`, 분류표에 없는 exe·스크립트 |
| 삭제(덮어쓰기·덧붙이기 포함)·설치·설정·관리자 분류가 없다. 새로 만드는 것(이름 바꾸기·옮기기·복사의 새 이름 포함, 「피클」 폴더 안 포함)은 실행·설정 파일이 아니다. 폴더째 옮기기·복사, 압축 풀기는 안에 든 것을 알 수 없어 묻는다 | `Remove-Item`, `Rename-Item a.txt a.ps1`, `Expand-Archive`, `Set-Content`·`>` (있는 파일), `Add-Content`, `winget`, `Set-ItemProperty`, `reg`, `schtasks`, `-Verb RunAs` |
| 다른 해석기·문자열 실행이 없다 | `Invoke-Expression`, `-EncodedCommand`, `cmd /c`, `python x.py`, `npm run` |
| 멤버 호출·형식 호출이 없다 | `.Delete()`, `[IO.File]::...` |
| `cwd` 와 모든 경로 인자가 글자 그대로이고(변수·하위 식·와일드카드 없음), 파일 도구와 같은 해석기(§9)로 풀어 판정 표를 통과한다. `cwd` 기준 상대 경로와 `~` 도 편 뒤에 본다 | `$env:APPDATA\..`, `cwd` 가 사용자 폴더인 `gc .ssh\id_rsa` |
| `Env:`·`HKLM:` 같은 드라이브, 클립보드, 자격 증명에 닿지 않는다 | `gci env:`, `cmdkey` |
| 비밀 폴더를 품은 곳을 거슬러 훑지 않는다 | 사용자 폴더 전체의 `-Recurse` |

- 최고 수준에서 바로 도는 명령 가운데 **파일 내용을 읽는 것은 파이프 입력을 받지 않고 글자 그대로의 파일 경로만** 받는다. `gci ~ -File | gc` 처럼 목록이 내용 읽기로 이어지면 묻는다.
- 이름은 실제 전체 경로(또는 시스템 모듈)로 풀어 분류표에 적은 위치와 같을 때만 바로 하고, 그 전체 경로로 실행한다. 작업 폴더의 같은 이름 `.cmd`·`.exe` 가 먼저 잡히지 않는다.
- `git`·`npm` 처럼 저장소·폴더의 설정 파일로 다른 프로그램을 실행시킬 수 있는 것은 표에 넣지 않는다(묻는다).
- 분류표는 `pc/agent` 의 데이터 파일 하나다. 바로 여는 프로그램은 표에 이름으로 적은 것(메모장·계산기·그림판, 폴더를 여는 탐색기)뿐이다. 나머지 프로그램 열기는 묻는다(시작 메뉴에는 제거 프로그램도 있다).
- 분류표에 없는 것은 묻는다. 그래서 최고 수준의 「대부분 바로」는 표에 든 일상 명령까지다. 모르는 프로그램이 무엇을 지우고 설치하는지는 가를 수 없다.
- 읽기처럼 보이는 것도 바깥으로 요청을 보내면(`Invoke-WebRequest`, `curl`) 분류표에서 뺀다(묻는다).

### 관리자 권한

PC 프로그램은 관리자 권한 없이 돌고 스스로 올리지 않는다. 관리자 권한을 요청하는 명령은 카드 승인 뒤에도 PC 화면에 UAC 창이 뜨고, PC 앞의 사람이 눌러야 한다. 올라간 프로세스의 출력은 받지 못하고 끝난 코드만 받는다.

## 9. 파일 경로와 비밀

「피클」 폴더는 `%USERPROFILE%\피클` 이다(클라우드 동기화 폴더 밖). 파일 도구는 경로를 아래 순서로 본다.

| 빠져나가는 길 | 막는 법 |
|---|---|
| `..`, 상대 경로 | 절대 경로로 편 뒤 판정 |
| 심볼릭 링크·정션 | 실제 경로(`fs.realpath.native`)로 푼다. 없는 파일은 있는 윗 폴더까지 풀고 남은 이름을 검사 |
| 하드 링크 | 링크 수가 2 이상인 파일은 「피클」 폴더 안으로 치지 않고 묻는다 |
| 대소문자, 8.3 짧은 이름 | 실제 경로로 푼 뒤 대소문자 없이 비교 |
| 장치 이름(`CON`, `NUL`, `COM1`…), 끝의 점·공백, `파일:스트림` | 거절([이름 규칙](https://learn.microsoft.com/en-us/windows/win32/fileio/naming-a-file)) |
| `\\?\`, `\\.\`, `\\서버\공유`, 매핑한 네트워크 드라이브 | 막음(접속만으로 자격 증명이 나갈 수 있다) |
| 검사와 열기 사이에 링크 바꿔치기 | 연 핸들의 파일 id(`fstat`)를 검사한 경로의 것과 비교한다. **같은 계정의 다른 프로세스가 노리면 완전히 막지 못한다** |

늘 막는 곳: `%USERPROFILE%` 의 `.ssh`·`.gnupg`·`.aws`·`.azure`·`.kube`·`.docker`·`.config`·`.m2`, `AppData` 전체(브라우저 프로필·저장된 비밀번호·PC 프로그램이 여기 있다), 이름이 `*.pem`·`*.pfx`·`*.p12`·`*.key`·`*.ppk`·`*.kdbx`·`id_rsa*`·`id_ed25519*`·`.env*`·`.git-credentials`·`.npmrc`·`.netrc`·`_netrc`·`.pypirc` 인 파일(「피클」 폴더 안 포함).

**shell 에서는 이 막기가 완전하지 않다.**

| 막는 것 | 허락(사람)에 기대는 것 |
|---|---|
| 명령에 글자 그대로 적힌 비밀 경로 | 변수·환경 변수·문자열 이어 붙이기로 만든 경로 |
| 최고 수준에서 바로 도는 명령이 비밀 폴더를 훑는 것(분류 조건) | 승인한 스크립트·프로그램이 안에서 읽는 것 |
| 출력 속 개인 열쇠 머리말·토큰 꼴·카드 번호 가리기 | 꼴이 없는 비밀(그냥 적어 둔 비밀번호) |

승인한 명령은 사용자가 할 수 있는 것을 다 할 수 있다. PC 프로그램의 폴더를 바꾸는 것도 포함한다.

## 10. 오염

| 켜지는 때 | 비고 |
|---|---|
| 모든 `browser_*` 결과(여는 것·적는 것도 페이지 제목이 온다), `look_up`, 메일·일정 읽기 | 채팅 차례에서 읽은 것도 |
| 「인터넷에서 받음」 표시(`Zone.Identifier`)가 있는 파일 읽기 | `pc_search` 의 내용 결과도 파일마다 본다 |
| PC 의 「오염 기록」에 있는 파일 읽기 | 오염된 일이 쓴 파일의 경로·해시를 PC 가 남긴다 |
| `pc_run` 실행 | 예외: 모든 명령이 분류표에서 「바깥 글이 안 나옴」(목록·정보·파일 다루기)이거나, 내용을 읽는 파일이 모두 글자 그대로의 경로이고 위 두 검사를 통과할 때. `Get-Content Downloads\…` 처럼 표시 있는 파일이면 켠다 |

| 넘어가는 자리 | 규칙 |
|---|---|
| 같은 일의 이어지는 차례·허락 대기 뒤 재개 | `resume.flags` 와 `tasks.tainted` 에 남아 그대로 |
| 새 일: 오염된 일이 만든 예약·후속 일 | 만든 쪽의 표시를 `schedules.tainted` 에 남겨 물려받는다 |
| 새 일: 채팅에서 넘긴 일 | 말풍선에 `tainted` 표시를 저장한다(오염된 일의 말, 채팅 차례가 `look_up`·메일·일정을 읽고 한 말). 넘기는 차례가 읽었거나 모델에 실린 이력(최근 30개)에 표시 있는 말풍선이 있으면 `handoff` 에 실어 켠 채 시작 |
| 적어 둔 글 다시 읽기 | 오염된 일이 쓴 보관함 문서·기억·규칙에는 표시를 남기고, 읽으면 켠다. PC 파일은 위 「오염 기록」 |
| 서버 ↔ PC, PC → 다른 PC | 작업 행에 있으므로 그대로. 다른 PC 의 오염 기록은 그 PC 에 없으니 파일을 옮길 때 서버가 표시를 함께 보낸다 |

- 끊긴 곳: 사용자가 오염된 파일을 직접 옮기거나 이름을 바꾸면 기록에서 빠진다. 「인터넷에서 받음」 표시가 없는 바깥 파일(메신저, USB)은 모른다.
- 「PC 파일 읽음」은 오염과 같은 자리(재개, 예약·후속 일, 말풍선과 넘김, 적어 둔 글)로 함께 넘긴다.
- 둘 다 켜지면 새 사이트를 열 때 묻는다(§6). 「피클」 폴더의 보통 파일 읽기·쓰기는 오염 뒤에도 묻지 않는다.
- 남는 한계: PC 파일을 읽지 않은 일에서는 주소 열기를 묻지 않는다.

## 11. 금고와 직접 하기

| 항목 | 결정 |
|---|---|
| 금고 | **이번 조각에서 PC 에는 넣지 않는다.** 넣으려면 값이 `vault-node` → worker → PC 프로그램 → 확장 → 사용자의 크롬으로 지나가, 서버 밖의 두 곳과 사용자의 프로필에 평문이 닿는다. 사용자의 크롬에는 이미 비밀번호 관리자가 있다. PC 작업에는 `vault_*` 도구를 주지 않는다 |
| 직접 하기 | 화면 중계를 하지 않는다. `request_takeover` 는 「PC 에서 직접 해 주세요」 카드(사이트 이름, 「다 했어요」·「그만두기」)가 되고 피클 창을 앞으로 올린다. PC 앞에 없으면 그 일은 기다리거나, 사용자가 「서버에서 해」라고 다시 시킨다 |

## 12. 어디서 할지

```mermaid
flowchart TD
  a[작업] --> b{PC 가 필요한가<br>또는 PC 에서 하라고 했나}
  b -->|아니다| s[서버]
  b -->|그렇다| n{말에 PC 이름}
  n -->|있다| t[그 PC]
  n -->|없다| c{켜진 PC}
  c -->|1대| t
  c -->|여러 대| ask[PC 고르기 카드 한 번]
  c -->|0대, 등록 1대| t
  c -->|0대, 여러 대| ask
  c -->|등록 없음| reg[PC 를 추가해 주세요]
  ask --> t
  t --> on{켜져 있나}
  on -->|예| run[실행]
  on -->|아니오| wait[알리고 기다림] --> run
```

- 「필요한가」는 모델이 `use_pc` 를 부르는 것으로 정한다. 고르는 순서는 서버 코드다. 「다운로드에서 영수증 찾아 줘」는 채팅 차례의 `use_pc` → `handOff` → `pc-task` 큐다.
- 한번 고른 PC 는 그 일 동안 바꾸지 않는다. 사용자가 말하면 바꾼다.
- 기다림은 job 을 내려놓아 서버 자리도 `pc-task` 동시 실행 수도 잡지 않는다. 24시간이 지나면 못 한 일로 끝낸다. 카드에 「그만두기」가 있다.
- PC 한 대는 한 번에 한 일만 받는다. 다른 일은 순서를 기다린다. 읽기 전용 동시 실행은 두지 않는다.
- 예약한 작업도 같다. PC 가 꺼져 있으면 같은 예약의 다음 차례는 쌓지 않고 건너뛴다.

## 13. 실행·멈춤·끊김

| 항목 | 규칙 |
|---|---|
| 중복 막기 | PC 는 `(작업 id, 순번, 입력 해시)` 마다 「시작·끝·결과」를 디스크에 적는다(같은 순번에 다른 입력이 오면 거절). 끝난 것이 다시 오면 저장한 결과, 도는 것이면 기다림, 시작만 있고 프로세스가 없으면 「결과를 모름」. 다시 실행하지 않는다 |
| 시간 | 기본 120초, 최대 600초. 넘으면 프로세스 나무를 끝낸다(`taskkill /T /F`). 떨어져 나간 자식은 남을 수 있다. worker 의 멈춤 감시(`DEFAULT_STALL_MS`)는 PC 요청의 마감을 따른다. 기다리는 동안 `tasks.heartbeatAt` 을 계속 갱신한다(`recovery.ts` 의 `STALE_TASK_MS` 10분보다 긴 대기가 있다) |
| 출력 | PC 에서 1MB 까지 받고 모델에는 앞뒤 20,000자. 잘렸다고 알린다. 입력을 묻는 프로그램은 표준 입력이 닫혀 있어 실패하거나 시간 초과 |
| 멈추기 | 앱의 멈추기 → 서버 → PC 가 프로세스 나무를 끝냄. PC 에서도 확장 팝업의 「지금 멈추기」. 이미 일어난 일은 되돌리지 않는다 |
| 끊김 | 도는 명령은 PC 에서 계속 돌고 결과는 저장해 다시 붙을 때 보낸다. 서버는 2분 기다린 뒤 PC 기다림으로 바꾼다. 카드의 서명은 10분이 지나면 새로 묻는다 |
| 절전 | 막지 않는다. 잠든 동안 「꺼짐」이다. 깨어났을 때 마감이 지난 명령은 끝내고 「중간에 멈췄어요」 |
| PC 재시작 | 자동 시작 뒤 접속한다. 돌던 것은 「결과를 모름」. 로그인 전에는 꺼짐 |
| 큰 결과 | 32KB 를 넘는 모든 결과(화면·파일·접근성 트리·명령 출력)는 WebSocket 이 아니라 요청마다 한 번 쓰는 HTTP 올리기. 지금 WebSocket 한도 64KB 는 한글 20,000자보다 작다 |
| 환경 | 명령에는 PC 프로그램의 토큰·설정을 물려주지 않는다. 작업 폴더 기본은 「피클」 폴더 |

## 14. 저장·API·기록

| 표 | 내용 |
|---|---|
| `pcs` | 사용자, 이름, PC 공개 열쇠, 상한 서명, 프로그램 버전, 마지막 접속, 끊은 때 |
| `pc_pairings` | 코드 해시, 열쇠, HMAC, 만료 |
| `pc_commands` | 사용자, PC, 작업, 순번, 도구, 명령·경로·주소(가림), 결과(바로·승인·거절·막음·실패), 끝난 코드, 시각 |
| `tasks.tainted`, `tasks.pc_id`, `tasks.pc_read`, `schedules.tainted`, `schedules.pc_read` | |

| API | 쓰는 쪽 |
|---|---|
| `GET /v1/pcs`, `PATCH`·`DELETE /v1/pcs/{id}` | 앱 |
| `POST /v1/pcs/pair/lookup`, `/v1/pcs/pair/confirm` | 앱 |
| `GET /v1/pcs/{id}/commands` | 앱 |
| `POST /v1/pc/pair`·`GET /v1/pc/pair/{id}`(로그인 없음, 분당 제한, PC 열쇠 서명), `GET /v1/pc/ws`, `POST /v1/pc/uploads/{id}` | PC 프로그램 |

- 이벤트: `schema/events.v1.schema.json` 에 `pc.status`. 카드 번들 `pc-command@1`, `pc-pick@1`, `pc-wait@1`, `pc-takeover@1`.
- API 와 worker 는 Redis 로 요청·답을 주고받는다. API 를 여러 개로 늘리는 것은 다루지 않는다.
- 보관: `pc_commands` 30일. 명령 출력은 따로 쌓지 않고 지금의 작업 기록(`task_steps`)과 같은 보관을 따른다. PC 의 실행 기록은 7일, 오염 기록은 90일.
- 로그에 명령 원문·파일 내용·경로를 찍지 않는다(id·도구·결과만).
- 가리기: PC 가 출력을 보내기 전에 `redact.ts` 와 §9 의 꼴로 가리고 서버가 한 번 더 가린다. 승인 대상 입력은 §8 대로 가리지 않는다.
- 읽은 PC 파일 내용은 모델 제공자에게 간다. 등록 화면에 한 번 알린다.

## 15. 앱

| 화면 | 내용 | 부품(`docs/design/system.md`) |
|---|---|---|
| 나의 피클 > 내 PC | 목록(이름, 켜짐·마지막 접속) | `ListRow`+`Chevron`, `AddButton`, `EmptyView` |
| PC 추가 | 코드 칸, 이름 칸, 파일이 모델에 간다는 한 줄 | `ScreenHeader`, `PickleField`, `BottomDock`+`PickleButton` |
| PC 상세 | 이름 고치기, 명령 기록, 끊기 | `SectionTitle`, `ListRow`, `ResultLine`, `PickleButton(TextDanger)`+`PickleConfirmDialog(danger)` |
| PC 명령 카드(앱 고정 화면) | PC 이름·폴더, 까닭(삭제·설치·설정·관리자·바깥 글을 읽음·실행 파일·이 PC 나 집 안 주소·파일을 읽은 뒤 새 사이트·가를 수 없음), 명령·주소 원문(고정폭), 피클의 설명 | `StatusCard(Ask)`, `QuoteBlock`(원문), `DecisionButtons(「실행」,「하지 않기」)` |
| PC 고르기 카드 | 켜진 PC 먼저 | `StatusCard(Ask)`, `ListRow` |
| 꺼짐 안내 | 「거실 PC 가 꺼져 있어요. 켜면 이어서 할게요」, 「그만두기」 | `StatusCard(Waiting)` |
| 도는 중 | 「거실 PC 에서 실행하는 중」, 「멈추기」 | `StatusCard(Running)` |

원문을 보이는 고정폭 글꼴 부품은 지금 없다. 디자인 시스템에 `CodeBlock` 하나를 더한다(길면 카드 안에서 세로로 스크롤, 끝까지 내려 봐야 「실행」이 켜진다).

## 16. 학생이 자기 서버를 띄우는 길

### 지금 되는 것과 빠진 것

| 필요한 것 | 지금 | 할 것 |
|---|---|---|
| DB·Redis·저장소 | `compose.yaml` | |
| API | compose 에 없고 호스트에서 `pnpm start`(Node·pnpm 필요) | 컨테이너로 |
| 마이그레이션·초대·비밀값 | 손으로 | `setup` 서비스가 만든다 |
| 로그인 | `pnpm dev:idp`: 누구나 아무 사용자로 들어간다. loopback 용 | 쓰지 않는다. 셀프 로그인(아래) |
| 앱의 서버 주소 | **빌드에 박혀 있다**(`android/app/build.gradle.kts` 의 `pickle.serverUrl` → `ServerConfig.BASE_URL`). App Link 도 그 주소에 묶인다 | `self` 빌드 변형: 첫 화면에서 주소를 넣는다. 지금의 `prod`·`staging` 은 그대로 |
| HTTPS | 없음(API 에 TLS 처리가 없다) | TLS 를 끝내는 프록시 컨테이너(Caddy 등)를 앞에 두고, `setup` 이 만든 자체 서명 인증서를 앱·PC 프로그램이 고정(pinning) |
| API 의 필수 설정 | `PUBLIC_BASE_URL`·`PICKLE_AUTH_*` 가 없으면 시작하지 않는다(`api/src/config.ts`) | `SELF_LOGIN=1` 이면 `PICKLE_AUTH_*` 를 요구하지 않고 `PUBLIC_BASE_URL` 은 고정 자리값 |
| 푸시 | FCM 자격이 없으면 안 간다 | 없는 채로. 앱을 열어야 카드가 보인다고 안내 |
| 서버 컴퓨터 | `--profile computer` | 선택(`--profile computer`). 끄면 PC 일과 대화만 |

### 명령 하나

```
docker compose -f compose.self.yaml up -d --build
docker compose -f compose.self.yaml logs setup   # 인증서 지문, 접속 코드
```

- `compose.self.yaml`: db, redis, minio, setup(비밀값 생성·마이그레이션·인증서), api, TLS 프록시(8443), worker. 모델 스텁은 `--profile stub` 의 `dev-llm` 서비스(`DEV_LLM_ALLOW=1` 포함)다. 윈도우 Docker Desktop·macOS·Linux 에서 셸 스크립트 없이 돈다.
- 셀프 로그인: `SELF_LOGIN=1` 일 때만. setup 이 만든 16자 접속 코드를 앱에 넣으면 세션을 받는다(브라우저·OAuth·App Link 없음). 계정은 하나다. 시도는 분당 5번. `SELF_LOGIN` 과 `PICKLE_AUTH_CLIENT_ID` 가 함께 있으면 API 가 시작하지 않는다(OAuth 를 쓰는 배포에서 잘못 켜는 것을 막는다).
- 인증서: 앱과 PC 프로그램은 처음 붙을 때 지문 앞 16자를 보여 주고, 사용자가 `logs setup` 의 것과 같다고 확인하면 고정한다. 서버를 같은 PC 에 띄우면 PC 프로그램은 `localhost` 로 붙는다. 컨테이너는 호스트의 LAN 주소를 모르므로 인증서에 주소를 넣지 않는다: `self` 앱과 PC 프로그램은 주소 이름 검사 대신 고정한 지문만 본다(지문이 다르면 아무것도 보내지 않음). 사용자는 `ipconfig` 로 본 주소를 앱에 넣는다. 고정은 앱의 모든 HTTP·WebSocket 에 적용하며, `self` 변형에서는 통화와 서버 컴퓨터 직접 하기 화면(LiveKit·WebView)을 빼서 다른 연결 길을 남기지 않는다.
- 폰은 같은 Wi-Fi 에서 PC 의 주소로 붙는다. 윈도우 방화벽 허용 창이 뜬다. 학교 망이 기기끼리의 접속을 막으면 폰 핫스팟이나 USB(`adb reverse`)를 쓴다. 밖에서 붙는 것(터널·도메인)은 안내만 하고 만들지 않는다.
- 앱 `self` APK 는 GitHub Releases 에서 받는다.

| 모델 | 설정 | 되는 것 |
|---|---|---|
| 자기 API 키 | `ANTHROPIC_API_KEY` | 전부 |
| 로컬 모델(Ollama) | `LOCAL_MODEL_URL=http://ollama-host:11434`(compose 의 `extra_hosts: ollama-host:host-gateway`), `LOCAL_MODEL_USER_IDS=*`, `LOCAL_MODEL_MAIN`·`LIGHT` 를 받아 둔 모델 이름으로 | 도구 쓰기 품질은 모델에 달렸다(미확인) |
| 스텁 | `--profile stub` | [정해 둔 말](../dev-llm.md)만. PC 도구를 부르는 말 몇 개를 더한다 |

| 사양 | 값 |
|---|---|
| 필수 | Docker, 윈도우 10/11(PC 프로그램), 크롬 125 이상, 안드로이드 폰 |
| 메모리·디스크 | 미확인. 티켓에서 깨끗한 기계로 재어 안내에 적는다. 로컬 모델은 따로 크게 든다 |

대표 운영 서버의 주소나 비밀값은 어디에도 필요 없다.

## 17. 켜기·운영

| 값 | 뜻 |
|---|---|
| `PC_USER_IDS` | 쉼표로 나눈 사용자 id, `*` 는 모두. **비면 꺼짐**: PC API 는 404, 앱 메뉴·도구 없음. `compose.self.yaml` 은 `*` |
| `PC_MIN_AGENT_VERSION` | 이보다 낮은 PC 프로그램은 받지 않는다 |

`deploy/check-pc.sh`(1분 안, 비밀값을 찍지 않음, 실패하면 0 아닌 코드): `PC_USER_IDS` 가 비지 않았는지, `pc-task` 큐를 도는 worker 가 있는지, 마이그레이션이 적용됐는지, 로그인 없는 `GET /v1/pc/ws` 업그레이드가 404 가 아니라 거절로 답하는지(프록시가 WebSocket 을 넘기는지), worker 가 PC 요청 채널을 듣는지. 값을 넣고 켜는 것은 대장 몫이다.

## 18. 시험

| 층 | 어디서 | 무엇 |
|---|---|---|
| 판정 | Linux CI | `pc/agent` 의 판정은 「파일 시스템 사실」과 「구문 나무」를 입력으로 받는 순수 함수. §8 의 표를 그대로 시험. 이름 풀이 결과도 입력으로 받아 §6 의 묻는 주소, 「피클」 폴더 실행 파일(이름 바꾸기·압축 풀기 포함)을 수준 셋 모두에서 시험 |
| 서버 흐름 | Linux CI | `FakePc`: 같은 프로토콜과 **실제 판정 코드**를 쓰고 실행만 가짜. 고르기, 카드, 서명, 꺼짐·재접속, 중복, 오염 |
| 서명 | Linux CI + 앱 단위 시험 | 같은 고정 벡터를 앱(Kotlin)과 PC(TS)가 검증. 틀린 해시·만료·되풀이·다른 PC |
| 확장 중계 | 윈도우 CI(`pc/` 를 건드린 PR) | 정식 크롬과 시험용 크롬에 확장을 넣고 브라우저 도구 한 바퀴. 넘겨짚기·클릭으로 집 안 주소에 닿으면 요청이 나가기 전에 물음, 두 표시가 켜진 일의 새 사이트 물음 |
| 셀프 서버 | Linux CI(`compose.self.yaml`·API 가 바뀐 PR 만) | 띄우기 → 접속 코드 → 세션. `self` 앱의 지문 고정은 단위 시험(다른 지문이면 거절) |
| 윈도우 | GitHub Actions `windows-latest` | 실제 `powershell.exe` 로 구문 나무·분류(우회 모음), 정션·하드 링크·장치 이름·짧은 이름, named pipe, `HKCU` 등록, 설치→시작→지우기, Chrome for Testing + native messaging, 피클이 안 연 탭에 못 붙는 것, 지운 뒤 남는 것이 없는지 |

- `test-speed-budget` 규칙: 시험 하나 CPU 1초(CI 1.5), e2e 3초·재시도 0, 고정 대기 없음, 시계는 넣어 준다. 브라우저·PowerShell 프로세스는 스위트에서 하나를 띄워 함께 쓴다.
- 윈도우 잡은 `pc/**`·`server/packages/{computer,pc-protocol}/**` 가 바뀐 PR 에서만, 10분 한도. 공개 저장소의 표준 러너는 [무료](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)다. 실제 걸리는 시간은 재기 전이라 미확인. Chrome for Testing 의 native host 등록 위치는 [정식 크롬과 다를 수 있다](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging).
- 대표의 윈도우 기계에서는 시험을 돌리지 않는다.

러너로 안 되는 것: 러너는 [관리자 권한이고 UAC 가 꺼져 있다](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). 정식 크롬의 끌어다 놓기 설치, SmartScreen, 절전, 로그인 때 자동 시작, 비관리자 동작도 볼 수 없다. 디버깅 알림 띠의 「취소」, 도구 모음에서 여는 확장 팝업, 끈 정식 크롬을 PC 프로그램이 띄우는 것, 크롬이 아닌 앱을 쓰는 중에 피클 창을 열거나 되살려도 포커스가 옮겨 가지 않는 것도 볼 수 없다.

위 항목은 릴리스 전에 실제 윈도우에서 손으로 확인한다. 돈이 들지 않는 방법을 먼저 찾고, 비용이 필요하면 그때 따로 승인받는다(§20).

## 19. 만드는 순서

```mermaid
flowchart LR
  t0[1 확장 중계 시험작] --> t5[6 브라우저]
  t1[2 프로토콜·등록·접속·FakePc] --> t3[4 앱 PC 화면·폰 열쇠]
  t1 --> t2[3 판정·파일 도구]
  t1 --> t4[5 서버 도구·카드·PC 고르기·기다림]
  t3 --> t4
  t2 --> t6[7 pc_run·설치·자동 시작]
  t4 --> t7[8 오염]
  t2 --> t5
  t4 --> t5
  t5 --> t7
  t4 --> t9[10 check-pc.sh·안내]
  t6 --> t9
  t8[9 셀프 서버·self 앱] --> t9
```

| # | 조각 | 끝나면 눈으로 보는 것 |
|---|---|---|
| 1 | 윈도우 러너에서 확장 + native messaging + `connectOverCDP` 로 §6 표의 미확인 확인 | 러너가 남긴 스냅샷·화면 |
| 2 | 프로토콜, 등록 API, 접속, `FakePc` | 가짜 PC 가 켜짐으로 보이는 API |
| 3 | 판정, 파일 도구, 경로·비밀 막기, 「피클」 폴더 실행 파일 | 판정 표와 우회 시험이 초록 |
| 4 | 앱 PC 목록·추가·끊기, 폰 열쇠·상한 서명 | 폰에서 코드 넣고 PC 가 뜬다 |
| 5 | `use_pc`(채팅·작업), `pc-task` 큐, PC 고르기, 파일 도구, 앱 고정 명령 카드, 꺼짐 기다림, 명령 기록, 파일 보관함 | 가짜 PC 로 채팅 → 카드 → 결과 |
| 6 | 확장·중계 완성, 탭 제한, 직접 하기 카드, 집 안 주소 물음 | 실제 크롬에 「피클」 탭 묶음 |
| 7 | 구문 나무 분류(이름 바꾸기·압축 풀기 포함), `pc_run`, 설치 zip, 자동 시작, 지우기 | 실제 윈도우에서 명령 한 줄 |
| 8 | 오염·「PC 파일 읽음」과 넘김, 새 사이트 물음 | 웹을 읽은 뒤 카드가 뜬다 |
| 9 | `compose.self.yaml`, 셀프 로그인, `self` APK, 주소·지문 화면 | 빈 기계에서 명령 하나 뒤 폰이 붙는다 |
| 10 | `deploy/check-pc.sh`, 설치 안내, 실제 윈도우 확인 | 확인 목록 |

1·2·9 는 바로 함께 시작할 수 있다. 3·4 는 2 뒤에 함께 간다.

## 20. 범위 밖, 남은 것

### 하지 않는 것

- 화면을 보고 마우스·키보드 움직이기, PC 화면을 폰에 중계
- macOS·Linux PC, 크롬 말고 다른 브라우저, iOS 앱
- WSL·VM·샌드박스 격리, 윈도우 서비스, 관리자 권한으로 상주
- PC 에 금고 값 넣기, PC 에서 모델 돌리기
- PC 프로그램 자동 갱신, 코드 서명, 웹 스토어 등록
- 사이트별 차단 목록(자리만), 다른 사용자가 내 PC 를 쓰기
- PC 끼리 직접 파일 옮기기, PC 를 깨우기(Wake-on-LAN)

### 정한 것

| # | 물음 | 정한 것 |
|---|---|---|
| 1 | 「같은 일에서 읽은 뒤」를 채팅에서 새로 넘긴 일까지 넓힐까 | 넓힌다(§10). 최고 수준에서도 카드가 잦아지는 것은 받아들인다 |
| 2 | PC 가 켜져 있으면 모든 웹 일을 PC 로 할까 | 아니다. PC 를 말했거나 로그인처럼 PC 가 필요할 때만 |
| 3 | 「피클」 폴더에 실행 파일을 쓸 때 | 묻는다(§8). 최고 수준에서도 |
| 4 | 오염된 일이 새 주소를 열 때 | PC 파일을 읽은 일이면 묻는다(§6·§10). 최고 수준에서도 |
| 5 | 러너로 못 보는 것(§18)을 어디서 볼까 | 돈이 들지 않는 방법을 먼저 찾는다. 비용이 필요하면 그때 따로 승인받는다 |
| 6 | PC 프로그램 갱신을 손으로 둘까 | 둔다 |
| 7 | 피클 탭의 클릭·입력을 모델 판단에 맡길까 | 맡긴다. 설치 안내에 적는다 |
| 8 | `localhost`·집 안 주소 열기 | 묻는다(§6·§8). 최고 수준에서도 |
| 9 | 명령 승인에 지문·잠금 해제를 요구할까 | 이번에는 요구하지 않는다 |
