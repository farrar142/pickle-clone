import { eq } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import type { Redis } from 'ioredis';
import { LauncherError } from '@pickle/computer';
import { peerErrands, type Db } from '@pickle/db';
import { logFailure, parsePermissionInput, ASK_PERMISSION, type AgentCall, type ModelRouter } from '@pickle/agent';
import type { LoginStateStore, SecretVault } from '@pickle/vault';
import type { ObjectStore } from '@pickle/storage';
import { publishStatus, reportPeerTask, isConnected } from '@pickle/events';
import type { ComputerProvider } from './computer.js';
import { STARTING_LABEL } from './texts.js';
import { pendingInterrupt, takeCancel, type ResumeQueue } from './interrupt.js';
import { transitionTask } from './taskState.js';
import { loadTaskTools, type Features } from './feature.js';
import { isResumable, markReleased, type PermissionLimits, type ResumeState } from './permission.js';
import { releasePc, type PcDeps } from './pc.js';
import { discardOneTime } from './vaultFill.js';
import { inputFormOf } from './vaultInput.js';
import type { PushSender } from './push.js';
import { followRun, usedComputer } from './schedule/taskRun.js';
import type { LiveDeps } from './takeover.js';
import type { TaskCardState } from '@pickle/events';
import { ComputerOpenError, EngineMismatchError, EngineUnsupportedError, ReadDeferred, StoppedError } from './loop/base.js';
import { engineFor, GRAPH_ENGINE, LOOP_ENGINE } from './graph/engine.js';
import { graphRun } from './graph/run.js';
import { openDesk, type Desk } from './loop/desk.js';
import { fail, finish, finishStopped } from './loop/finish.js';
import { restoreEarly, restoreRest } from './loop/restore.js';
import { route, type Step } from './loop/route.js';
import { freshState, type State } from './loop/state.js';
import { think } from './loop/think.js';
import { tools } from './loop/tool.js';
import { ask, takeover } from './loop/wait.js';

export { DEFAULT_LOGIN_STATE_SAVE_MS, DEFAULT_MAX_STEPS, DEFAULT_STALL_MS, DEFAULT_START_STALL_MS, StalledError } from './loop/base.js';

/** 대화 차례가 작업에 넘긴 것(`tasks.handoff`). */
export interface Handoff {
  /** 부탁 작업(명세 05 §8). 용건이 지워져도 제한은 남는다. 공급자는 첫 실행 때 주인의 것으로 정한다. */
  peer?: boolean;
  /** 대화 차례가 쓴 모델 공급자. 작업은 끝까지 이것만 쓴다. 비면 기본(Anthropic). */
  provider?: string;
  /** 모델 이력: 사용자 말 … 방금 모델이 도구를 부른 메시지까지. */
  messages: ModelMessage[];
  /** 아직 실행하지 않은 도구 호출. */
  calls: AgentCall[];
  /** 대화 차례의 모델 출력이 상한에 걸려 `calls` 의 입력이 잘려 있다. */
  truncated?: boolean;
  /** 대화 차례가 같은 응답에서 먼저 실행한 `set_*` 의 결과. */
  doneResults?: Array<{ call: AgentCall; ok: boolean; text: string }>;
  /** 대화 차례의 프롬프트에 넣은 확정한 약속(명세 05 §6). 작업은 부를 때마다 다시 읽는다. */
  appointments?: string[];
  /** 서버 작업이 `use_pc` 로 내 PC 에 옮겨 갈 때까지의 상태. */
  moved?: ResumeState['state'];
}

export interface TaskDeps {
  /** 여섯째 조각 기능의 도구. */
  features?: Features;
  db: Db;
  redis: Redis;
  router: ModelRouter;
  computer: ComputerProvider;
  /** 결과 md 를 보관할 객체 저장소. 없으면 결과 파일은 보관하지 않는다(답 말풍선만). */
  store?: ObjectStore;
  /** 이 시간 안에 모델 호출·도구 실행 하나가 끝나지 않으면 멈춘 것(기본 5분). 시험에서 당긴다. */
  stallMs?: number;
  /** 컴퓨터를 내리기 전 로그인 상태 저장 한도(기본 5초). */
  loginStateSaveMs?: number;
  /** 첫 단계 앞의 도구 실행 한도(기본 1분, `stallMs` 보다 길지 않다). 넘으면 새 컨테이너로 한 번 더 한다. */
  startStallMs?: number;
  /** 한 작업의 최대 도구 호출 수. */
  maxSteps?: number;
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
  /** 보안 서버에 다시 해 보기까지(기본 2초). */
  vaultRetryMs?: number;
  /** 저장한 로그인 상태. 그 도메인으로 처음 갈 때 되살린다. */
  loginStates?: LoginStateStore;
  /** 인증번호 카드가 만료됐을 때 재개를 바로 줄 세운다. */
  resumeQueue?: ResumeQueue;
  /** 브라우저 직접 조작. 없으면 도구를 모델에 보이지 않는다. */
  live?: LiveDeps;
  /** 내 PC 작업. 없거나 `PC_USER_IDS` 에 없으면 `use_pc` 를 주지 않는다. */
  pc?: PcDeps;
  /** 서버 작업을 `pc-task` 큐로 옮긴다. */
  pcQueue?: { enqueue(taskId: string, userId: string): Promise<void> };
  /** 새 작업을 graph 엔진으로 돌릴 사용자(`TASK_GRAPH_USER_IDS`). 비면 모두 graph. */
  graphUsers?: readonly string[];
}

/**
 * 칸이 다 찼을 때 job 을 미룰 수 있는 부르는 쪽. 처음 여는 컴퓨터가 `busy` 면 작업을 시작 전 상태로 되돌리고 `'busy'` 를 낸다.
 * `waiting`: 이미 미뤄 둔 작업의 다시 하기(카드를 「준비 중」으로 바꿨다 되돌리지 않는다). `giveUp`: 더 미루지 않고 실패로 닫는다.
 */
export interface BusyWait {
  waiting: boolean;
  giveUp: boolean;
}

/**
 * computer 큐 작업 하나(명세 §8·§9). queued 가 아니면(이미 돌았거나 닫힘) 아무것도 하지 않는다.
 * 어떤 길로 끝나도 컴퓨터는 내리고, 실패하면 카드·안내 말풍선·오류 코드를 남긴다.
 */
export function runTask(deps: TaskDeps, taskId: string): Promise<void>;
export function runTask(deps: TaskDeps, taskId: string, busy: BusyWait): Promise<'busy' | void>;
export async function runTask(deps: TaskDeps, taskId: string, busy?: BusyWait): Promise<'busy' | void> {
  return executeAndReport(deps, taskId, null, busy);
}

/**
 * 컨테이너를 내린 뒤에 온 답으로 이어 간다(둘째 조각 명세 §8 「재개」). 사용자 락을 얻은 채 부른다.
 * 재개 대상이 아니면(이미 이어 갔거나 끝남) 아무것도 하지 않는다.
 */
export function resumeTask(deps: TaskDeps, taskId: string, requestId: string): Promise<void>;
export function resumeTask(deps: TaskDeps, taskId: string, requestId: string, busy: BusyWait): Promise<'busy' | void>;
export async function resumeTask(deps: TaskDeps, taskId: string, requestId: string, busy?: BusyWait): Promise<'busy' | void> {
  if (!(await isResumable(deps.db, taskId, requestId))) return;
  return executeAndReport(deps, taskId, requestId, busy);
}

/** 부탁 작업이 끝났으면 요청자에게 마쳤는지만 알린다(부탁 작업이 아니면 아무것도 하지 않는다). */
async function executeAndReport(deps: TaskDeps, taskId: string, resumeRequestId: string | null, busy?: BusyWait): Promise<'busy' | void> {
  const out = await execute(deps, taskId, resumeRequestId, busy);
  if (deps.pc) await releasePc(deps.db, deps.pc, taskId).catch((e) => logFailure('pc_not_released', { taskId }, e));
  if (deps.features) await followRun(deps.features.deps, taskId).catch((e) => logFailure('schedule_run_not_followed', { taskId }, e));
  await reportPeerTask(deps, taskId).catch((e) => logFailure('peer_task_not_reported', { taskId }, e));
  return out;
}

/** 단계 하나를 돌고 다음 단계를 낸다. */
const STEPS: Record<Exclude<Step, 'pause' | 'finish' | 'end'>, (d: Desk, s: State) => Promise<Step>> = { think, tool: tools, ask, takeover };

async function runLoop(d: Desk, s: State): Promise<void> {
  await restoreRest(d, s);
  let step: Step = route(d, s);
  while (step !== 'finish' && step !== 'end') step = await STEPS[step as keyof typeof STEPS](d, s);
  if (step === 'finish') await finish(d, s);
}

/** 첫 호출이 허락 요청 하나면 컨테이너를 열지 않고 묻는다(명세 §6). */
function asksFirst(d: Desk): boolean {
  const { handoff, resumeRequestId, vault } = d;
  if (resumeRequestId || handoff!.truncated || handoff!.calls.length !== 1) return false;
  const call = handoff!.calls[0]!;
  return (call.name === ASK_PERMISSION && parsePermissionInput(call.input).ok) || (vault !== undefined && ['access', 'card'].includes(inputFormOf(call.name) ?? ''));
}

async function execute(deps: TaskDeps, taskId: string, resumeRequestId: string | null, busy?: BusyWait): Promise<'busy' | void> {
  const { db, redis } = deps;
  const s = freshState();
  const d = await openDesk(deps, taskId, resumeRequestId, s, busy);
  if (!d) return;
  const { task, userId, request, pcMode, peer, vault, now } = d;
  // 사용자 락을 얻었다는 것은 이 컨테이너를 쥔 job 이 없다는 증거다(죽은 job 이 남긴 빈 칸을 채운다).
  if (request) await markReleased(db, request.id, now());
  let graph: ReturnType<typeof graphRun> | undefined;
  let broken: { e: unknown } | undefined;
  let engine = LOOP_ENGINE;
  try {
    engine = await engineFor(db, deps.graphUsers ?? [], task);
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
  try {
    if (!(await transitionTask(db, taskId, 'provisioning', { engine }))) return;
    if (!busy?.waiting) await d.patch([{ op: 'replace', path: '/status', value: 'provisioning' }]);
    // 다른 엔진의 작업은 도구를 하나도 부르지 않고 닫는다.
    if (engine !== LOOP_ENGINE && engine !== GRAPH_ENGINE) {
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

    const askingFirst = asksFirst(d);
    // 재개는 같은 taskId 의 남은 흔적을 먼저 지운다.
    if (resumeRequestId && !pcMode) await deps.computer.cleanup?.({ taskId });
    // 예약한 작업은 컴퓨터를 처음 쓸 때 연다. 쓰던 것을 이어 갈 때만 미리 연다.
    d.lazy = d.runId !== null && !(resumeRequestId && (await usedComputer(db, taskId)));
    if (pcMode && !d.pcAllowed) throw new Error('PC 작업을 할 수 없는 배포다');
    if (!askingFirst && !d.lazy && !pcMode) d.session = await d.openSession();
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

    // 부탁 작업에는 여섯째 조각의 도구를 주지 않는다(상대가 주인의 메일·일정에 닿지 않게).
    d.feature = await loadTaskTools(peer ? undefined : deps.features, { userId, taskId });
    if (graph) await graph.run();
    else await runLoop(d, s);
  } catch (e) {
    // 그만두라는 말이 온 작업은 그 뒤 오류가 나도 실패가 아니다.
    if (e instanceof StoppedError || (await takeCancel(db, taskId))) {
      if (!(e instanceof StoppedError)) logFailure('task_stopped_after_error', { taskId }, e);
      await finishStopped(d, s, e instanceof StoppedError);
      return;
    }
    // 칸이 찬 것은 실패가 아니라 기다릴 일이다.
    if (busy && !busy.giveUp && !d.running && e instanceof ComputerOpenError && e.cause instanceof LauncherError && e.cause.code === 'busy') {
      if (!(await transitionTask(db, taskId, resumeRequestId ? 'awaiting_permission' : 'queued'))) return;
      if (!busy.waiting) await d.patch([{ op: 'replace', path: '/status', value: (d.card.state as TaskCardState).status }]);
      return 'busy';
    }
    await fail(d, s, e);
  } finally {
    // 작업이 끝났으면 남은 맡긴 값을 지운다(대기에 남은 작업의 것은 둔다).
    if (vault) await discardOneTime(db, vault, { taskId }).catch((de) => logFailure('one_time_not_discarded', { taskId }, de));
    // 컴퓨터를 내리는 모든 길(끝·대기 중 내림·preempt)이 여기를 지난다. 브라우저가 죽었으면 남기지 못하고 넘어간다.
    await d.keepLogin();
    // 끝났든 실패했든 컴퓨터는 바로 내린다.
    if (d.session) await d.session.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
    await publishStatus(redis, userId, null).catch(() => {});
  }
}
