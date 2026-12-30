# 스무째 조각: 로그인 카드와 진행 알림

상태는 초안이다. 「(우리 값)」은 원본에 없거나 확인하지 못해 여기서 정한 것이다.

## 1. 원본과 우리

근거는 「캡처」(원본 화면), 「앱 분석」, 「확인 못 함」이다.

| 항목 | 원본 | 근거 | 우리 |
|---|---|---|---|
| 카드 머리 | 서비스 아이콘, 「{서비스} 로그인」, 접기 | 캡처 | 같다. 아이콘은 글자 원(우리 값) |
| 접은 모양 | — | 확인 못 함 | 머리만 남긴다(우리 값) |
| 칸 | 아이디·이메일·전화번호, 비밀번호와 눈 버튼 | 캡처 | 같다 |
| 펼침 메뉴 | 로그인 정보를 모를 때, 아래 화살표 | 캡처 | 같다. 안의 항목은 확인 못 함(우리 값) |
| 버튼 | 가득 찬 「로그인」 | 캡처 | 같다 |
| 보호 안내 | 자물쇠 한 줄, 누르면 자세히 | 캡처 | 같다. 문구는 우리 사실에 맞춘다 |
| 카드 앞 | 고른 로그인 방법이 내 말풍선, 피클 한 줄, 카드 | 캡처 | 같다 |
| 「작업 진행」 채널, 기기 등록 때 상태 알림 | 있음 | 앱 분석 | 채널과 켬·끔만 알린다. 내용 숨김은 기기에서 처리 |
| 서버 푸시 `update`·`end`, id·순서·소리·지울 시각 | 있음 | 앱 분석 | 같다. 소리는 늘 없음 |
| 제목·본문·진행 막대·단계 점·끝 아이콘 | 있음 | 앱 분석 | 끝없는 막대와 끝 아이콘. 전체 단계 수를 몰라 진행 값과 점은 없다 |
| 색: 평소·사용자 차례(파랑)·실패(주황) | 있음 | 앱 분석 | 같다 |
| 승인·입력 아이콘 구분, 숨김 때 상태만 | 있음 | 앱 분석 | 같다 |
| 밀어서 지우면 다시 안 띄움, 8시간, 누르면 대화 | 있음 | 앱 분석 | 같다 |
| 아이폰 잠금 화면 실시간 현황 | 있음 | 캡처 | 만들지 않는다(#1041, 유료 개발자 계정). 서버 데이터만 공통 |
| 짧은 일 기준, 갱신 횟수 | — | 확인 못 함 | §3(우리 값) |

## 2. 로그인 카드

앱만 바꾼다(안드로이드·아이폰 공통 `VaultCards.kt`). `vault-card@1` 과 API 는 그대로라 옛 서버에서도 같고, 옛 앱은 지금 카드를 보인다.

### 모양

| 자리 | 내용 |
|---|---|
| 머리 | 아이콘, 제목, 접기 버튼. 로그인 카드의 ✕ 는 없앤다 |
| 주소 | 내장 목록의 서비스일 때만 제목 아래에 전체 호스트. 그 밖에는 제목이 호스트다. 호스트는 자르지 않는다 |
| 칸 | 아이디, 비밀번호(눈 버튼). 눈 버튼을 눌러도 복사 메뉴·키보드 학습 막기는 그대로다 |
| 펼침 | 「로그인 정보를 모르겠어요」 ▾ → 「비밀번호를 모르겠어요」(`forgot`), 「로그인하지 않을게요」(`closed`, 옛 ✕) |
| 버튼 | 가득 찬 「로그인」 |
| 맨 아래 | 자물쇠, 보호 안내, `>` |

- 「로그인」을 누르면 버튼과 칸을 잠그고 지금의 「답을 보냈어요」 대기 줄을 보인다. 확정되면 입력칸이 사라지고 「금고에 저장했어요」다. 실제 로그인은 그 뒤에 작업이 하므로 「로그인했어요」라고 쓰지 않는다. 실패하면 값을 남기고 지금의 오류 줄을 보인다.
- 접기 상태는 `requestId` 별로 앱 메모리에 둔다(스크롤로 카드가 다시 만들어져도 유지, 프로세스가 끝나면 펼침). 접어도 같은 화면에 있는 동안 넣던 값은 남는다. 값은 저장하지 않는다.
- 닫힌 카드는 접기 버튼과 보호 안내 없이 지금처럼 결과 줄만 보인다.

### 서비스 이름과 아이콘

- 앱에 `(정확한 로그인 호스트 목록 → 이름, 색)` 을 둔다. 저장 사이트 규칙(`storedSite`)으로 다듬은 호스트가 **목록의 호스트와 완전히 같을 때만** 그 이름을 쓴다(우리 값). 하위 도메인·접미사 일치는 쓰지 않는다. 사용자가 글을 올릴 수 있는 호스트는 목록에 넣지 않는다.
- 첫 목록은 큰 공개 서비스의 공식 로그인 호스트 20개 안쪽이다.
- 아이콘은 이름 첫 글자를 넣은 색 원이다. 상표 그림 파일은 넣지 않는다. 목록에 없으면 기본 지구 아이콘과 호스트다.
- 바깥에 묻지 않는다(파비콘·메타데이터 요청 없음). `xn--` 호스트는 그대로 보인다.

### 카드 앞

1. 로그인 화면에 방법이 여럿이고 저장한 로그인이 없으면 피클이 `ask_permission` 으로 묻는다. 버튼은 방법 최대 2개와 「그만두기」. 고른 말은 지금의 내 답 말풍선으로 남는다. `VAULT_GUIDES` 에 한 줄을 더한다.
2. 로그인 카드를 만들 때 서버가 같은 트랜잭션에서 피클 말풍선 하나를 먼저 넣는다: 「{호스트} 로그인 정보를 넣어 주세요.」 `wrong_password` 로 다시 띄울 때는 넣지 않는다.

### 다른 카드

| 카드 | 머리 | 보호 안내 | 닫기 |
|---|---|---|---|
| 인증번호 | 서비스 아이콘, 「{이름} 인증번호」, 주소 줄 | 인증번호 문구 | ✕ |
| 결제 수단 | 카드 아이콘 | 카드 문구 | ✕ |
| 비밀 정보 | 자물쇠 아이콘, 값 이름, 호스트 | 값 문구 | ✕ |
| 접근, 카드 넣는 곳 확인 | 지금 그대로 | 없음 | ✕ |

「넣는 곳」 확인 카드에는 서비스 이름을 붙이지 않는다.

### 문구

| 키 | ko | en | ja |
|---|---|---|---|
| `vault_login_title` | {이름} 로그인 | Sign in to {name} | {name} ログイン |
| `vault_username` | 아이디, 이메일 또는 전화번호 | Username, email, or phone | ID、メールまたは電話番号 |
| `vault_login` | 로그인 | Sign in | ログイン |
| `vault_show_password` | 비밀번호 보기 | Show password | パスワードを表示 |
| `vault_hide_password` | 비밀번호 숨기기 | Hide password | パスワードを隠す |
| `vault_collapse` | 접기 | Collapse | 閉じる |
| `vault_expand` | 펼치기 | Expand | 開く |
| `vault_no_info` | 로그인 정보를 모르겠어요 | I don’t have my sign-in details | ログイン情報がわからない |
| `vault_forgot` | 비밀번호를 모르겠어요(지금 것) | I don’t know the password | パスワードがわからない |
| `vault_skip_login` | 로그인하지 않을게요 | Don’t sign in | ログインしない |
| `vault_protect_login` | 비밀번호는 암호화해 저장하고 AI 모델에 보내지 않아요 | Your password is stored encrypted and isn’t sent to the AI model | パスワードは暗号化して保存し、AIモデルには送りません |
| `vault_protect_code` | 인증번호는 AI 모델에 보내지 않아요 | The code isn’t sent to the AI model | 認証コードはAIモデルに送りません |
| `vault_protect_card` | 카드 번호와 CVC는 암호화해 저장하고 AI 모델에 보내지 않아요 | Your card number and CVC are stored encrypted and aren’t sent to the AI model | カード番号とCVCは暗号化して保存し、AIモデルには送りません |
| `vault_protect_secret` | 값은 암호화해 저장하고 AI 모델에 보내지 않아요 | The value is stored encrypted and isn’t sent to the AI model | 値は暗号化して保存し、AIモデルには送りません |
| `vault_protect_secret_once` | 값은 암호화해 잠깐 맡기고 AI 모델에 보내지 않아요 | The value is held encrypted for a short time and isn’t sent to the AI model | 値は暗号化して一時的に預かり、AIモデルには送りません |
| 피클 말풍선 | {호스트} 로그인 정보를 넣어 주세요. | Please enter your sign-in details for {host}. | {host} のログイン情報を入力してください。 |

자세히(아래에서 올라오는 시트, 제목 「보호 방법」 / How it’s protected / 保護の仕組み):

| 보이는 카드 | ko | en | ja |
|---|---|---|---|
| 모두 | 값은 이 휴대폰에서 암호화해 보내요. | Values are encrypted on this phone before they’re sent. | 値はこのスマートフォンで暗号化して送ります。 |
| 로그인 | 아이디는 로그인에 쓰려고 AI 모델에도 보내요. | Your username is also sent to the AI model to sign in. | IDはログインに使うためAIモデルにも送ります。 |
| 로그인 | 저장한 사이트와 그 하위 주소에만 넣어요. | It’s filled only on the saved site and its subdomains. | 保存したサイトとそのサブドメインにだけ入力します。 |
| 결제 수단 | 끝 네 자리, 유효기간, 명의자는 AI 모델에 보내요. | The last four digits, expiry and cardholder name are sent to the AI model. | 下4桁、有効期限、名義はAIモデルに送ります。 |
| 모두 | 지금 방식에서는 서버 관리자가 저장한 값을 볼 수 있어요.(지금 것) | With the current setup, the server administrator can see saved values. | 現在の方式では、サーバー管理者が保存した値を見られます。 |

「아무도 볼 수 없다」, 「피클도 볼 수 없다」는 쓰지 않는다.

### 접근성과 화면

- 글자 200%: 제목은 줄바꿈, 접기 버튼은 48dp 로 오른쪽 위. 보호 안내는 여러 줄, 시트는 스크롤.
- 어두운 화면: 글자 원의 색과 글자는 대비 4.5:1 이상 한 벌.
- 읽어 주기: 제목은 heading, 아이콘은 장식, 접기·펼침 메뉴는 펼침 상태를 읽고, 눈 버튼은 지금 동작을 읽는다. 보호 안내 줄 전체가 버튼 하나다.

## 3. 진행 알림(안드로이드)

### 값의 출처

| 값 | 출처 |
|---|---|
| 제목 | `tasks.title` |
| 본문 | 작업 카드의 `currentLabel`(마지막 `task_steps.label`) |
| 상태 | `tasks.status` 와 열린 요청의 kind: `running`, `input`(입력·직접 조작), `approval`(허락), `done`, `failed` |
| 진행 값·단계 | 없다. 작업 엔진은 전체 단계 수를 모른다. `running` 은 끝없는 막대, 사용자 차례는 멈춘 막대, 끝은 가득 찬 막대 |

### 흐름

```mermaid
flowchart TD
  S[작업 시작] --> T{15초 뒤에도 running}
  T -- 아니오 --> N[띄우지 않음]
  T -- 예 --> U[update]
  U --> C{바뀐 것}
  C -- 단계 --> L{앞 갱신 뒤 15초} -- 지남 --> U
  C -- 허락·입력 --> W[update: input / approval] --> U
  C -- 끝·실패·취소 --> E[end]
```

- 띄우는 기준: worker 가 작업(재개 포함)을 돌리기 시작해 15초 뒤에도 안 끝났으면 첫 `update`(우리 값). 시험은 시간을 당긴다. 한 번 띄운 작업은 재개 때 바로 잇는다.
- 상한: 단계 갱신은 작업마다 15초에 한 번, 모두 60번까지(우리 값). 넘긴 것은 버린다. 상태 변화와 `end` 는 세지 않고 늘 보낸다.
- 띄운 표시·마지막 갱신·횟수는 Redis `task:progress:{taskId}`(8시간). 띄우지 않은 작업은 `update`·`end` 를 보내지 않는다.
- 보내는 곳은 함수 하나 `sendTaskProgress(taskId)` 다. 지금 DB 상태를 읽어 보낸다. 부르는 곳: 15초 타이머, 단계 기록, 허락·입력·직접 조작 열기, worker 작업 실행의 끝(성공·실패·멈춤), 재시작 복구.

### 주고받는 모양

푸시 데이터(값은 모두 글, `packages/protocol/src/push.ts`):

```ts
type TaskProgressPushData = {
  type: 'task_progress';
  taskId: string;
  cardId: string;          // 작업 카드
  seq: string;             // 보낸 때(ms). 작거나 같으면 버린다
  state: 'running' | 'input' | 'approval' | 'done' | 'failed';
  title: string;
  body: string;            // currentLabel, 없으면 ''
  ended?: '1';             // done·failed
  dismissAt?: string;      // ended 일 때 지울 때(ms)
};
```

| API | 내용 |
|---|---|
| `POST /v1/devices/push-token` `{ fcmToken, taskProgress? }` | 채널이 켜져 있으면 `true`. 없으면 `false`. 앱이 시작할 때와 알림 설정에서 돌아올 때 다시 보낸다 |
| `PUT` 알림 설정(있는 것) `progress` | `users.notify_progress` |
| `GET /v1/me` | `settings.notifyProgress` |
| `GET /v1/features` | `taskProgress: true` |

- FCM 은 `devices.task_progress` 인 기기에만 보낸다. 옛 앱은 받지 않는다. 소켓 발송은 거르지 않고, 옛 앱은 모르는 `type` 을 버린다.
- FCM 우선순위: 첫 갱신·상태 변화·`end` 는 `HIGH`, 단계 갱신은 `NORMAL`. TTL 10분.
- `push.ts` 의 `send`: `ended` 는 「모든 알림」을 꺼도 지금처럼 보내되 번역은 한다. `update` 는 `notify_all` 과 `notify_progress` 가 모두 켜졌을 때만.
- 조용한 시간 관문: 조용한 시간의 자동화 작업은 `update` 를 보내지 않고 모으지도 않는다. 사용자가 맡긴 일은 밤에도 소리 없이 띄운다.
- `dismissAt`: 작업 끝 알림을 켠 사용자는 지금(끝 알림이 대신한다), 끈 사용자는 10분 뒤(우리 값).

마이그레이션 `0057`: `devices.task_progress boolean not null default false`, `users.notify_progress boolean not null default true`.

### 앱

- 채널 `task_progress`, `IMPORTANCE_LOW`. 소리·진동 없음. 알림은 작업마다 하나(`tag=taskId`, id 14), 여럿이면 여럿이다.
- 모양: `NotificationCompat.ProgressStyle`(Android 16, `POST_PROMOTED_NOTIFICATIONS` 와 승격 요청), 그 아래 버전은 보통 진행 막대. 필요하면 `androidx.core` 를 올린다.
- 색과 작은 아이콘: `running` 기본, `input` 파랑·연필, `approval` 파랑·방패, `failed` 주황·느낌표, `done` 기본·체크.
- `setOngoing(false)`(밀어서 지움), `setOnlyAlertOnce(true)`, `setTimeoutAfter(8시간)`. `ended` 는 `dismissAt` 까지로 바꾸고, 지났으면 바로 지운다.
- 지우면 `deleteIntent` 로 `taskId` 를 적고 그 작업은 다시 띄우지 않는다. `taskId` 별 마지막 `seq` 와 함께 최근 50개를 둔다. 로그아웃·계정 전환 때 비운다.
- 앱이 앞에 있어도 띄운다. 누르면 그 작업 카드가 있는 대화로 간다.

| 상황 | 동작 |
|---|---|
| 허락·입력 알림 | 지금 알림이 한 번 울리고, 진행 알림은 소리 없이 파랑으로 바뀐다 |
| 끝 알림 | 지금 알림이 울리고 진행 알림은 지운다 |
| 전화 진행 중 알림(`phone_live`) | 따로 둔다. 서로 지우지 않는다 |
| 다른 기기·채팅에서 답함 | 상태가 `running` 으로 돌아온 `update` |
| 앱 잠금 켜짐 | 제목은 상태만, 본문 없음. 잠금을 켤 때 떠 있는 것은 지금처럼 모두 지운다 |
| 잠금 화면 | `VISIBILITY_PRIVATE`, 공개 판은 상태만 |
| 로그아웃·계정 전환 | 지금의 `leaveDevice` `cancelAll` |
| FCM 없는 셀프호스팅 | 앱 프로세스가 살아 있는 동안 소켓으로 갱신한다. `end` 를 놓쳤으면 다시 붙어 받은 작업 카드가 끝난 상태일 때 지운다. 그 전에는 8시간 뒤 사라진다 |

### 설정

알림 화면에 「작업 진행」 스위치를 더한다. 지금 스위치와 같은 동작이고, 기기에서 채널이 꺼져 있으면 설정을 여는 줄이다.

### 문구

| 자리 | ko | en | ja |
|---|---|---|---|
| 채널, 설정 스위치 | 작업 진행 | Task progress | 作業の進行 |
| `running`(숨김 제목) | 작업 중 | Working | 作業中 |
| `input` | 입력이 필요해요 | Input needed | 入力が必要です |
| `approval` | 허락이 필요해요 | Permission needed | 許可が必要です |
| `done` | 작업을 마쳤어요 | Task finished | 作業が終わりました |
| `failed` | 하지 못했어요 | Couldn’t do it | できませんでした |

`running` 은 제목=작업 제목, 본문=`body`. 나머지는 제목=상태 문구, 본문=작업 제목.

## 4. 시험

고치기 전에 실패하는 시험을 먼저 넣고 `test-speed-budget` 을 따른다. 고정 대기를 넣지 않고 CI 잡을 늘리지 않는다.

| 티켓 | 시험 |
|---|---|
| 1 서버 | 옛 데이터에 `0057`, 15초 전 끝난 작업은 0건(시간을 당긴다), 단계 15초·60번 상한, 상태 변화는 상한 밖, 띄우지 않은 작업의 `end` 0건, `task_progress=false` 기기 제외, 「작업 진행」·「모든 알림」 끔, 끈 뒤에도 `end` 와 번역, 조용한 시간 자동화 0건, `dismissAt` 두 값, 로그인 카드 앞 말풍선 한 번(`wrong_password` 는 0) |
| 2 앱 카드 | 목록 호스트의 이름, 하위·접미사·닮은 호스트는 기본, 접었다 펴도 값 유지·재구성 뒤 접힘 유지, 펼침 메뉴의 `forgot`·`closed`, 눈 버튼, 보호 문구(로그인·카드·값·맡기기), 읽을 이름, 200% 글자·어두운 화면 화면 그림, ja·en 문구 |
| 3 앱 알림 | Robolectric: 상태마다 제목·본문·색, 낮은 `seq` 버림, 지운 작업 다시 안 띄움, `dismissAt` 지남, 앱 잠금·공개 판, 채널 `IMPORTANCE_LOW`, 끝난 작업 카드로 지움, 로그아웃 뒤 0건, `taskProgress` 등록 값, 누른 도착지 |

스테이징 항목은 `check.mjs` 에 하나: 긴 가짜 작업에서 소켓의 `task_progress` `running` → `done`.

## 5. 티켓

```mermaid
flowchart LR
  S[1 서버] --> N[3 앱 알림]
  C[2 앱 카드]
```

| 티켓 | 맡는 곳 |
|---|---|
| 1 서버 | `0057`, 프로토콜 타입, `push.ts`·`gate.ts`, `sendTaskProgress` 와 부르는 곳, `routes/devices.ts`·`settings.ts`·`/v1/me`·features, 로그인 카드 앞 말풍선, `VAULT_GUIDES`, i18n 표, 스테이징 |
| 2 앱 카드 | `VaultCards.kt`, `SecureInput.kt`, 서비스 목록, 문자열 |
| 3 앱 알림 | `app/push`, 매니페스트, 토큰 등록 값, 알림 설정 스위치, 문자열 |

1 과 2 는 함께 돌린다. 3 은 1 다음이다.

## 6. 대표가 할 일

없음.

## 7. 범위 밖

- 아이폰 실시간 현황(#1041)
- 진행률·단계 점, 알림의 채팅 버튼
- 상표 아이콘 그림, 파비콘 가져오기
- 새 로그인 방법 고르기 카드, Passkey
