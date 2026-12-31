# 스무째 조각: 로그인 카드와 진행 알림

상태는 초안이다. 「(우리 값)」은 원본에 없거나 확인하지 못해 여기서 정한 것이다.

## 1. 원본과 우리

근거는 「캡처」(원본 화면), 「앱 분석」, 「확인 못 함」이다.

| 항목 | 원본 | 근거 | 우리 |
|---|---|---|---|
| 카드 머리 | 서비스 아이콘, 「{서비스} 로그인」, 접기 | 캡처 | 모양은 같다. 아이콘은 파비콘, 없으면 글자 원(우리 값) |
| 접은 모양 | — | 확인 못 함 | 머리와 닫는 길만(우리 값) |
| 칸 | 아이디·이메일·전화번호, 비밀번호와 눈 버튼 | 캡처 | 같다 |
| 펼침 메뉴 | 로그인 정보를 모를 때, 아래 화살표 | 캡처 | 모양은 같다. 안의 항목은 우리 값 |
| 버튼 | 가득 찬 「로그인」 | 캡처 | 같다 |
| 보호 안내 | 자물쇠 한 줄, 누르면 자세히 | 캡처 | 모양은 같다. 문구는 우리 사실에 맞춘다 |
| 카드 앞 | 고른 로그인 방법이 내 말풍선, 피클 한 줄, 카드 | 캡처 | 같다 |
| 「작업 진행」 채널, 기기 등록 때 상태 알림 | 있음 | 앱 분석 | 채널과 켬·끔만 알린다. 내용 숨김은 기기에서 처리 |
| 서버 푸시 `update`·`end`, id·순서·소리·지울 시각 | 있음 | 앱 분석 | 소리는 다르게 늘 없음. 나머지는 같다 |
| 제목·본문·진행 막대·단계 점·끝 아이콘 | 있음 | 앱 분석 | 점은 모델이 단계를 선언했을 때만(§4) |
| 색: 평소·사용자 차례(파랑)·실패(주황), 승인·입력 아이콘, 숨김 때 상태만 | 있음 | 앱 분석 | 같다 |
| 밀어서 지우면 다시 안 띄움, 8시간, 누르면 대화 | 있음 | 앱 분석 | 같다 |
| 아이폰 잠금 화면 실시간 현황 | 있음 | 캡처 | 만들지 않는다(#1041). 서버 데이터만 공통 |
| 짧은 일 기준, 갱신 횟수 | — | 확인 못 함 | §3(우리 값) |

## 2. 로그인 카드

화면은 `VaultCards.kt`(안드로이드·아이폰 공통)다. 카드 값에 `icon`·`topHost` 를 더하기만 하므로 옛 앱은 지금 카드를 보이고, 옛 서버에서 새 앱은 글자 원을 보인다.

### 모양

| 자리 | 내용 |
|---|---|
| 머리 | 아이콘, 제목, 접기 버튼. 로그인 카드의 ✕ 는 없앤다 |
| 주소 | 내장 목록의 서비스면 제목 아래에 전체 호스트, 아니면 제목이 호스트. 자르지 않는다 |
| 칸 | 아이디, 비밀번호(눈 버튼). 눈 버튼을 눌러도 복사 메뉴·키보드 학습 막기는 그대로다 |
| 펼침 | 「로그인 정보를 모르겠어요」 ▾ → 「비밀번호를 모르겠어요」, 「아이디를 모르겠어요」 |
| 버튼 | 가득 찬 「로그인」 |
| 닫기 | 「로그인하지 않을게요」(글자 버튼, `closed`) |
| 맨 아래 | 자물쇠, 보호 안내, `>` |

- **닫는 길은 늘 있다.** 열린 카드의 펼침 메뉴와 「로그인하지 않을게요」는 `KeyGate` 밖에 그린다. 서버 키가 없거나 어긋날 때, 불러오기 실패, 접근 꺼짐에서도 눌린다. 접으면 머리·주소·펼침·닫기만 남는다.
- 「아이디를 모르겠어요」는 `forgot` 에 `what: 'username'` 을 실어 보낸다. features `vaultForgotId` 일 때만 보인다. 채팅의 「아이디가 생각 안 나」도 같은 결과다(`cancel_work(username_unknown: true)`).
- 「로그인」을 누르면 버튼과 칸을 잠그고 지금의 「답을 보냈어요」 줄을 보인다. 확정되면 「금고에 저장했어요」다(「로그인했어요」라고 쓰지 않는다). 실패하면 값을 남기고 오류 줄을 보인다.
- 넣던 값과 접기 상태는 `requestId` 별로 `LazyColumn` 항목 위의 메모리에 둔다. 접거나 스크롤해도 남고, 카드가 닫히거나 로그아웃하면 지운다. 비밀번호에 `rememberSaveable` 을 쓰지 않는다. 접어도 `KeyGate` 를 내리지 않는다(금고를 다시 읽지 않게).
- 닫힌 카드는 지금처럼 결과 줄만 보인다.

### 서비스 이름과 아이콘

- `(정확한 로그인 호스트 → 이름, 색)` 목록을 앱과 서버에 두고 두 목록이 같은지 시험한다. 저장 사이트 규칙(`storedSite`, `www.` 를 뗀다)으로 다듬은 값과 **완전히 같을 때만** 쓴다. 하위 도메인·접미사 일치는 쓰지 않고, 사용자가 글을 올릴 수 있는 호스트는 넣지 않는다. 첫 목록은 20개 안쪽이다.
- `request_login` 의 사이트는 **입력칸이 있는 프레임**의 호스트다. 맨 위 문서의 호스트가 다르면 이름·파비콘을 쓰지 않고 주소 줄에 「{top} 를 거쳐 {host}」를 보인다. 말풍선·알림·작업 단계는 호스트를 쓴다.
- 아이콘: 목록 호스트이고 그 호스트가 맨 위 문서일 때, 피클이 이미 연 로그인 페이지가 받아 둔 파비콘을 카드 값 `icon` 으로 넘긴다. **바깥 요청을 새로 만들지 않는다**(브라우저 캐시에서만 읽는다).
  - 받는 것: PNG·JPEG·WebP, 64KB·512px 이하. SVG 는 받지 않는다. 서버가 64×64 PNG 로 다시 그려 16KB 이하만 넣는다.
  - 없거나, 한도를 넘거나, 캐시에서 못 읽거나, 옛 앱이면 글자 원이다. 상표 그림 파일은 저장소에 넣지 않는다.
- 목록에 없으면 지구 아이콘과 호스트다. `xn--` 호스트는 그대로 보인다.

### 로그인 방법 고르기

1. 로그인 방법이 여럿이고, 저장한 로그인이 없고, **사용자가 방법을 말하지 않았을 때만** 새 도구 `choose_login_method` 로 묻는다(「구글로 로그인해 줘」면 묻지 않는다). 버튼은 방법마다 하나와 「그만두기」.
2. 카드는 허락 카드 모양이지만 서버가 요청 행에 **「고르기」**로 표시한다. 고른 것은 어떤 허락도 아니다.
   - `mustAsk`·한도 거절 해제(`approves`), `permitted`, `everApproved`, `approvalOf`·결제 승인 조회(「마지막 답」에서도 건너뛴다)에서 뺀다.
   - 허락 묻기 한도 5번에 세지 않는다(작업마다 고르기 2번까지, 우리 값).
   - 알림·작업 카드·진행 알림은 「허락이 필요해요」가 아니라 「선택이 필요해요」(Your choice needed / 選択が必要です), 진행 상태는 `input`.
3. 버튼을 누르면 고른 말을 **내 말풍선**으로 넣는다. 채팅·음성으로 답하면 그 말이 말풍선이므로 더 넣지 않는다. 버튼 이름을 가리키는 말은 `canApprove` 관문 없이 그 버튼이 된다.
4. 로그인 카드를 만드는 트랜잭션에서 카드 **앞에** 피클 말풍선 「{호스트} 로그인 정보를 넣어 주세요.」를 넣고 그 순서로 발행한다. `clientId` 는 `vault-ask:{taskId}:{host}`(한 번만), 본문은 `SYSTEM_BODY_FLAG`(모델 이력에 넣지 않음), 호스트 자리를 둔 i18n 패턴. `wrong_password` 재요청과 자동화·무인 거절 경로에서는 넣지 않는다.
5. `VAULT_GUIDES` 에 위 조건을 적는다.

### 다른 카드

| 카드 | 머리 | 보호 안내 | 닫기 |
|---|---|---|---|
| 인증번호 | 서비스 아이콘, 「{이름} 인증번호」, 주소 줄 | 인증번호 문구 | ✕ |
| 결제 수단 | 카드 아이콘 | 카드 문구 | ✕ |
| 비밀 정보 | 자물쇠 아이콘, 값 이름, 호스트 | 값 문구 | ✕ |
| 접근, 카드 넣는 곳 확인 | 지금 그대로(서비스 이름 없음) | 없음 | ✕ |

✕ 가 있는 카드의 ✕ 도 `KeyGate` 밖에 둔다.

### 문구

| 키 | ko | en | ja |
|---|---|---|---|
| `vault_login_title` | {이름} 로그인 | Sign in to {name} | {name} ログイン |
| `vault_username` | 아이디, 이메일 또는 전화번호 | Username, email, or phone | ID、メールまたは電話番号 |
| `vault_login` | 로그인 | Sign in | ログイン |
| `vault_show_password` | 비밀번호 보기 | Show password | パスワードを表示 |
| `vault_hide_password` | 비밀번호 숨기기 | Hide password | パスワードを隠す |
| `vault_collapse` | 접기 | Collapse | 折りたたむ |
| `vault_expand` | 펼치기 | Expand | 展開する |
| `vault_no_info` | 로그인 정보를 모르겠어요 | I don’t have my sign-in details | ログイン情報がわからない |
| `vault_forgot` | 비밀번호를 모르겠어요 | I don’t know the password | パスワードがわからない |
| `vault_forgot_id` | 아이디를 모르겠어요 | I don’t know my username | IDがわからない |
| `vault_skip_login` | 로그인하지 않을게요 | Don’t sign in | ログインしない |
| `vault_protect_login` | 여기에 넣은 비밀번호는 암호화해 저장하고 AI 모델에 보내지 않아요 | The password you enter here is stored encrypted and isn’t sent to the AI model | ここに入力したパスワードは暗号化して保存し、AIモデルには送りません |
| `vault_protect_code` | 여기에 넣은 인증번호는 AI 모델에 보내지 않아요 | The code you enter here isn’t sent to the AI model | ここに入力した認証コードはAIモデルに送りません |
| `vault_protect_card` | 여기에 넣은 카드 번호와 CVC는 암호화해 저장하고 AI 모델에 보내지 않아요 | The card number and CVC you enter here are stored encrypted and aren’t sent to the AI model | ここに入力したカード番号とCVCは暗号化して保存し、AIモデルには送りません |
| `vault_protect_secret` | 여기에 넣은 값은 암호화해 저장하고 AI 모델에 보내지 않아요 | The value you enter here is stored encrypted and isn’t sent to the AI model | ここに入力した値は暗号化して保存し、AIモデルには送りません |
| `vault_protect_secret_once` | 여기에 넣은 값은 암호화해 잠깐 맡기고 AI 모델에 보내지 않아요 | The value you enter here is held encrypted for a short time and isn’t sent to the AI model | ここに入力した値は暗号化して一時的に預かり、AIモデルには送りません |
| 피클 말풍선 | {호스트} 로그인 정보를 넣어 주세요. | Please enter your sign-in details for {host}. | {host} のログイン情報を入力してください。 |

자세히(아래 시트, 제목 「보호 방법」 / How it’s protected / 保護の仕組み):

| 카드 | ko | en | ja |
|---|---|---|---|
| 모두 | 값은 이 휴대폰에서 암호화해 보내요. | Values are encrypted on this phone before they’re sent. | 値はこのスマートフォンで暗号化して送ります。 |
| 로그인 | 저장한 사이트와 아이디는 AI 모델에 보내요. | Saved sites and usernames are sent to the AI model. | 保存したサイトとIDはAIモデルに送ります。 |
| 로그인 | 저장한 사이트와 그 하위 주소에만 넣어요. | It’s filled only on the saved site and its subdomains. | 保存したサイトとそのサブドメインにだけ入力します。 |
| 결제 수단 | 끝 네 자리, 유효기간, 명의자, 카드를 넣는 곳으로 확인한 사이트는 AI 모델에 보내요. | The last four digits, expiry, cardholder name and confirmed checkout sites are sent to the AI model. | 下4桁、有効期限、名義、確認した支払い先サイトはAIモデルに送ります。 |
| 모두 | 지금 방식에서는 서버 관리자가 넣은 값을 볼 수 있어요. | With the current setup, the server administrator can see the values you enter. | 現在の方式では、サーバー管理者が入力した値を見られます。 |

- 접힌 보호 안내에도 「서버 관리자는 볼 수 있어요」(The server admin can see it / サーバー管理者は見られます)를 함께 보인다.
- 앱이 뒤로 가면 비밀번호 보기를 끈다.
- 「아무도 볼 수 없다」, 「피클도 볼 수 없다」는 쓰지 않는다. 채팅에 직접 적은 비밀번호는 모델에 가므로 안내는 「여기에 넣은」 값만 말한다.
- 접근성: 글자 200% 에서 제목 줄바꿈, 접기 버튼 48dp, 시트 스크롤. 글자 원 대비 4.5:1. 제목은 heading, 아이콘은 장식, 접기·펼침은 상태를 읽고, 눈 버튼은 지금 동작을 읽는다.

## 3. 진행 알림(안드로이드)

### 값과 상태

| 값 | 출처 |
|---|---|
| 제목 | `tasks.title` |
| 본문 | 작업 카드의 `currentLabel`. DB 값은 한국어이므로 보낼 때 번역한다(`localizeDeep`) |
| 상태 | 작업 카드를 그리는 것과 **같은 함수**로 정한다(아래 표) |

| 작업 | `state` |
|---|---|
| `cancelledAt` 있음(그만두기·바꾸기), 하지 않고 끝냄(`declined`), 행 없음 | `removed`: 글 없이 지운다 |
| `errorCode` 있음, `unable`, `failed` | `failed` |
| 그 밖의 `succeeded` | `done` |
| `awaiting_permission` + 허락 요청 | `approval` |
| `awaiting_permission` + 입력·직접 조작·고르기 | `input` |
| `running`(PC 를 기다리는 중 포함) | `running` |
| 띄운 뒤의 `queued`·`provisioning`(PC 로 옮김 포함) | `running`, 본문 「준비하는 중」 |

### 한 곳에서 맞춘다

보내는 곳은 worker 의 `reconcileTaskProgress` 하나다. 5초마다(우리 값) Redis 의 띄운 표시와 DB 를 맞춘다. 작업을 바꾸는 코드(API·음성 취소, 만료, 계정 삭제, peer, 채팅·전화 오류, 재시작 복구)는 따로 부르지 않는다.

```mermaid
flowchart TD
  L[5초마다, Redis 잠금] --> A{표시 없는 running, startedAt 15초 지남}
  A -- 예 --> U[첫 update, 표시]
  L --> B{표시 있는 작업의 DB 값이 마지막과 다름}
  B -- 상태·본문 --> U2[update]
  B -- done·failed·removed --> E[end, 끝 표시]
```

- 처음 띄움: 돌기 시작해 15초 뒤에도 `running` 이거나 사용자 차례면 띄운다(우리 값). 시험은 시각을 당긴다. 타이머를 프로세스에 두지 않으므로 재시작해도 잇는다.
- 표시 `task:progress:{taskId}` 는 마지막 상태·본문·갱신 시각·횟수·끝남을 둔다. 끝나지 않은 동안 TTL 24시간을 늘린다. 띄운 적 없는 작업은 `end` 도 0건이다.
- `seq` 는 작업마다 Redis `INCR` 이고, **`seq` 를 먼저 받고 상태를 읽는다.**
- 본문만 바뀐 갱신은 작업마다 15초에 한 번, 60번까지(우리 값). 60번째는 본문을 「작업 중」으로 보낸다. 상태·단계 변화와 `end` 는 세지 않는다.
- 계정 삭제는 기기 행을 지우기 전에 `removed` 를 보내고, 삭제 중인 계정에는 `update` 를 보내지 않는다.

### 주고받는 모양

푸시 데이터(값은 모두 글, `packages/protocol/src/push.ts`):

```ts
type TaskProgressPushData = {
  type: 'task_progress';
  userId: string;          // 지금 로그인한 계정과 다르면 버린다
  taskId: string;
  cardId: string;
  seq: string;             // 작거나 같으면 버린다
  state: 'running' | 'input' | 'approval' | 'done' | 'failed' | 'removed';
  title: string;
  body: string;            // 없으면 ''
  segments?: string;       // 「33,33,34」(§4)
  done?: string;           // 채운 구간 수
  ended?: '1';             // done·failed·removed
  dismissAt?: string;      // done·failed 는 보낸 때 + 10분(우리 값)
};
```

| API | 내용 |
|---|---|
| `POST /v1/devices/push-token` `{ fcmToken, taskProgress? }` | 채널이 켜져 있으면 `true`. 값이 없으면 `false` 로 덮어쓴다. 앱이 토큰을 등록할 때와 알림 설정에서 돌아올 때 보낸다 |
| `PUT` 알림 설정(있는 것) `progress` | `users.notify_progress` |
| `GET /v1/me` | `settings.notifyProgress` |
| `GET /v1/features` | `taskProgress`, `vaultForgotId` |

- `PushSender` 에 `progress` 를 더한다(`both`·`noopPush`·`gatedPush` 포함). 소켓에는 `PUSH_OVER_SOCKET` 과 무관하게 늘 보낸다(앱이 `seq` 로 겹침을 버린다). FCM 은 `devices.task_progress` 인 기기에만.
- FCM 우선순위를 메시지마다 정한다: 첫 `update` 와 `input`·`approval` 로 바뀔 때만 `HIGH`, 본문 갱신·`running` 복귀·`end` 는 `NORMAL`. `update` TTL 10분, `end` 24시간. `collapse_key` 는 쓰지 않는다(기기당 4개 한도). `NORMAL` 은 잠든 휴대폰에서 늦는다.
- 「모든 알림」·「작업 진행」 중 하나라도 끄면 `update` 를 보내지 않는다. 이미 띄운 작업의 `end` 는 꺼도 보내고 번역한다(지금의 `ended` 조기 반환을 고치며, 전화 `ended` 도 시험한다).
- 조용한 시간의 자동화 작업은 `update` 를 보내지 않고 모으지도 않는다. 사용자가 맡긴 일은 밤에도 소리 없이 띄운다.
- 마이그레이션 `0057`: `devices.task_progress boolean not null default false`, `users.notify_progress boolean not null default true`, `permission_requests.choice boolean not null default false`.

### 앱

- 채널 `task_progress`, `IMPORTANCE_LOW`. 작업마다 알림 하나(`tag=taskId`, id 14). `setOnlyAlertOnce(true)`, `setTimeoutAfter(8시간)`.
- `NotificationCompat.ProgressStyle` 과 `setRequestPromotedOngoing` 은 `androidx.core` 1.17.0 부터다. 올리고 compileSdk 36 빌드를 확인한다.
- Android 16 승격([Live Update](https://developer.android.com/develop/ui/views/notifications/live-update)): 도는 동안 `setOngoing(true)`+`deleteIntent`, 제목 있음, `colorized` 아님, `POST_PROMOTED_NOTIFICATIONS`. `canPostPromotedNotifications` 가 거짓이면 보통 알림. 그 아래 버전은 밀 수 있게 `setOngoing(false)`. 끝나면 모두 `false`.
- 색: `running` 기본, `input`·`approval` 파랑, `failed` 주황, `done` 기본. 작은 아이콘은 앱의 다른 알림과 같다.
- 입력·허락을 기다리는 일 하나에는 알림 하나다. 진행 알림이 떠 있으면 요청 알림으로 바뀌며 한 번 소리를 내고, 「작업 진행」이 꺼졌거나 진행 알림이 없으면 요청 알림이 뜬다.
- 「작업 진행」을 끄면 떠 있던 진행 알림을 바로 지운다.
- `ended` 는 `dismissAt` 에 지운다(지났거나 `removed` 면 바로). 같은 `taskId` 의 작업 끝 알림을 **실제로 띄우면** 그때 지운다. 앱이 앞으로 오면 끝난 것을 지운다.
- 지운 `taskId`, 끝난 `taskId`, 마지막 `seq` 를 최근 50개 둔다. 지웠거나 끝난 작업의 `update` 는 버린다. 로그아웃·계정 전환 때 비운다.
- 지금 `hide()` 를 쓰지 않는 자체 경로다. **올릴 때마다** 앱 잠금을 확인해 켜졌으면 제목은 상태만, 본문 없음. 잠금 화면은 `VISIBILITY_PRIVATE`, `publicVersion` 에 제목·본문 없음.
- 앱이 앞에 있어도 띄운다. 누르면 그 대화로 간다. 전화 중 알림(`phone_live`)과는 서로 지우지 않는다.
- FCM 없는 셀프호스팅은 앱 프로세스가 사는 동안 소켓으로 갱신하고, 다시 붙어 받은 작업 카드가 끝났으면 지운다.
- 알림 화면에 「작업 진행」 스위치를 더한다(채널이 꺼져 있으면 설정을 여는 줄). 「진행 알림 꺼 줘」에는 이 스위치를 알려 주는 한 줄을 `COMMON_GUIDES` 에 더한다.

| 자리 | ko | en | ja |
|---|---|---|---|
| 채널, 설정 스위치 | 작업 진행 | Task progress | 作業の進行 |
| `running`(숨김 제목) | 작업 중 | Working | 作業中 |
| `input` | 입력이 필요해요 | Input needed | 入力が必要です |
| `approval` | 허락이 필요해요 | Permission needed | 許可が必要です |
| `done` | 작업을 마쳤어요 | Task finished | 作業が終わりました |
| `failed` | 하지 못했어요 | Couldn’t do it | できませんでした |

`running` 은 제목=작업 제목, 본문=`body`. 나머지는 제목=상태 문구(고르기는 「선택이 필요해요」), 본문=작업 제목.

### 작업의 끝과 기다림

- 사용자가 그만둔 일은 카드·작업 머리·「한 일」·알림에서 「취소됨」, 연결이 끊기는 등 할 수 없던 일은 「하지 못했어요」다. 채팅에서 피클이 하는 말은 따로다.
- 작업 카드와 금고 카드의 상태 말은 화면 언어로 그린다.
- 같은 사용자의 컴퓨터 일은 하나씩 돈다. 기다리는 일의 카드는 「앞 일이 끝나면 시작해요」.
- 작업 하나의 모델 호출 수에 상한을 둔다. 다른 도구 없이 그만둔다고 두 번째로 알리면 작업을 끝낸다.

## 4. 단계 점

- 작업의 모델은 처음 움직일 때 **2~5개의 큰 단계**를 선언할 수 있다(도구 `report_progress({ plan?, done? })`). `DEFAULT_MAX_STEPS` 는 상한이지 전체 수가 아니므로 쓰지 않는다.
- 도구 설명만으로는 모델이 부르지 않으므로 작업의 안내문에도 같은 지침을 싣는다(`PROGRESS_GUIDE`). `report_progress` 는 다른 도구와 같은 응답에서 함께 부른다. 끝난 단계는 모아 두지 않고 바로 다음 응답에서 알린다.
- 단계를 나눈 뒤 끝나지 않은 단계가 있는데 `done` 없이 도구 결과가 4번 쌓이면, 서버가 그 결과 뒤에 한 줄 안내를 붙인다. 그 호출에만 붙고 이력에 남기지 않으며, `done` 을 알리기 전까지 한 번만 붙는다. 서버가 단계를 채우지는 않는다.
- 선언이 있으면 단계마다 구간 하나, 구간 끝마다 점 하나를 보이고 「이 단계가 끝났다」고 알린 구간까지만 채운다. 시간·도구 호출 수로 채우지 않는다.
- 채운 구간은 줄지 않는다. 계획이 바뀌면 채운 구간의 길이는 두고 남은 길이만 다시 나눈다(합쳐 5구간까지).
- 선언이 없거나, 모든 구간이 찬 뒤에도 도는 작업은 끝없는 막대다.
- `done` 만 끝까지 채우고 `failed` 는 채우지 않는다. 사용자 차례는 그 자리에서 색만 바꾼다. Android 16 아래는 점 없는 막대다.
- 값은 작업 카드의 선택 필드 `plan: { segments, done }` 에 둔다. 「지금 어디까지 됐어?」 답(`activeTasks`)에도 같은 값으로 「3단계 중 1단계 끝」을 싣는다.

## 5. 시험

고치기 전에 실패하는 시험을 먼저 넣고 `test-speed-budget` 을 따른다. 고정 대기를 넣지 않고 CI 잡을 늘리지 않는다.

| 티켓 | 시험 |
|---|---|
| 1 서버 | `0057`. 고르기 답은 `approves`·`permitted`·`everApproved`·결제 승인·묻기 한도 어디에도 안 잡힘, 채팅 답, 내 말풍선 한 번. 카드 앞 말풍선 순서·한 번, `wrong_password`·무인은 0. 상태 표(취소·거절·`errorCode`), API 취소·만료·계정 삭제가 `end` 로 맞춰짐, 15초 전 끝남 0건, 상한, 겹친 sweep 의 `seq`, 끔·조용한 시간, `ended` 번역(전화 포함), 우선순위, 토큰 값 없음=`false`, 파비콘 조건·크기·형식, 「아이디 모름」 |
| 2 앱 카드 | 목록·닮은 호스트, 맨 위 호스트가 다름, 키 없음·어긋남·접근 꺼짐·접힘에서 닫기, 접었다 펴고 스크롤해도 값 유지, 로그아웃 뒤 비움, 채팅 닫기와 버튼 닫기의 같은 결과, 200% 글자·어두운 화면, ja·en |
| 3 앱 알림 | Robolectric: 상태별 제목·본문·색, 낮은 `seq`, 지운·끝난 작업, 다른 `userId`, `removed`, 끝 알림이 안 뜰 때 10분, 승격 조건과 `ongoing`, 앱 잠금·공개 판에 제목·본문 없음 |
| 4 단계 | 선언 없음·2~5 밖, `done` 이 줄지 않음, 다시 나눔, 다 찬 뒤 끝없는 막대, `failed` 안 채움, 채팅 답의 n/m |

스테이징 항목은 `check.mjs` 에 하나: 긴 가짜 작업에서 소켓의 `task_progress` `running` → `done`.

## 6. 티켓

```mermaid
flowchart LR
  S[1 서버] --> N[3 앱 알림]
  N --> P[4 단계]
  C[2 앱 카드]
```

| 티켓 | 맡는 곳 |
|---|---|
| 1 서버 | `0057`, 프로토콜, `push.ts`·`gate.ts`, `reconcileTaskProgress`, 고르기 도구와 제외 처리, 카드 앞 말풍선, 파비콘·`topHost`, 「아이디 모름」, API·features, `VAULT_GUIDES`·`COMMON_GUIDES`, i18n, 스테이징 |
| 2 앱 카드 | `VaultCards.kt`, `SecureInput.kt`, 서비스 목록, 문자열 |
| 3 앱 알림 | `app/push`, 매니페스트, `androidx.core`, 토큰 등록 값, 설정 스위치, 문자열 |
| 4 단계 | `report_progress` 와 안내, 카드 `plan`, 푸시 `segments`·`done`, 앱 구간·점, `activeTasks` |

1 과 2 는 함께 돌린다. 3 은 1 다음, 4 는 3 다음이다.

## 7. 대표가 할 일

없음.

## 8. 범위 밖

- 아이폰 실시간 현황(#1041)
- 알림의 채팅 버튼
- 상표 아이콘 그림 파일, 새 바깥 요청으로 아이콘 가져오기
- Passkey
