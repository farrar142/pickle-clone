# 열두째 조각: 작업 엔진

작업 루프(`server/apps/worker/src/task.ts` 와 `loop/`)를 LangGraph 그래프로 옮긴다. 채팅 차례(`turn.ts`)는 그대로다. 사용자에게 보이는 동작은 바뀌지 않는다. 이슈는 우산 #943 아래 #937~#942 다.

## 1. 단계

| 단계 | 내용 | 배포 뒤 새 작업 | 되돌리기 | 다음으로 가는 조건 |
|---|---|---|---|---|
| 0 (#937) | `tasks.engine` 칸, 엔진 확인 | loop | 코드를 되돌린다. 칸은 둔다 | 모든 worker 가 이 버전 |
| 1 (#938) | `execute()` 쪼개기 | loop | 코드를 되돌린다 | 멈춰 있던 작업이 이어진다 |
| 2 (#939) | 그래프 엔진, 체크포인트 표, 청소 트리거, 스테이징 확인 명령 | loop | 코드를 되돌린다. 표·트리거는 둔다 | 두 엔진의 CI 통과 |
| 3 (#940) | 시험 계정만 graph | 목록의 계정만 graph | 설정을 `off` 로 | 스테이징에서 대기 종류마다 확인한다(§11 의 1) |
| 4 (#941) | 모든 새 작업 graph | graph | 설정을 `off` 로 | §11 |
| 5 (#942) | 옛 루프 지우기 | graph | 4단계 버전으로 되돌린다(§11) | |

DB 변화는 모두 더하기다. 칸, 표, 트리거를 지우는 되돌리기는 하지 않는다.

graph 작업이 하나라도 끝나지 않은 동안에는 그래프 코드를 되돌리지 않는다. 설정을 `off` 로 해 새 작업만 막고, 아래가 0 이 된 뒤 되돌린다.

```sql
select count(*) from tasks where engine = 'graph' and status not in ('succeeded', 'failed');
```

그래도 먼저 되돌려야 하면 0단계의 엔진 확인이 job 이 그 작업을 집을 때 분명한 실패로 닫는다. 대기 중인 작업은 답이 올 때까지 대기로 남는다.

## 2. 엔진 칸과 설정

`tasks.engine` 은 `text` 이고 비어 있을 수 있다. 값은 `loop`, `graph` 다.

- 작업을 처음 집는 job 이 `queued → provisioning` 으로 바꾸는 같은 문장에서 `engine = coalesce(engine, 고른 값)` 으로 적는다. 작업을 만드는 곳(대화, 예약, 자동화, 부탁)은 고치지 않는다.
- 비어 있는데 `resume` 이 있거나 `task_steps` 가 있으면 앞 버전이 돌리던 작업이므로 `loop` 다.
- 한 번 적은 값은 바꾸지 않는다. 내 PC 로 옮겨 `pc-task` 큐에 다시 서도 같다. 예외는 5단계 코드가 `loop` 작업을 이어받을 때 하나다(§11).

설정은 `TASK_GRAPH_USER_IDS` 하나다. `PC_USER_IDS` 와 같은 쉼표 목록이다.

| 값 | 새 작업의 엔진 |
|---|---|
| 없음·빈 값 | 코드의 기본값. 2·3단계는 loop, 4단계부터 graph |
| `off` | loop |
| 사용자 id 목록 | 목록의 사용자만 graph |
| `*` | 모두 graph |

`.env` 를 고치지 않은 설치는 코드의 기본값을 따른다.

0단계의 worker 는 `loop` 와 빈 값만 돌린다. 다른 값이면 도구를 하나도 부르지 않고 `failed` 로 닫고 `task_engine_unsupported` 를 기록한다.

## 3. 그래프

상태는 [`loop/state.ts`](../../server/apps/worker/src/loop/state.ts) 의 선언을 따른다.

- `saved` 로 선언한 값이 채널이 된다. 채널 값은 `tasks.resume` 처럼 JSON 으로 옮겨지는 꼴(결과 파일은 목록, 시각은 ISO 글)만 쓴다.
- 대기를 건너야 하는 `resume.results`, `resume.pc`, `resume.state.vaultMark` 도 채널이다.
- `handoff` 는 지금처럼 작업이 끝날 때까지 남는다(도구들이 첫 말을 읽는다). graph 작업의 `tasks.resume` 은 비어 있다.
- `job` 으로 선언한 값과 컴퓨터·로그인 상태(`desk.ts`)는 채널이 아니다. job 하나가 메모리에 쥔다.
- job 은 `State` 객체 하나를 쥔다. 노드는 그 객체를 고친 뒤 채널로 내보내고, 도는 중의 오류·그만두기를 마무리하는 길(`fail`, `finishStopped`)은 그 객체를 읽는다.

```mermaid
stateDiagram-v2
    [*] --> enter
    enter --> think
    think --> tool
    tool --> think
    think --> ask
    ask --> think: 카드를 열지 않는다
    think --> takeover
    takeover --> think
    ask --> pause: 카드를 연다
    takeover --> pause: 화면을 넘긴다
    tool --> pause: 확인 카드, PC 대기
    pause --> think: 답
    pause --> tool: 답(PC 호출 다시)
    pause --> finish: 답으로 끝난다
    tool --> end_job: 내 PC 로 옮긴다
    takeover --> end_job: 그만두라는 말, 작업이 닫혔다
    think --> finish
    finish --> [*]
    end_job --> [*]
```

- 노드 안의 일은 1단계의 단계 함수다. 다음 노드는 `route()` 가 고른다. 지금 루프의 `end` 는 그래프의 출구 `end_job` 이다.
- `interrupt()` 는 `pause` 노드의 첫 문장이다. 이어 갈 때 노드 전체가 다시 돌기 때문에 그 앞에 바깥에 남는 일을 두지 않는다.
- `interrupt` 값은 `{ kind, callId }` 뿐이다. 글은 싣지 않는다.

### 이어 가기

새 job 은 컴퓨터를 열기(`openSession`) 전에 `getState` 로 채널을 읽어 `tasks.resume` 과 같은 꼴(`d.resume`)을 채운다. `restoreEarly`, `restoreMark`, `vaultMark()` 는 그 값을 쓴다.

`pause` 는 `Command({ resume })` 로 지난다.

| 값 | 때 |
|---|---|
| `{ requestId }` | 답이 왔다. 쥔 채 받았든 새 job 이든 `applyAnswer` 가 처리한다 |
| `{ refused }` | 카드를 열 수 없었다(한도, 그만두라는 말). 값은 모델에 줄 오류 글이다. PC 대기면 남은 호출 모두가 그 글을 받는다 |

새 job 이면 `pause` 가 `loop/restore.ts` 가 하는 일을 마저 한다.

- 재개 알림 말(`resumeNotice`)과 입력 결과의 「이었다」 글
- `seq` 는 마지막 단계 순번보다 작아지지 않는다. `everTouched` 에 `touchedAfterAnswer` 를 합친다
- PC 대기: 만료·거절의 `StoppedError`·`PcOfflineError`, 고른 PC 쓰기, 승인 원문 가리기
- `early` 가 아닌 `saved` 값을 모두 되살린다. PC 대기와 허락·입력 대기가 같다

직접 조작은 새 job 의 재개가 없다. 쥔 채 끝나거나, 내려가면 `takeover_lost` 다.

## 4. 카드와 체크포인트를 한 트랜잭션에

그래프에는 `PostgresSaver` 를 바로 주지 않는다. 도는 동안은 메모리에 적고, 멈춘 뒤 카드를 여는 트랜잭션 안에서 한 번에 옮긴다.

```mermaid
sequenceDiagram
    participant W as worker
    participant G as 그래프
    participant M as 메모리 saver
    participant DB as Postgres
    W->>G: invoke(durability: exit)
    G->>M: put · putWrites
    G-->>W: interrupt
    W->>DB: BEGIN
    W->>DB: 상태 전이, 요청 행, 카드, 단계
    W->>DB: 체크포인트 옮기기, 옛 것 지우기
    W->>DB: COMMIT
    W-->>W: 쥐고 기다리거나 job 을 끝낸다
```

- 메모리 saver 는 `put`·`putWrites` 를 부른 순서(`putWrites` 다음 `put`)대로 적어 둔다. 인자는 부를 때 복사한다(단계 함수가 `messages` 를 제자리에서 고친다). `getTuple` 은 메모리에 없으면 Postgres 에서 읽는다.
- 옮길 때는 트랜잭션의 연결에 묶은 `PostgresSaver` 를 만들어 적어 둔 호출을 다시 부른다. 라이브러리가 스스로 여는 `BEGIN`·`COMMIT` 은 넘긴다. `prune` 의 `BEGIN ISOLATION LEVEL REPEATABLE READ` 도 넘어가며, 작업 행을 잠근 한 쓰기라 해가 없다.
- 적어 둔 호출은 **커밋이 성공한 뒤에만** 비운다. 거절·되돌림에는 남긴다. 저장은 직전에 읽은 체크포인트와 달라진 채널만 싣기 때문에, 버리면 그 채널이 오류 없이 빈 값이 된다.

```ts
const bound = {
  query: (...a) => client.query(...a),
  connect: async () => ({
    query: (text, params) => (/^(BEGIN|COMMIT|ROLLBACK)/.test(text) ? Promise.resolve({ rows: [] }) : client.query(text, params)),
    release() {},
  }),
};
const saver = new PostgresSaver(bound, undefined, { schema: 'public' });
```

- 연결은 `db.$client.connect()` 로 받고 `drizzle(client).transaction()` 을 연다. `openWait`·`openTakeover` 는 `tasks.resume` 을 적던 자리에서 이 옮기기를 부른다.
- 카드를 열 수 없으면 Postgres 에 아무것도 적지 않고 메모리의 체크포인트에서 `{ refused }` 로 잇는다(§3).

langgraph 1.8.2 · checkpoint-postgres 1.2.0 · PostgreSQL 18 로 작은 그래프를 돌려 확인한 것:

| 시험 | 결과 |
|---|---|
| 옮긴 뒤 트랜잭션을 되돌린다 | 세 표 모두 0행 |
| 커밋한다 | 체크포인트가 남고 새 saver 로 이어진다 |
| 메모리에서 두 번 답한 뒤 세 번째 멈춤만 옮긴다 | 새 saver 로 읽은 이력이 온전하다 |
| 옮기며 글을 가리고 `prune(keep_latest)` | 가리기 전 글이 `checkpoint_blobs` 에 없고 체크포인트는 1개 |

이 네 가지와 「거절 → 다음 멈춤 → 새 saver 로 채널 전체 비교」를 2단계에서 `openWait` 를 거치는 시험으로 남긴다. 라이브러리가 트랜잭션을 여는 방식을 바꾸면 첫 시험이 걸린다.

## 5. 저장 시점과 도중에 죽은 작업

- 체크포인트는 멈출 때만 남는다. 도는 중에는 Postgres 에 아무것도 적지 않는다.
- `running` 에서 죽은 작업은 지금처럼 `failed(interrupted)` 로 닫는다. 앞서 남은 체크포인트에서 다시 돌리지 않는다.
- `provisioning` 에서 죽은 작업은 도구를 실행하기 전이라 되돌린다. 「이어 갈 것이 있다」는 엔진과 무관하게 `tasks.resume` 이 있거나 체크포인트 행이 있는 것이다. 그러면 `awaiting_permission` 이다(`recovery.ts`).
- 내 PC 로 옮길 때는 `handoff.moved` 를 적는 같은 트랜잭션에서 그 작업의 체크포인트를 지운다. 옮긴 작업은 `handoff` 에서 새 그래프로 시작한다. `handoff.moved` 에 싣는 값은 `saved` 선언의 `moved` 가 정한다.
- 저장 방식 `sync` 는 이 조각에 없다.

## 6. 저장하는 글, 청소, 사용자 자료

가리기는 옮기는 곳 한 곳에서 한다. `put` 의 채널 값과 `putWrites` 의 값에 `tasks.resume` 과 같은 처리를 한다.

| 채널 | 처리 |
|---|---|
| `messages` | `shrinkHistory(hideScreen(…))` |
| `results` | 화면 도구의 결과는 `SCREEN_HIDDEN` |
| 그 밖 | 그대로 |

메모리의 상태는 가리지 않으므로 쥔 채 답을 받으면 지금처럼 원문으로 잇는다. 노드 오류는 메모리에만 남고 Postgres 에 옮기지 않는다. 라이브러리의 오류 글에는 채널 값이 실릴 수 있어, 그래프의 오류는 이름과 코드만 로그에 남긴다.

청소는 `tasks` 의 트리거 하나가 한다. `thread_id` 는 작업 id 다.

```sql
create function drop_task_checkpoints() returns trigger language plpgsql as $$
begin
  delete from checkpoint_writes where thread_id = old.id::text;
  delete from checkpoint_blobs where thread_id = old.id::text;
  delete from checkpoints where thread_id = old.id::text;
  return null;
end $$;

create trigger tasks_done_drop_checkpoints after update of status on tasks
  for each row when (new.status in ('succeeded', 'failed')) execute function drop_task_checkpoints();
create trigger tasks_delete_drop_checkpoints after delete on tasks
  for each row execute function drop_task_checkpoints();
```

- 작업이 끝날 때: `tasks.resume`·`handoff` 를 비우는 것과 같은 때다. `transitionTask` 를 거치지 않는 갱신도 잡는다.
- 탈퇴·계정 삭제: `users → tasks` 의 cascade 삭제가 트리거를 부른다.
- 멈춰 있는 동안: 옮길 때마다 옛 체크포인트를 지워 작업마다 마지막 하나만 남긴다.
- 자료 지우기(기억 삭제 등)가 작업 이력에 미치는 범위는 `tasks.resume` 과 같다.

## 7. 표와 마이그레이션

`checkpoint_migrations`, `checkpoints`, `checkpoint_blobs`, `checkpoint_writes` 를 `public` 스키마에 drizzle 마이그레이션으로 만든다. SQL 은 라이브러리의 마이그레이션 목록을 옮기고, `checkpoint_migrations.v` 에 0~5 를 넣는다. 실행 중에 `setup()` 을 부르지 않는다.

라이브러리 네 개(`@langchain/langgraph`, `-checkpoint`, `-checkpoint-postgres`, `@langchain/core`)는 정확한 버전으로 고정한다.

표 모양 시험: 시험 DB 의 빈 스키마에 `setup()` 을 불러 만든 것과 drizzle 이 만든 `public` 의 것을 비교한다.

- `information_schema.columns` 의 이름·형·null 여부·기본값
- 기본 키
- `checkpoint_migrations` 의 행 수

버전을 올려 어느 하나가 달라지면 시험이 실패하고, 새 drizzle 마이그레이션을 더해야 통과한다.

## 8. 이름이 바뀌면 CI 가 막는다

멈춘 체크포인트는 코드 버전을 갖지 않는다. 노드 이름이나 채널 이름이 바뀌면 오류 없이 값이 빠지거나 아무것도 돌지 않을 수 있다.

| 막는 것 | 방법 |
|---|---|
| 노드·채널 이름, 간선 변경 | 컴파일한 그래프의 노드·채널·간선을 시험에 적은 목록과 비교한다 |
| 읽지 못하거나 값이 빠지는 옛 체크포인트 | 대기 종류마다 네 표의 행을 고정 자료로 남긴다. 읽은 채널 값 전체를 기대값과 비교하고, 이어 간 뒤의 모델 입력·단계 순번·결과 파일을 단언한다. 고정 자료는 다시 만들지 않고 더하기만 한다. 직접 조작은 컴퓨터를 내려놓지 않아 저장에서 잇는 길이 없으므로 읽은 값과 쥔 job 의 마무리만 본다 |
| 옮기며 빠진 채널 | `channel_versions` 의 값 채널마다 blob 행이 있는지 옮긴 직후와 재개 전에 확인한다 |
| 시간 초과 | PC 만료, 인증번호 만료, 직접 조작 시간 넘김마다 graph 시험을 둔다 |
| 값 가리기 | 「입력 뒤 내렸다 이어도 값이 가려진다」를 두 엔진에서 시험한다 |

채널은 기본값이 있는 것을 더할 수만 있다. 재개 전 검사는 저장한 때의 채널(`channel_versions`)을 기준으로 하고, 처음부터 있던 채널(`FIRST_CHANNELS`)은 늘 있어야 한다. 더한 채널은 처음 값으로 잇는다. 옛 worker 는 새 채널이 실린 체크포인트를 실패로 닫으므로, 채널을 처음 더해 배포할 때는 옛 worker 를 모두 내린 뒤 새것을 띄운다. 모양이 맞지 않게 바꿔야 하면 새 엔진 값(`graph2`)을 만들고 옛 그래프를 그 작업이 끝날 때까지 둔다.

2단계부터 CI 는 작업 루프 시험 파일을 두 번 돌린다. 시험 템플릿 DB 의 `tasks.engine` 기본값은 첫 번째가 `loop`, `TEST_TASK_ENGINE=graph` 인 두 번째가 `graph` 다(채팅이 만드는 작업도 그 엔진으로 돈다).

### 엔진을 잘못 탄 작업

| 상황 | 처리 |
|---|---|
| 모르는 `engine` 값 | `failed` |
| 재개인데 `graph` 작업에 체크포인트도 `tasks.resume` 도 없다 | `failed` |
| 체크포인트의 다음 노드가 `pause` 가 아니거나 `callId` 가 요청과 다르다 | `failed` |
| 체크포인트에 모르는 채널이 있거나 저장한 값 채널의 blob 행이 없다 | `failed` |
| `invoke` 가 끝났는데 `finish`·`interrupt`·`end_job` 어느 것도 지나지 않았다 | `failed` |

모두 도구를 부르기 전에(마지막 줄은 뒤에) 확인하고 `task_engine_mismatch` 와 까닭을 기록한다. 작업은 끝난 상태, 대기 상태, `queued`(내 PC 로 옮김) 가운데 하나로만 job 을 떠난다.

엔진을 고르거나 체크포인트를 읽다 난 그 밖의 오류는 작업 상태를 옮기지 않는다. `task_read_deferred` 를 기록하고 job 을 간격을 늘려(상한 1분) 미뤘다 다시 한다. 읽힐 때까지 이어지고 카드는 그 전 상태로 남는다. 그만두라는 말이 오면 닫는다.

## 9. 바깥 추적

`@langchain/core` 는 `LANGSMITH_TRACING`, `LANGSMITH_TRACING_V2`, `LANGCHAIN_TRACING_V2` 가 `true` 이거나 `LANGCHAIN_TRACING` 에 값이 있으면 실행 내용을 바깥으로 보낸다. `LANGCHAIN_VERBOSE` 는 내용을 로그에 찍는다.

- worker 는 시작할 때, 그래프를 만들기 전에 `LANGSMITH_`·`LANGCHAIN_` 으로 시작하는 환경변수를 모두 지운다. `false` 로 두지 않는다.
- 시험: 위 변수를 켜고 `LANGSMITH_ENDPOINT` 를 시험이 띄운 로컬 서버로 둔 채 그래프 작업을 끝까지 돌려, `awaitAllCallbacks()` 로 배경 콜백을 비운 뒤 받은 요청이 0 인지 본다.

## 10. 배포

`deploy.sh` 는 마이그레이션을 적용하고, 옛 worker 를 내린 뒤 새것을 띄운다. worker 를 여럿 두는 설치에서는 옛 버전과 새 버전이 잠깐 함께 돌 수 있다.

- 마이그레이션은 옛 worker 가 도는 동안 적용된다. 모두 더하기라 옛 코드는 그대로 돈다.
- graph 작업이 처음 생기는 3단계는 설정만 바꾼다. 2단계 버전이 모든 worker 에 올라간 뒤에 한다.
- 4단계에서 새 worker 가 만든 graph 작업을 3단계 worker 가 집어도 그래프 코드가 있어 돌릴 수 있다.

## 11. 옛 루프를 지우는 조건

1. 스테이징: 대기 종류마다 쥔 채 답, 내렸다 답, 카드 거절 뒤 계속, **멈춘 상태에서 새로 배포한 뒤** 답. 입력 대기는 값 가리기까지 본다. 직접 조작은 「쥔 채 끝냄」과 「내려가면 `takeover_lost`」다. 명령은 `scripts/staging/` 에 둔다.
2. 운영: graph 로 끝난 작업 20건 가운데 카드로 멈췄다 이어 끝난 것이 5건 이상이고, 엔진 때문의 실패와 `task_engine_mismatch` 가 0 이다(대기 중인 작업 포함).
3. 지우기 직전: 아래가 0 이다. 2·3 은 `deploy/check-task-engine.sh` 가 본다.

```sql
select count(*) from tasks t
where t.engine = 'graph' and t.status = 'awaiting_permission' and t.resume is null
  and not exists (select 1 from checkpoints c where c.thread_id = t.id::text);
```

4단계보다 옛 worker 가 남아 있지 않아야 5단계를 올린다.

허락·입력 대기에는 만료가 없어 loop 작업이 0 이 되기를 기다리지 않는다. 마이그레이션은 엔진 값을 바꾸지 않는다. 손으로 할 일은 없다.

graph 경로는 이어 갈 것을 **체크포인트 → `tasks.resume` → `handoff`** 순으로 읽는다. `tasks.resume` 은 1단계의 복원 코드(`loop/restore.ts`)로 읽어 `pause` 뒤에서 시작하고, 다시 멈추면 체크포인트가 남고 `tasks.resume` 은 비운다. 1단계의 고정 자료(`tests/fixtures/tasksResume.json`)로 이 길을 시험한다. 5단계 코드는 `loop` 나 빈 값인 작업을 이어받을 때 `engine` 을 `graph` 로 적는다.

이 읽는 순서는 4단계에 먼저 넣는다. 5단계 뒤 4단계 버전으로 되돌려도 그 작업이 이어진다.

## 12. 포크해 운영할 때

`git pull` 뒤 `./start.sh` 만 다시 실행하면 된다.

- 새 환경변수를 적지 않아도 된다. `.env.example` 의 `TASK_GRAPH_USER_IDS` 는 비워 둔다.
- 표와 트리거는 `migrate` 가 만든다.
- 단계를 건너뛰고 올려도 마이그레이션이 차례로 적용되고, 멈춰 있던 작업은 §2 의 규칙과 §11 의 읽는 순서로 이어진다.
