import { and, eq, ne } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { LauncherError } from '@pickle/computer';
import { peerErrands, type Db, tasks } from '@pickle/db';
import { logFailure, isComputerToolName, type ModelRouter } from '@pickle/agent';
import type { LoginStateStore, SecretVault } from '@pickle/vault';
import type { ObjectStore } from '@pickle/storage';
import { isSuspended, publishStatus, reportPeerTask, isConnected } from '@pickle/events';
import type { ComputerProvider } from '../computer/computer.js';
import { STARTING_LABEL } from '@pickle/core/base/texts.js';
import { pendingInterrupt, takeCancel, type ResumeQueue } from '@pickle/core/task/interrupt.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { NAVER_SETUP } from '@pickle/protocol';
import { loadLoginTask, loadTaskTools, type Features } from '@pickle/core/base/feature.js';
import type { PaymentWallet } from '@pickle/core/purchase/wallet.js';
import type { FileExtractor } from '@pickle/core/base/fileExtractor.js';
import { isResumable, markReleased, type PermissionLimits } from '@pickle/core/task/permission.js';
import type { McpSettings } from '@pickle/core/mcp/servers.js';
import { runMcpFind } from './mcpFind.js';
import { runNaverSetup } from './naverSetup.js';
import { releasePc, type PcDeps } from '../pc/pc.js';
import { discardOneTime } from '../purchase/vaultFill.js';
import type { PushSender } from '@pickle/core/notify/push.js';
import { followRun, usedComputer } from '@pickle/core/schedule/taskRun.js';
import type { LiveDeps } from '../task/takeover.js';
import type { TaskCardState } from '@pickle/events';
import { loginRun } from './loop/login.js';
import { openLogin } from './loop/loginOpen.js';
import { ComputerOpenError, EngineMismatchError, EngineUnsupportedError, ReadDeferred, SeatFullError, StoppedError } from './loop/base.js';
import { engineFor, GRAPH_ENGINE } from './graph/engine.js';
import { graphRun } from './graph/run.js';
import { openDesk } from './loop/desk.js';
import { fail, finishStopped } from './loop/finish.js';
import { restoreEarly } from './loop/restore.js';
import { freshState } from './loop/state.js';

export { DEFAULT_LOGIN_STATE_SAVE_MS, DEFAULT_MAX_STEPS, DEFAULT_STALL_MS, DEFAULT_START_STALL_MS, StalledError } from './loop/base.js';

import type { Handoff } from '@pickle/core/task/handoff.js';

export type { Handoff };

export interface TaskDeps {
  /** 여섯째 조각 기능의 도구. */
  features?: Features;
  /** MCP 설정(주소 찾기 작업이 쓴다). 없으면 환경값에서 읽은 것. 시험에서 바꾼다. */
  mcp?: McpSettings;
  db: Db;
  redis: Redis;
  router: ModelRouter;
  computer: ComputerProvider;
  /** 결과 md 를 보관할 객체 저장소. 없으면 결과 파일은 보관하지 않는다(답 말풍선만). */
  store?: ObjectStore;
  /** PDF·문서·zip 을 여는 곳(명세 15 §3.6). 없으면 사진만 연다. */
  extractor?: FileExtractor;
  /** 이 시간 안에 모델 호출·도구 실행 하나가 끝나지 않으면 멈춘 것(기본 5분). 시험에서 당긴다. */
  stallMs?: number;
  /** 컴퓨터를 내리기 전 로그인 상태 저장 한도(기본 5초). */
  loginStateSaveMs?: number;
  /** 연결 작업의 모델이 멈춘 뒤 되돌아오기를 기다리는 한도. 없으면 `LATE_REDIRECT_MS`. */
  lateRedirectMs?: number;
  /** 첫 단계 앞의 도구 실행 한도(기본 1분, `stallMs` 보다 길지 않다). 넘으면 새 컨테이너로 한 번 더 한다. */
  startStallMs?: number;
  /** 한 작업의 최대 도구 호출 수. */
  maxSteps?: number;
  maxModelCalls?: number;
  /** 작업 끝(성공·실패)·허락 요청 푸시 발송기. 없으면 보내지 않는다. */
  push?: PushSender;
  now?: () => Date;
  /** 허락 요청 한도와 다시 읽는 간격. */
  permission?: Partial<PermissionLimits>;
  /** 컨테이너를 쥔 대기가 열렸다: 줄에 선 일이 있으면 비켜야 할 수 있다. */
  onHeld?: () => void;
  /** worker 가 내려가는 중(SIGTERM): 허락을 기다리는 job 은 컨테이너를 내리고 끝낸다. */
  stop?: AbortSignal;
  /** 비밀 보관. 없으면 비밀 도구를 모델에 보이지 않는다. */
  vault?: SecretVault;
  /** 외부 간편결제. 실제 구현이 없어 배포는 넣지 않는다. 없으면 결제 카드에 선택지가 없다. */
  wallet?: PaymentWallet;
  /** 간편결제 승인을 기다리는 시간(기본 3분). 시험에서 당긴다. */
  walletTimeoutMs?: number;
  /** 보안 서버에 다시 해 보기까지(기본 2초). */
  vaultRetryMs?: number;
  /** 저장한 로그인 상태. 그 도메인으로 처음 갈 때 되살린다. */
  loginStates?: LoginStateStore;
  /** 인증번호 카드가 만료됐을 때 재개를 바로 줄 세운다. */
  resumeQueue?: ResumeQueue;
  /** 브라우저 직접 조작. 없으면 도구를 모델에 보이지 않는다. */
  live?: LiveDeps;
  /** 내 PC 작업. 없으면(`PC_ENABLED=0`) `use_pc` 를 주지 않는다. */
  pc?: PcDeps;
  /** 서버 작업을 `pc-task` 큐로 옮긴다. */
  pcQueue?: { enqueue(taskId: string, userId: string): Promise<void> };
}

/**
 * 칸이 다 찼을 때 job 을 미룰 수 있는 부르는 쪽. 처음 여는 컴퓨터가 `busy` 면 작업을 시작 전 상태로 되돌리고 `'busy'` 를 낸다.
 * `waiting`: 이미 미뤄 둔 작업의 다시 하기(카드를 「준비 중」으로 바꿨다 되돌리지 않는다). `giveUp`: 더 미루지 않고 실패로 닫는다.
 */
export interface BusyWait {
  waiting: boolean;
  giveUp: boolean;
  /** 사용자의 컴퓨터와 칸을 잡는다. 못 잡으면 그 까닭(`mine`·`full`). 잡은 것은 job 이 끝날 때 놓는다. */
  take: () => Promise<'mine' | 'full' | null>;
}

/** 칸이 없어 작업이 줄에 남았다: `busy` 는 launcher, `full` 은 이 worker 의 칸. */
export type NoSlot = 'busy' | 'full' | 'mine';

/**
 * computer 큐 작업 하나(명세 §8·§9). queued 가 아니면(이미 돌았거나 닫힘) 아무것도 하지 않는다.
 * 어떤 길로 끝나도 컴퓨터는 내리고, 실패하면 카드·안내 말풍선·오류 코드를 남긴다.
 */
export function runTask(deps: TaskDeps, taskId: string): Promise<void>;
export function runTask(deps: TaskDeps, taskId: string, busy: BusyWait): Promise<NoSlot | void>;
export async function runTask(deps: TaskDeps, taskId: string, busy?: BusyWait): Promise<NoSlot | void> {
  return executeAndReport(deps, taskId, null, busy);
}

/**
 * 컨테이너를 내린 뒤에 온 답으로 이어 간다(둘째 조각 명세 §8 「재개」). 사용자 락을 얻은 채 부른다.
 * 재개 대상이 아니면(이미 이어 갔거나 끝남) 아무것도 하지 않는다.
 */
export function resumeTask(deps: TaskDeps, taskId: string, requestId: string): Promise<void>;
export function resumeTask(deps: TaskDeps, taskId: string, requestId: string, busy: BusyWait): Promise<NoSlot | void>;
export async function resumeTask(deps: TaskDeps, taskId: string, requestId: string, busy?: BusyWait): Promise<NoSlot | void> {
  if (!(await isResumable(deps.db, taskId, requestId))) return;
  return executeAndReport(deps, taskId, requestId, busy);
}

/** 부탁 작업이 끝났으면 요청자에게 마쳤는지만 알린다(부탁 작업이 아니면 아무것도 하지 않는다). */
/** 이 작업이 손을 뗀 뒤의 상태 줄: 사용자의 다른 작업이 함께 돌고 있으면 그 제목을 남긴다. */
async function publishOtherStatus({ db, redis }: TaskDeps, userId: string, taskId: string): Promise<void> {
  const [other] = await db.select({ title: tasks.title }).from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.status, 'running'), ne(tasks.id, taskId))).limit(1);
  await publishStatus(redis, userId, other?.title ?? null);
}

async function executeAndReport(deps: TaskDeps, taskId: string, resumeRequestId: string | null, busy?: BusyWait): Promise<NoSlot | void> {
  const out = await execute(deps, taskId, resumeRequestId, busy);
  if (deps.pc) await releasePc(deps.db, deps.pc, taskId).catch((e) => logFailure('pc_not_released', { taskId }, e));
  if (deps.features) await followRun(deps.features.deps, taskId).catch((e) => logFailure('schedule_run_not_followed', { taskId }, e));
  await reportPeerTask(deps, taskId).catch((e) => logFailure('peer_task_not_reported', { taskId }, e));
  return out;
}

async function execute(deps: TaskDeps, taskId: string, resumeRequestId: string | null, busy?: BusyWait): Promise<NoSlot | void> {
  const { db, redis } = deps;
  const s = freshState();
  const d = await openDesk(deps, taskId, resumeRequestId, s, busy);
  if (!d) return;
  const { task, userId, request, pcMode, peer, vault, now } = d;
  // 작업 잠금을 얻었다는 것은 이 작업의 컨테이너를 쥔 job 이 없다는 증거다(죽은 job 이 남긴 빈 칸을 채운다).
  if (request) await markReleased(db, request.id, now());
  let graph: ReturnType<typeof graphRun> | undefined;
  let broken: { e: unknown } | undefined;
  const engine = engineFor(task.engine);
  try {
    if (engine === GRAPH_ENGINE) {
      graph = graphRun(d, s);
      // 컴퓨터를 열기 전에 되살릴 값이 여기 있다. 읽지 못한 까닭은 상태를 옮긴 뒤에 낸다.
      if (resumeRequestId) d.resume = await graph.load();
    }
  } catch (e) {
    // 이어 갈 수 없는 체크포인트만 실패로 닫는다. 읽기 오류는 상태를 그대로 두고 다시 한다(그만두라는 말이 와 있으면 닫는다).
    if (!(e instanceof EngineMismatchError) && (await pendingInterrupt(db, taskId).catch(() => null)) !== 'cancel') {
      logFailure('task_read_deferred', { taskId }, e);
      throw new ReadDeferred();
    }
    broken = { e };
  }
  restoreEarly(d, s);
  // 설정 맡기기(명세 21 §10)는 모델 없이 스크립트로 돈다.
  const setup = d.handoff?.calls[0]?.name === NAVER_SETUP;
  // 주소 찾기(명세 23 §3)는 검색·읽기 도구만 주고 따로 돈다.
  const find = !!d.handoff?.find;
  // 컴퓨터는 처음 쓸 때 연다. 첫 호출이 컴퓨터 도구이거나 컴퓨터를 쓰던 것을 이어 갈 때만 미리 연다.
  const opensFirst =
    !pcMode &&
    engine === GRAPH_ENGINE &&
    !broken &&
    // 정지한 계정의 작업은 자리도 컴퓨터도 잡지 않고 닫는다(명세 21 §16.22).
    !(await isSuspended(db, userId)) &&
    (task.mcpServerId !== null || (resumeRequestId ? await usedComputer(db, taskId) : d.runId === null && (find || (!!d.handoff?.calls[0] && (setup || isComputerToolName(d.handoff.calls[0].name))))));
  // 칸이 없으면 상태와 카드를 건드리지 않고 기다린다.
  const noSeat = opensFirst && busy ? await busy.take() : null;
  if (noSeat) return noSeat;
  try {
    if (!(await transitionTask(db, taskId, 'provisioning', { engine }))) return;
    if (!busy?.waiting) await d.patch([{ op: 'replace', path: '/status', value: 'provisioning' }]);
    // 다른 엔진의 작업은 도구를 하나도 부르지 않고 닫는다.
    if (engine !== GRAPH_ENGINE) {
      logFailure('task_engine_unsupported', { taskId, engine }, new EngineUnsupportedError());
      throw new EngineUnsupportedError();
    }
    if (broken) throw broken.e;
    if (resumeRequestId ? !d.resume : !d.handoff) throw new Error('넘겨받은 이력이 없다');
    // 컴퓨터를 열기 전에 온 그만두라는 말.
    if (await takeCancel(db, taskId)) throw new StoppedError();
    // 부탁 작업은 시작할 때와 이어 갈 때마다 연결을 확인한다.
    if (peer) {
      const [e] = task.peerErrandId ? await db.select({ a: peerErrands.requesterId, b: peerErrands.responderId }).from(peerErrands).where(eq(peerErrands.id, task.peerErrandId)) : [];
      if (!e || !(await isConnected(db, e.a, e.b))) {
        await finishStopped(d, s, false);
        return;
      }
    }

    // 재개는 같은 taskId 의 남은 흔적을 먼저 지운다.
    if (resumeRequestId && !pcMode) await deps.computer.cleanup?.({ taskId });
    if (pcMode && !d.pcAllowed) throw new Error('PC 작업을 할 수 없는 배포다');
    if (task.mcpServerId !== null) {
      const login = await loadLoginTask(deps.features, { userId, taskId, serverId: task.mcpServerId });
      // 읽지 못하면 보통 작업으로 돌리지 않는다.
      if (!login) throw new Error('연결할 서버를 읽지 못했다');
      d.login = loginRun(login, resumeRequestId !== null);
    }
    if (opensFirst) d.session = await d.openSession();
    // 경과 시간에서 허락을 기다린 시간은 뺀다.
    s.startedAt = request && task.startedAt ? new Date(task.startedAt.getTime() + (now().getTime() - request.createdAt.getTime())) : now();
    if (!(await transitionTask(db, taskId, 'running', { startedAt: s.startedAt }))) return;
    d.running = true;
    await d.follow();
    await d.patch([
      ...(resumeRequestId ? await d.whileOpen(await d.retitle()) : []),
      { op: 'replace', path: '/status', value: 'running' },
      { op: 'replace', path: '/startedAt', value: s.startedAt.toISOString() },
      { op: 'replace', path: '/currentLabel', value: STARTING_LABEL },
    ]);
    await publishStatus(redis, userId, task.title ?? null);

    if (setup) {
      await runNaverSetup(d, s);
      return;
    }
    if (find) {
      await runMcpFind(d, s);
      return;
    }
    // 부탁 작업에는 여섯째 조각의 도구를 주지 않는다(상대가 주인의 메일·일정에 닿지 않게).
    d.feature = await loadTaskTools(peer || d.login ? undefined : deps.features, { userId, taskId, outside: d.outside });
    if (d.login) await openLogin(d);
    await graph!.run();
    if (d.parked) return d.parked;
  } catch (e) {
    // 그만두라는 말이 온 작업은 그 뒤 오류가 나도 실패가 아니다.
    if (e instanceof StoppedError || (await takeCancel(db, taskId))) {
      if (!(e instanceof StoppedError)) logFailure('task_stopped_after_error', { taskId }, e);
      await finishStopped(d, s, e instanceof StoppedError);
      return;
    }
    // 칸이 찬 것은 실패가 아니라 기다릴 일이다.
    const why = e instanceof ComputerOpenError ? (e.cause instanceof SeatFullError ? e.cause.why : e.cause instanceof LauncherError && e.cause.code === 'busy' && !busy?.giveUp ? 'busy' : null) : null;
    if (busy && why && !d.running) {
      if (!(await transitionTask(db, taskId, resumeRequestId ? 'awaiting_permission' : 'queued'))) return;
      if (!busy.waiting) await d.patch([{ op: 'replace', path: '/status', value: (d.card.state as TaskCardState).status }]);
      return why;
    }
    await fail(d, s, e);
  } finally {
    // 작업이 끝났으면 남은 맡긴 값을 지운다(대기에 남은 작업의 것은 둔다).
    if (vault) await discardOneTime(db, vault, { taskId }).catch((de) => logFailure('one_time_not_discarded', { taskId }, de));
    if (d.login) await d.login.task.forget().catch((fe) => logFailure('login_server_not_dropped', { taskId }, fe));
    // 컴퓨터를 내리는 모든 길(끝·대기 중 내림·preempt)이 여기를 지난다. 브라우저가 죽었으면 남기지 못하고 넘어간다.
    await d.keepLogin();
    // 끝났든 실패했든 컴퓨터는 바로 내린다.
    if (d.session) await d.session.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
    await publishOtherStatus(deps, userId, taskId).catch(() => {});
  }
}
