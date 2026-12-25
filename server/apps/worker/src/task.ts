import { and, asc, eq, isNull } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import type { Redis } from 'ioredis';
import { BrowserToolError, LauncherError, PageStalledError, stepLabel, type ToolOutcome } from '@pickle/computer';
import { cards, peerErrands, permissionRequests, pickles, taskSteps, tasks, users, TAKEOVER_LOST_ERROR, type Db } from '@pickle/db';
import { buildSystemPrompt, strictAutonomy, DEFAULT_PROVIDER, pickRouter, logFailure, TRUNCATED_CALL_TEXT, computerToolSet, isComputerToolName, ASK_PERMISSION, parsePermissionInput, PERMISSION_ALONE_TEXT, permissionResultText, permissionToolSet, declineToolSet, END_DECLINED, END_DECLINED_RESULT, END_UNABLE_RESULT, saysUnable, withoutInternalMarks, LlmNotConfiguredError, ModelTimeoutError, runAgentStep, SYSTEM_BODY_FLAG, toolResultMessage, type AgentCall, type ModelRouter, INPUT_ALONE_TEXT, isVaultRequestName, parseRequestSecretInput, parseVaultFillInput, VAULT_FILL, vaultToolSet, parseRequestCodeInput, USE_PC, usePcToolSet, pcToolSet, screenToolSet, isPcOnlyToolName, REQUEST_TAKEOVER, parseTakeoverInput, takeoverToolSet, type PcTabsSupport, TAKEOVER_ALONE_TEXT, PC_TAKEOVER_DONE_TEXT, PC_TAKEOVER_DISMISSED_TEXT, PC_TAKEOVER_TIMEOUT_TEXT, TAKEOVER_CHANGED_TEXT, TAKEOVER_DISMISSED_TEXT, TAKEOVER_DONE_CLOSING_TEXT, TAKEOVER_DONE_TEXT, TAKEOVER_REFUSED_TEXT, TAKEOVER_TIMEOUT_TEXT, COMPUTER_CLOSED_TEXT } from '@pickle/agent';
import type { LoginStateStore, SecretVault, VaultRequestData } from '@pickle/vault';
import type { ObjectStore } from '@pickle/storage';
import { closeTakeover, patchCard, postMessage, publishStatus, waitNonePending, declinesOption, createPermissionCardTx, type PermissionCardState, type TaskCardState } from '@pickle/events';
import { changeInstruction } from './chatAnswer.js';
import { ResultFiles, saveResultFiles } from './artifacts.js';
import { ComputerStuckError, type ComputerProvider, type ComputerSession } from './computer.js';
import { promptState } from './promptState.js';
import { confirmedAppointments } from './appointments.js';
import { changeNotice, DECLINED_TEXT, INTERRUPTED_CALL_TEXT, STARTING_LABEL, STOP_NOTICE, stoppedText, taskFailedText, UNABLE_TEXT, START_STALLED_TEXT, withReceipts } from './texts.js';
import { ACTION_TOOLS, actionsDone, pendingInterrupt, sealTask, takeCancel, takeInterrupt, type ResumeQueue } from './interrupt.js';
import { resumeAfterLogin } from './automation/login.js';
import { keepLoginState, type ComputerLoginState } from './loginState.js';
import { transitionTask } from './taskState.js';
import { loadTaskTools, type Features } from './feature.js';
import { cardTitleOps, hasClosedCard, retitleOps } from './retitle.js';
import { shopOf, withSiteRow } from './siteRow.js';
import { answeredCardOf, askPermission, awaitAnswer, openWait, DEFAULT_PERMISSION_LIMITS, isResumable, markReleased, optionLabelOf, requestCount, type Opened, type PermissionLimits, type ResumeState, type WaitInput } from './permission.js';
import { alreadyApprovedText, covered, missingCardText, namesSavedCard, paysFor, payLabels, purchaseApproval, previousPayment, PREVIOUS_LABEL, spendApproval, spendOnPress, pressesPayButton, LIMIT_BLOCKED_TEXT, LIMIT_STOPPED_TEXT, ASK_FIRST_TEXT } from './purchase.js';
import { redactDeep } from './redact.js';
import { openCardView } from '@pickle/protocol';
import type { PcApproval } from '@pickle/pc-protocol';
import { isPcModeTool, isPcUser, isPcScreenUser, screenProgram, recordPcCommand, pcEndedText, pcStopOf, redactPcInput, redactPcRequest, runPcTool, releasePc, pcTabsOf, offerPcResume, PC_BUSY_OFFER_MS, type PcDeps, type PcRan, type PcWait } from './pc.js';
import { discardOneTime, vaultFill, type VaultFillOutcome } from './vaultFill.js';
import { askInput, expireCode, inputFormOf, inputResultText, inputTitle, toolOfForm, vaultSecrets, type InputRequest, ACCESS_ON_TEXT, ACCESS_UNKNOWN_TEXT, accessState, codeFilled, loginBlocked, inputRefused, wrongPassword, UNATTENDED_TEXT } from './vaultInput.js';
import { reportPeerTask, PEER_TASK_DONE_TEXT, PEER_TASK_NOT_DONE_TEXT, isConnected } from '@pickle/events';
import { allowPeerPress, hostOfUrl, peerPress, PEER_BLOCKED_TEXT } from './peerTask.js';
import { markTask, joinMarks, readNow, readsOutside, taskMarks } from './marks.js';
import { isScreenTool, maskScreenInput } from '@pickle/pc-protocol';
import { asOfHandoff, calledScreen, hideScreen, recentScreens, resumeNotice, SCREEN_HIDDEN, shrinkHistory } from './history.js';
import { noopPush, oneLine, type PushSender } from './push.js';
import { computerRunsOfDay, followRun, lookUpCount, automationHeading, runHeading, runOrigin, usedComputer, COMPUTER_LIMIT_TEXT, COMPUTER_RUNS_PER_DAY, LOOK_UPS_PER_RUN, LOOK_UP_LIMIT_TEXT, RUN_LIMIT_MS } from './schedule/taskRun.js';
import { awaitTakeover, CLOSING_MS, endTakeover, forgetLive, openTakeover, type LiveDeps } from './takeover.js';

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
}

type ToolResults = Parameters<typeof toolResultMessage>[0];
/** 대기를 여는 데 필요한 것. */
type Prepared = { open: (base: WaitInput) => Promise<Opened>; opened: () => Promise<void>; title: string; input: boolean; code?: boolean };

/** 확인 카드 때문에 같은 응답에서 실행하지 않은 호출에 주는 글. */
const AFTER_CONFIRM_TEXT = '카드를 넣는 곳의 확인을 먼저 받느라 실행하지 않았다.';

export const DEFAULT_STALL_MS = 5 * 60_000;
export const DEFAULT_START_STALL_MS = 60_000;
export const DEFAULT_MAX_STEPS = 40;
/** 로그인 상태 저장은 컴퓨터 자리를 쥔 채 하므로 작업 단계보다 훨씬 짧게 기다린다. */
export const DEFAULT_LOGIN_STATE_SAVE_MS = 5_000;

export class StalledError extends Error {
  constructor(
    message: string,
    /** 멈춘 자리(고정 이름). */
    readonly at: string,
  ) {
    super(message);
  }
}
/** 첫 단계를 적기 전에 새 컨테이너로 다시 해도 멈췄다. */
class StartStalledError extends StalledError {}

/** `fn` 이 `ms` 안에 끝나지 않으면 신호를 보내 멈추고 `StalledError`. */
async function withStall<T>(ms: number, at: string | (() => string), fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new StalledError(`${ms}ms 동안 진행이 없다`, typeof at === 'string' ? at : at()));
    }, ms);
  });
  try {
    return await Promise.race([fn(ac.signal), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

const errorCodeOf = (e: unknown): string =>
  e instanceof StalledError || e instanceof PageStalledError ? 'stalled' : e instanceof ModelTimeoutError ? 'model_timeout' : e instanceof LlmNotConfiguredError ? 'model_unavailable' : e instanceof StorageError ? 'storage_failed' : e instanceof StepLimitError ? 'step_limit' : e instanceof TimeLimitError ? 'time_limit' : e instanceof FileNotSavedError ? 'file_not_saved' : e instanceof NoResultError ? 'no_result' : e instanceof TakeoverLostError ? TAKEOVER_LOST_ERROR : e instanceof PcOfflineError ? 'pc_offline' : 'error';
class StepLimitError extends Error {}
/** 예약한 작업이 대기를 뺀 시간 한도를 넘겼다. */
class TimeLimitError extends Error {}
/** 직접 조작을 기다리던 화면을 잃었고 이어 갈 수 없다(SIGTERM·컨테이너 죽음). */
class TakeoverLostError extends Error {}
/** 꺼진 PC 를 하루 동안 기다렸다. */
class PcOfflineError extends Error {}
const pcPausedText = ({ type, typed }: { type: 'busy' | 'locked'; typed?: number }): string =>
  `${type === 'locked' ? 'PC 가 잠겨서' : '사용자가 PC 를 만져서'} 멈췄다.${typed === undefined ? '' : ` ${typed}자까지 적었다.`} 화면을 다시 읽은 뒤 남은 일만 이어 간다.`;
const PC_REFUSED_TEXT = '사용자가 거절해 실행하지 않았다. 같은 일을 다른 방법으로 시도하지 않는다.';
const PC_CHANGED_TEXT = '사용자가 바꿔 말해 실행하지 않았다.';
/** PC 에 흔적이 남는 도구. */
const PC_ACTION_TOOLS = ['pc_run', 'pc_delete', 'file_write', 'browser_close_tabs'];
const ACCESS_REMINDED = 'access-off';
const ACCESS_FIRST_TEXT = '허락 카드를 띄우지 않았다. 카드·연결 접근이 꺼져 있어 저장한 카드를 쓸 수 없다. request_access 를 먼저 부르고, 접근이 켜지면 허락을 묻는다.';

/** 사용자가 채팅으로 그만두라고 했다. */
/** 한도로 막힌 동작을 이만큼 부르면 작업을 끝낸다. */
const BLOCKED_ACTIONS_MAX = 3;

class StoppedError extends Error {}
/** 새 말의 판정을 기다리는 상한. 표시 자체의 수명이 더 짧다. */
const JUDGE_WAIT_MS = 60_000;
/** 문서를 쓰려 했는데(`file_write`) 하나도 남기지 못하고 끝났다. 완료로 닫지 않는다(리뷰 F1). */
class FileNotSavedError extends Error {}
/** 결과 파일이 없고 마지막 도구 단계가 실패로 끝났다 — 일을 이루지 못했는데 모델은 말로만 마무리했다(리뷰 F1′). */
class NoResultError extends Error {}
class StorageError extends Error {
  constructor(readonly cause: unknown) {
    super('결과 파일을 보관하지 못했다');
  }
}
class ComputerOpenError extends Error {
  constructor(readonly cause: unknown) {
    super('컴퓨터를 열지 못했다');
  }
}

/** 도구 입력을 기록용으로 줄인다(파일 내용 같은 큰 값은 길이만). */
function loggedInput(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input ?? null;
  const o = { ...(input as Record<string, unknown>) };
  if (typeof o.content === 'string') o.content = `(${o.content.length}자)`;
  return o;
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

async function execute(deps: TaskDeps, taskId: string, resumeRequestId: string | null, busy?: BusyWait): Promise<'busy' | void> {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());
  
  const maxSteps = deps.maxSteps ?? DEFAULT_MAX_STEPS;

  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!task || task.status !== (resumeRequestId ? 'awaiting_permission' : 'queued')) return;
  const [card] = await db.select().from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).limit(1);
  if (!card) throw new Error(`작업 카드가 없다: ${taskId}`);
  const userId = task.userId;
  const handoff = task.handoff as Handoff | null;
  const peer = task.peerErrandId !== null || handoff?.peer === true;
  const { router, provider } = pickRouter(deps.router, userId, handoff?.provider ?? (peer ? undefined : DEFAULT_PROVIDER));
  // 부탁 작업은 첫 실행 때 정한 공급자를 끝까지 쓴다.
  if (peer && handoff && !handoff.provider) await db.update(tasks).set({ handoff: { ...handoff, provider } }).where(eq(tasks.id, taskId));
  /** 화면 도구를 주는가와 모델이 그림을 보는가. 작업의 공급자로 정해 끝까지 같다(명세 10 §10). */
  // 사람이 앱에서 시작한 일에만 준다: 예약 실행·통화에서 시작한 일은 뺀다(명세 10 §16).
  const unattended = task.scheduleRunId !== null || task.fromCallId !== null;
  const screen = isPcScreenUser(deps.pc, userId) && !unattended ? { images: router.seesImages?.(provider) ?? deps.router.seesImages?.(provider) ?? true } : undefined;
  const stallMs = deps.stallMs ?? DEFAULT_STALL_MS;
  const startStallMs = Math.min(deps.startStallMs ?? DEFAULT_START_STALL_MS, stallMs);
  const modelStallMs = deps.stallMs ?? router.patience?.stallMs ?? DEFAULT_STALL_MS;
  const judgeWaitMs = router.patience?.turnMs ?? JUDGE_WAIT_MS;
  /** 모델 한 번. 줄을 서는 느린 공급자면 끊긴 작업으로 보이지 않게 소식을 남긴다. */
  const askModel = async (input: Omit<Parameters<typeof runAgentStep>[0], 'router' | 'abortSignal' | 'now'>) => {
    const beat = router.patience && setInterval(() => void db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId)).catch(() => {}), 60_000);
    try {
      return await withStall(modelStallMs, 'model', (signal) => runAgentStep({ router, ...input, messages: recentScreens(input.messages), abortSignal: signal, now: now() }));
    } finally {
      clearInterval(beat);
    }
  };
  const saved = task.resume as ResumeState | null;
  const [request] = resumeRequestId ? await db.select().from(permissionRequests).where(eq(permissionRequests.id, resumeRequestId)).limit(1) : [];
  // 사용자 락을 얻었다는 것은 이 컨테이너를 쥔 job 이 없다는 증거다(죽은 job 이 남긴 빈 칸을 채운다).
  if (request) await markReleased(db, request.id, now());
  const push = deps.push ?? noopPush;
  /** 예약 실행이 만든 작업. 제목은 예약의 것 그대로고, 컴퓨터는 처음 쓸 때 연다. */
  const runId = task.scheduleRunId;
  const origin = runId ? await runOrigin(db, runId) : null;
  const heading = runId ? `${(origin ? automationHeading : runHeading)(task.title ?? '작업')}\n` : '';
  const fromAutomation = origin ? { automationId: origin.automationId } : {};
  const follow = async (): Promise<void> => {
    if (runId && deps.features) await followRun(deps.features.deps, taskId).catch((e) => logFailure('schedule_run_not_followed', { taskId }, e));
  };
  // 부탁 작업의 알림은 고정 문구다: 답·화면의 글을 싣지 않는다.
  const notify = (ok: boolean, summary: string, notDone = false) => push.sendTaskDone({ userId, taskId, cardId: card.id, title: task.title ?? '작업', ok, summary: peer ? (ok && !notDone ? PEER_TASK_DONE_TEXT : PEER_TASK_NOT_DONE_TEXT) : summary }).catch(() => {});
  const patch = (ops: Parameters<typeof patchCard>[2]['ops']) => patchCard(db, redis, { userId, cardId: card.id, ops });

  /** 완료 화면에서 읽은 번호. 허락 대기 뒤에 이어 가도 남게 카드에 둔다. */
  const receipts: string[] = [...((card.state as TaskCardState).receipts ?? [])];

  // 부탁 작업의 제목은 「{별명}님 부탁」 그대로다.
  const retitle = async (done?: string) => (peer || runId ? [] : retitleOps({ db, router, redact }, task, done));
  /** 끝나기 전의 작업 줄 제목 연산. */
  const whileOpen = async (ops: Awaited<ReturnType<typeof retitle>>) => (ops.length > 0 && (await hasClosedCard(db, taskId)) ? [] : ops);
  /** 끝날 때: 그동안 미룬 제목까지 맞춘다. */
  const finalTitle = async (ops: Awaited<ReturnType<typeof retitle>>) => (task.title && (await hasClosedCard(db, taskId)) ? [{ op: 'replace' as const, path: '/title', value: task.title }] : ops);

  let session: ComputerSession | null = null;
  /** 직접 조작 뒤 컨테이너를 내렸다: 새 컨테이너를 열지 않고 지금까지의 결과로 마무리한다. */
  let computerGone = false;
  /** 직접 조작을 기다리다 시간이 넘어 하지 못했다. */
  let takeoverMissed = false;
  /** 컴퓨터를 내리기 직전에 남길 로그인 상태. */
  let loginState: ComputerLoginState | null = null;
  // 실패해도 이미 쓴 md 는 남긴다(명세 §8 — 리뷰 F13). 그래서 try 밖에 둔다.
  const resultFiles = new ResultFiles();
  /** 모델의 마지막 답 말풍선이 이미 나갔다(실패 고정 문구를 겹쳐 붙이지 않는다 — 리뷰 S13). */
  let answered = false;
  /** 사이트에서 누르거나 입력하려 한 적(실패한 것 포함): 한 번이라도 / 허락 답을 받은 뒤. */
  let touched = false;
  let touchedAfterAnswer = false;
  /** 허락 답을 받은 뒤 사이트에서 누르거나 입력한 적이 있다. */
  let acted = false;
  let permissionAnswered = request?.kind === 'permission' || saved?.state.flags.permitted === true;
  /** 입력 카드나 화면 넘겨받기를 그만둔 뒤 누르기·입력·파일 쓰기가 한 번도 없었다(#333). */
  let refusedIdle = saved?.state.flags.refusedIdle === true;
  /** 입력 카드의 답: 거절이면 세우고, 값을 주거나 말을 바꿨으면 거둔다. 모름·만료는 그대로 둔다. */
  const heardInput = (result: VaultRequestData['result']): void => {
    if (result === 'dismissed') refusedIdle = true;
    else if (result !== 'forgot' && result !== 'expired') refusedIdle = false;
  };
  /** 사용자가 마지막으로 바꿔 말한 때. */
  let changedAt = saved?.state.flags.changedAt ? new Date(saved.state.flags.changedAt) : null;
  /** 바꿔 말한 뒤 새 허락을 아직 받지 않았다: 결제 단추를 누르지 않는다. */
  let mustAsk = saved?.state.flags.mustAsk === true;
  /** 허락 요청이 한도로 거절됐다: 새 허락이나 바꾸는 말 전까지 사이트를 움직이지 않는다(#327). */
  let limitRefused = saved?.state.flags.limitRefused === true;
  /** 그런데도 모델이 움직이려 한 횟수. */
  let blockedActions = 0;
  /** 답 [requestId] 를 반영해 [mustAsk] 를 고치고, 바꾸는 답이면 모델에 덧붙일 글을 낸다. */
  const afterAnswer = async (requestId: string): Promise<string> => {
    const [r] = await db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
    if (r?.answeredBy === 'chat' && !r.optionId) {
      mustAsk = true;
      limitRefused = false;
    } else if (r?.kind === 'vault' ? (r.vault as VaultRequestData).result === 'confirmed' : r?.optionId && !declinesOption(r.options, r.optionId)) mustAsk = limitRefused = false;
    const instruction = await changeInstruction(db, userId, requestId);
    return instruction ? `\n바꾼 뒤에 할 일: 「${instruction}」` : '';
  };
  /** 부탁 작업: 허락을 여쭌 호출마다 그때 열려 있던 호스트. 승인은 그 호스트에서만 센다. */
  const askedHosts: Record<string, string> = { ...saved?.state.flags.askedHosts };
  /** 「이미 허락받았다」고 한 번 돌려보낸 승인. 다시 물으면 카드를 띄운다. */
  const reminded = new Set<string>();
  /** 내 PC 에서 하는 작업: 서버 컴퓨터를 열지 않는다. */
  const pcMode = task.pcTask;
  // 바깥 신호(메일·일정·웹)가 시작시킨 일은 내 PC 로 옮기지 않는다(명세 11).
  const pcAllowed = !peer && !origin?.outside && isPcUser(deps.pc, userId);
  // 부탁 작업에는 비밀 보관이 없다: 로그인·카드 입력은 주인이 직접 조작으로 한다. PC 작업에도 없다.
  const vault = peer || pcMode ? undefined : deps.vault;
  /** 입력·허락을 여쭌 단계(재개 알림의 「한 일」에서 뺀다). */
  const isAsk = (name: string): boolean => name === ASK_PERMISSION || (name === REQUEST_TAKEOVER && !pcMode) || name === 'pc_wait' || (vault !== undefined && isVaultRequestName(name));
  /** 밖으로 나가는 글에서 푼 값을 가린다(명세 §6). */
  const redact = async (text: string): Promise<string> => (session?.vault ? session.vault.redact(text) : text);
  let messages: ModelMessage[] = [];
  let system = '';
  /** 누르기·입력을 시작했는데 결과를 적지 못했다. */
  let attempting = false;
  /** 새 말을 판정하는 중이면 끝나기를 기다린 뒤 읽는다: 되돌릴 수 없는 일 앞에서만 쓴다. */
  const heard = async () => {
    await waitNonePending(redis, 'judging', userId, judgeWaitMs);
    return pendingInterrupt(db, taskId);
  };

  /**
   * 그만두라는 말로 끝낸다(둘째 조각 명세 §4). 누르거나 입력한 적이 있고 [report] 면 모델이 한 일을 말하고,
   * 되돌릴 수 없는 일이 됐는지(`end_declined` 를 부르지 않음)로 카드를 가른다.
   */
  const finishStopped = async (report: boolean): Promise<void> => {
    const actions = await actionsDone(db, taskId);
    let declined = true;
    let text = '';
    if (report && actions.length > 0) {
      declined = false;
      try {
        const history: ModelMessage[] = [...messages, { role: 'user', content: STOP_NOTICE }];
        for (let n = 0; n < 2 && !text; n += 1) {
          const step = await askModel({ system, messages: history, tools: declineToolSet() });
          text = withoutInternalMarks(step.text, '', false);
          if (step.calls.length === 0) break;
          declined ||= step.calls.some((c) => c.name === END_DECLINED);
          history.push(...step.responseMessages, toolResultMessage(step.calls.map((call) => ({ call, ok: call.name === END_DECLINED, text: call.name === END_DECLINED ? END_DECLINED_RESULT : INTERRUPTED_CALL_TEXT }))));
        }
      } catch (e) {
        logFailure('task_stop_report_failed', { taskId }, e);
      }
    }
    text = await redact(withReceipts(text || stoppedText(task.title ?? '작업', actions, attempting, false, await pcStopOf(db, taskId)), receipts));
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: heading + text, taskCardId: card.id, ...fromAutomation }, clientId: `task-final:${taskId}`, ...(await taskMarks(db, taskId)) });
    if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: resultFiles.list() }).catch((e) => logFailure('task_files_not_kept', { taskId }, e));
    const finishedAt = now();
    if (!(await transitionTask(db, taskId, 'succeeded', { finishedAt }))) return;
    const declinedText = declined ? await pcEndedText(db, taskId, true, actions.length > 0) : undefined;
    await patch([
      ...(await finalTitle([])),
      ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
      ...(declinedText ? [{ op: 'add' as const, path: '/declinedText', value: declinedText }] : []),
      { op: 'replace', path: '/status', value: 'succeeded' },
      { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
    ]);
    if (!declined) await notify(true, oneLine(text));
  };

  const noStepYet = async (): Promise<boolean> => (await db.select({ seq: taskSteps.seq }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).limit(1)).length === 0;
  /** 첫 단계 앞에서 멈춰 컨테이너를 새로 띄운 적이 있다. 작업마다 한 번만. */
  let restarted = false;
  /** 새 컨테이너로 다시 해도 되면 true. 이미 단계를 했으면 주문이 두 번 나갈 수 있어 하지 않는다. */
  const restart = async (at: string): Promise<boolean> => {
    if (restarted || !(await noStepYet())) return false;
    restarted = true;
    logFailure('task_start_stalled', { taskId, at }, new StalledError('첫 단계 앞에서 멈춰 컨테이너를 새로 띄운다', at));
    await db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId));
    return true;
  };

  /** 컴퓨터를 내리기 직전에 로그인 상태를 남긴다. */
  const keepLogin = async (): Promise<void> => {
    if (!session || !loginState) return;
    let at = 'login_state_save';
    const save = (signal: AbortSignal) => loginState!.save({ signal, onStep: (step) => (at = `login_state_save:${step}`) });
    await withStall(deps.loginStateSaveMs ?? DEFAULT_LOGIN_STATE_SAVE_MS, () => at, save).catch((le) => logFailure('login_state_not_saved', { taskId, ...(le instanceof StalledError ? { at: le.at } : {}) }, le));
  };

  /** `running` 이 되기 전에는 도구를 하나도 실행하지 않아 처음으로 되돌려도 된다. */
  let running = false;
  try {
    if (!(await transitionTask(db, taskId, 'provisioning'))) return;
    if (!busy?.waiting) await patch([{ op: 'replace', path: '/status', value: 'provisioning' }]);
    if (resumeRequestId ? !saved : !handoff) throw new Error('넘겨받은 이력이 없다');
    if (saved && resumeRequestId) resultFiles.restore(saved.state.resultFiles);
    // 컴퓨터를 열기 전에 온 그만두라는 말.
    if (await takeCancel(db, taskId)) throw new StoppedError();
    // 부탁 작업은 시작할 때와 이어 갈 때마다 연결을 확인한다.
    if (peer) {
      const [e] = task.peerErrandId ? await db.select({ a: peerErrands.requesterId, b: peerErrands.responderId }).from(peerErrands).where(eq(peerErrands.id, task.peerErrandId)) : [];
      if (!e || !(await isConnected(db, e.a, e.b))) {
        await finishStopped(false);
        return;
      }
    }

    const openSession = async (): Promise<ComputerSession> => {
      try {
        const opened = await withStall(stallMs, 'open', () => deps.computer.open({ taskId, userId, ...(busy && !running ? { busyWaitMs: 0 } : {}) }));
        // 컨테이너를 새로 띄워도 값 가리기·화면 사진 거절은 이어진다.
        if (saved?.state.vaultMark && resumeRequestId) opened.vault?.restoreMark(saved.state.vaultMark);
        if (request?.kind === 'vault') opened.vault?.blockScreenshot();
        if (!peer && deps.loginStates && opened.vault) {
          // 되살린 로그인은 사이트에서 누른 것과 같이 센다(명세 §7).
          const onRestore = (): void => {
            touched = true;
            if (permissionAnswered) touchedAfterAnswer = acted = true;
          };
          // 로그인 카드로 시작한 작업이면 그 지켜보기를 다시 켠다(명세 11 §10).
          const onSaved = (domain: string) => resumeAfterLogin({ db, redis, now }, { userId, taskId, domain });
          const keeping = { store: deps.loginStates, vault: opened.vault, db, redis, userId, title: task.title ?? '작업', now, onRestore, onSaved };
          loginState = await withStall(startStallMs, 'login_state_watch', () => keepLoginState(keeping)).catch((le) => (logFailure('login_state_unavailable', { taskId }, le), null));
        }
        return opened;
      } catch (e) {
        // 여는 도중 멈췄으면 여는 쪽이 자기 흔적을 못 지우니 여기서 뒷정리를 부탁한다.
        if (e instanceof StalledError) await deps.computer.cleanup?.({ taskId }).catch(() => {});
        if (e instanceof ComputerStuckError) {
          if (await restart(e.at)) return openSession();
          if (restarted) throw new StartStalledError(e.message, e.at);
        }
        throw new ComputerOpenError(e);
      }
    };
    // 첫 호출이 허락 요청 하나면 컨테이너를 열지 않고 묻는다(명세 §6).
    const asksFirst = !resumeRequestId && !handoff!.truncated && handoff!.calls.length === 1 && ((handoff!.calls[0]!.name === ASK_PERMISSION && parsePermissionInput(handoff!.calls[0]!.input).ok) || (vault !== undefined && ['access', 'card'].includes(inputFormOf(handoff!.calls[0]!.name) ?? '')));
    // 재개는 같은 taskId 의 남은 흔적을 먼저 지운다.
    if (resumeRequestId && !pcMode) await deps.computer.cleanup?.({ taskId });
    // 예약한 작업은 컴퓨터를 처음 쓸 때 연다. 쓰던 것을 이어 갈 때만 미리 연다.
    const lazy = runId !== null && !(resumeRequestId && (await usedComputer(db, taskId)));
    if (pcMode && !pcAllowed) throw new Error('PC 작업을 할 수 없는 배포다');
    if (!asksFirst && !lazy && !pcMode) session = await openSession();
    // 경과 시간에서 허락을 기다린 시간은 뺀다.
    let startedAt = request && task.startedAt ? new Date(task.startedAt.getTime() + (now().getTime() - request.createdAt.getTime())) : now();
    if (!(await transitionTask(db, taskId, 'running', { startedAt }))) return;
    running = true;
    await follow();
    await patch([
      ...(resumeRequestId ? await whileOpen(await retitle()) : []),
      { op: 'replace', path: '/status', value: 'running' },
      { op: 'replace', path: '/startedAt', value: startedAt.toISOString() },
      { op: 'replace', path: '/currentLabel', value: STARTING_LABEL },
    ]);
    await publishStatus(redis, userId, task.title ?? null);

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    // 모델을 부를 때마다 다시 만든다: 작업 중에 바뀐 자율 수준이 다음 호출부터 반영된다(둘째 조각 명세 §6).
    // 부탁 작업에는 여섯째 조각의 도구를 주지 않는다(상대가 주인의 메일·일정에 닿지 않게).
    const feature = await loadTaskTools(peer ? undefined : deps.features, { userId, taskId });
    /** 이 PC 가 내 탭을 다룰 수 있는가. 작업 중에 PC 를 고를 수 있어 프롬프트를 만들 때마다 다시 본다. */
    let pcTabs: PcTabsSupport = 'none';
    const systemNow = async (): Promise<string> => {
      // 부탁 작업의 프롬프트에는 기록·지난 작업·연 주소·대기 중 카드·비밀 목록·예외를 넣지 않는다.
      if (peer) {
        const [p] = await db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId));
        return buildSystemPrompt({ userName: u?.name ?? '사용자', pickleName: p?.name ?? '피클', computer: true, autonomy: 'ask_always', peerRequest: task.title ?? '부탁', ...(deps.live ? { takeover: true } : {}) });
      }
      const { pickleName, autonomy, rules, records, addresses, waiting, marks } = await promptState(db, userId, taskId, { originsOnly: pcAllowed });
      await markTask(db, taskId, joinMarks(marks, feature.marks));
      const appointments = await confirmedAppointments(db, userId, deps.now?.() ?? new Date(), handoff?.appointments ?? []);
      if (pcMode) pcTabs = await pcTabsOf(db, deps.pc!, userId, taskId);
      return buildSystemPrompt({ appointments, userName: u?.name ?? '사용자', pickleName, computer: true, autonomy, rules, records, addresses, waiting, connected: feature.connected, guides: feature.guides, ...(task.fromCallId ? { fromCall: true } : {}), ...(pcMode ? { pc: true, pcTabs, ...(screen ? { screen } : {}) } : {}), ...(deps.live && !pcMode ? { takeover: true } : {}), ...(vault ? { vault: { secrets: await vaultSecrets(db, userId) } } : {}) });
    };
    const toolsNow = () => pcMode
      ? { ...pcToolSet(pcTabs), ...(screen ? screenToolSet(screen.images) : {}), ...usePcToolSet(), ...takeoverToolSet(), ...permissionToolSet(), ...declineToolSet(), ...feature.tools }
      : { ...computerToolSet(), ...permissionToolSet(), ...declineToolSet(), ...(vault ? vaultToolSet() : {}), ...(deps.live ? takeoverToolSet() : {}), ...(pcAllowed ? usePcToolSet() : {}), ...feature.tools };
    /** 내려놓았던 PC 호출. 답이 온 뒤 같은 순번으로 다시 한다. */
    let pcResume: { callId: string; seq: number; approval?: PcApproval; refused?: string; handedBack?: string } | null = null;
    /** 내려놓을 때까지 나온 같은 응답의 결과. */
    let carried: ToolResults = [];
    /** 모델이 「거절됐거나 되묻느라 하지 않았다」고 알렸다. 그 뒤에 다시 허락을 받으면 거둔다. */
    let declined = false;
    /** 모델이 「막혀서 하지 못했다」고 알렸다. */
    let gaveUp = false;
    /** 일하는 중에 사용자가 바꿔 말했다. */
    let changed = false;
    /** 마지막 답이 어느 선택지와도 뜻이 같지 않은 채팅 말이다(허락이 확실하지 않다). */
    let freeAnswer = request?.answeredBy === 'chat' && !request.optionId;
    const limits = { ...DEFAULT_PERMISSION_LIMITS, ...deps.permission };
    let pending: AgentCall[] = [];
    let truncated = false;
    let fileWriteTried = false;
    let fileWritten = false;
    let lastToolOk = true;
    /** 오늘 예약 작업의 컴퓨터 횟수를 다 써서 열지 않았다. */
    let computerDenied = false;
    let seq = 0;
    /** 도구 호출 한도를 세기 시작한 곳. 사용자가 바꾸라고 답할 때마다 새로 센다(#306). */
    let stepBase = 0;
    /** 허락 요청 한도를 세기 시작한 곳(#312). */
    let askBase = 0;
    let answer = '';
    /** 지금 연 가게 페이지(허락 카드의 사이트 줄). */
    let pageUrl: string | null = null;
    /** 마지막으로 본 페이지의 호스트(화면을 직접 읽을 수 없을 때). */
    let lastHost = '';
    /** 부탁 작업의 승인이 묶이는 지금 호스트. 모르면 빈 글. */
    const currentHost = async (): Promise<string> => {
      if (!session) return '';
      return session.vault ? session.vault.currentSite().then((s) => s.host, () => '') : lastHost;
    };
    if (request && saved && request.kind === 'pc') {
      const data = request.pc!;
      const held = saved.pc!;
      const paused = data.type === 'busy' || data.type === 'locked';
      if (request.answeredBy === 'expired' && paused) throw new StoppedError();
      if (request.answeredBy === 'expired' && data.type !== 'approve' && data.type !== 'takeover') throw new PcOfflineError('꺼진 PC 를 하루 동안 기다렸다');
      const declinedByButton = request.answeredBy === 'button' && declinesOption(request.options, request.optionId);
      if (declinedByButton && data.type !== 'approve' && data.type !== 'takeover') throw new StoppedError();
      const steps = await db.select({ seq: taskSteps.seq }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
      seq = Math.max(saved.state.stepCount, steps.at(-1)?.seq ?? 0);
      ({ fileWriteTried, fileWritten, lastToolOk } = saved.state.flags);
      acted = saved.state.flags.acted === true;
      touched = saved.state.flags.everTouched === true;
      stepBase = saved.state.flags.stepBase ?? 0;
      askBase = saved.state.flags.askBase ?? 0;
      pcResume = { callId: held.call.id, seq: held.seq };
      if (data.type === 'pick') {
        const picked = data.choices.find((c) => c.optionId === request.optionId)?.pcId;
        if (picked) await db.update(tasks).set({ pcId: picked }).where(eq(tasks.id, taskId));
      }
      // 멈춘 행동은 다시 하지 않는다. 모델이 지금 화면을 보고 정한다.
      if (data.type === 'busy' || data.type === 'locked') pcResume.refused = pcPausedText(data);
      if (data.type === 'takeover') {
        if (declinedByButton) pcResume.refused = PC_TAKEOVER_DISMISSED_TEXT;
        else if (request.answeredBy === 'expired') pcResume.refused = PC_TAKEOVER_TIMEOUT_TEXT;
        else if (request.answeredBy === 'button') pcResume.handedBack = PC_TAKEOVER_DONE_TEXT;
      }
      if (data.type === 'approve') {
        if (declinedByButton) {
          pcResume.refused = PC_REFUSED_TEXT;
          declined = true;
          await recordPcCommand(db, { userId, pcId: data.request.pcId, taskId, seq: held.seq, tool: data.request.tool, input: data.request.input, program: screenProgram(data.request.screen), outcome: 'rejected' });
        } else if (request.answeredBy === 'button' && data.signature) pcResume.approval = { nonce: data.request.nonce, signature: data.signature };
        // 답이 온 뒤에는 원문을 남기지 않는다.
        // 화면 카드는 답을 적는 자리에서 이미 가렸다(`applyPermissionAnswerTx`).
        const hidden = data.request.screen ? data.request : redactPcRequest(data.request);
        await db.update(permissionRequests).set({ pc: { ...data, request: hidden } }).where(eq(permissionRequests.id, request.id));
        const [asked] = await db.select({ id: cards.id }).from(cards).where(eq(cards.requestId, request.id));
        if (asked) await patchCard(db, redis, { userId, cardId: asked.id, ops: [{ op: 'replace', path: '/pc/input', value: hidden.input }, ...(hidden.targets ? [{ op: 'replace' as const, path: '/pc/targets', value: hidden.targets }] : [])] });
      }
      const instruction = await afterAnswer(request.id);
      if (request.answeredBy === 'chat' && !request.optionId) pcResume.refused = PC_CHANGED_TEXT + instruction;
      messages = saved.messages;
      pending = [held.call, ...held.rest];
      carried = saved.results ?? [];
    } else if (request && saved) {
      const steps = await db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
      seq = Math.max(saved.state.stepCount, steps.at(-1)?.seq ?? 0);
      stepBase = request.answeredBy === 'chat' && !request.optionId ? seq : (saved.state.flags.stepBase ?? 0);
      askBase = request.answeredBy === 'chat' && !request.optionId ? await requestCount(db, taskId, 'permission') : (saved.state.flags.askBase ?? 0);
      ({ fileWriteTried, fileWritten, lastToolOk } = saved.state.flags);
      acted = saved.state.flags.acted === true;
      touchedAfterAnswer = saved.state.flags.touched === true;
      touched = saved.state.flags.everTouched === true || touchedAfterAnswer;
      const input = request.kind === 'vault' ? (request.vault as VaultRequestData) : null;
      const result = input
        ? { name: toolOfForm(input.form), text: await inputResultText(db, userId, request.id, { resumed: true }) }
        : { name: ASK_PERMISSION, text: permissionResultText(request.answeredBy, request.answerText!, optionLabelOf(request), answeredCardOf(request)) };
      result.text += await afterAnswer(request.id);
      if (input) heardInput(input.result);
      // 확인 카드로 받은 구매 승인은 허락이다.
      if (input?.result === 'confirmed' && input.purchase) permissionAnswered = true;
      messages = [
        ...saved.messages,
        toolResultMessage([...(saved.results ?? []), { call: { id: request.callId, name: result.name, input: {} }, ok: true, text: result.text }]),
        { role: 'user', content: resumeNotice(steps.filter((s) => !isAsk(s.tool) && s.tool !== 'vault_confirm'), { input: input !== null }) },
      ];
    } else {
      // 이어지는 도구 결과와 한 덩이로 합쳐져 그 응답의 모든 tool_use 에 결과가 대응한다.
      messages = [...asOfHandoff(handoff!.messages), ...(handoff!.doneResults?.length ? [toolResultMessage(handoff!.doneResults)] : [])];
      pending = handoff!.calls;
      truncated = handoff!.truncated === true;
      if (handoff!.moved) {
        const steps = await db.select({ seq: taskSteps.seq }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
        seq = steps.at(-1)?.seq ?? 0;
        ({ fileWriteTried, fileWritten, lastToolOk } = handoff!.moved.flags);
        resultFiles.restore(handoff!.moved.resultFiles);
      }
    }

    /** 인증번호 카드에 답이 없었다: 이어 가는 길에서 비밀번호를 거듭 넣지 않는다. */
    const unattended = request?.kind === 'vault' && (request.vault as VaultRequestData).closedBy === 'timeout';

    const fill = async (call: AgentCall): Promise<VaultFillOutcome> => {
      if (unattended) return { ok: false, label: '값을 넣지 못했어요', text: UNATTENDED_TEXT };
      const parsed = parseVaultFillInput(call.input);
      if (!parsed.ok) return { ok: false, label: '값을 넣지 못했어요', text: parsed.error };
      if (!session?.vault) return { ok: false, label: '값을 넣지 못했어요', text: '지금은 비밀 보관을 쓸 수 없다.' };
      return vaultFill({ db, vault: vault!, computer: session.vault, userId, taskId, title: task.title ?? '작업', retryMs: deps.vaultRetryMs, changedAt }, parsed.value);
    };

    /**
     * 컴퓨터 도구 하나. 첫 단계 앞의 누르기·입력이 아닌 도구는 짧은 한도를 두고, 넘으면 새 컨테이너에서 한 번 더 한다.
     */
    const runTool = async (call: AgentCall, seq: number, isAction: boolean): Promise<ToolOutcome> => {
      if (computerGone) return { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: COMPUTER_CLOSED_TEXT };
      if (!session) {
        if (runId && (await computerRunsOfDay(db, { userId, runId, taskId })) >= COMPUTER_RUNS_PER_DAY) {
          computerDenied = true;
          return { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: COMPUTER_LIMIT_TEXT };
        }
        session = await openSession();
      }
      const first = !isAction && (await noStepYet());
      const current = session!;
      const where = (): string => `tool:${call.name}${current.waitingAt ? `:${current.waitingAt()}` : ''}`;
      try {
        return await withStall(first ? startStallMs : stallMs, where, () => ((attempting ||= isAction), current.run(call.name, call.input, { seq })));
      } catch (cause) {
        // 값을 가리려고 물은 것이 돌아오지 않았다: 멈춤으로 보고, 어느 호출이었는지 남긴다(#337).
        const e = cause instanceof PageStalledError ? new StalledError(cause.message, `tool:${call.name}:redact:${cause.at}`) : cause;
        if (!first || !(e instanceof StalledError)) throw e;
        // 멈춘 브라우저의 상태는 남기지 않는다(저장도 같이 멈춘다).
        loginState = null;
        if (!(await restart(e.at))) throw new StartStalledError(e.message, e.at);
        session = null;
        await current.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
        session = await openSession();
        return runTool(call, seq, isAction);
      }
    };

    const inputWait = (request: InputRequest): Prepared => ({
      open: (base) => askInput({ db, redis }, limits, { ...base, request }),
      opened: async () => session?.vault?.blockScreenshot(),
      title: inputTitle(request),
      input: true,
      code: request.form === 'code',
    });

    /** 대기를 여는 호출 하나를 준비한다. 열 수 없으면 모델에 돌려줄 오류 글. */
    const prepareWait = async (call: AgentCall): Promise<{ error: string } | Prepared> => {
      if (computerGone) return { error: COMPUTER_CLOSED_TEXT };
      const form = inputFormOf(call.name);
      if (form) {
        if (unattended && (form === 'login' || form === 'code')) return { error: UNATTENDED_TEXT };
        // 켜져 있는지는 모델의 말이 아니라 노드에 묻는다.
        if (form === 'access') {
          const state = await accessState(db, vault!, userId, now());
          if (state !== 'off') return { error: state === 'on' ? ACCESS_ON_TEXT : ACCESS_UNKNOWN_TEXT };
        }
        if (form === 'access' || form === 'card') return inputWait({ form, site: null });
        let secret: { label: string; once: boolean } | undefined;
        if (form === 'secret') {
          const parsed = parseRequestSecretInput(call.input);
          if (!parsed.ok) return { error: parsed.error };
          secret = { label: await redact(parsed.value.label), once: parsed.value.once };
        }
        if (!session?.vault) return { error: '지금은 비밀 보관을 쓸 수 없다. 입력을 요구하는 화면에서 멈추고 사용자에게 알린다.' };
        try {
          const site = (await session.vault.currentSite()).host;
          let again: Pick<InputRequest, 'reason' | 'username' | 'channel'> = {};
          if (form === 'login') again = (await wrongPassword(db, userId, taskId, site)) ?? {};
          if (form === 'code') {
            const { channel, wrong } = parseRequestCodeInput(call.input);
            again = { ...(channel ? { channel } : {}), ...(wrong && (await codeFilled(db, taskId, site)) ? { reason: 'wrong_code' as const } : {}) };
          }
          return inputWait({ form, site, ...secret, ...again });
        } catch (e) {
          if (e instanceof BrowserToolError) return { error: e.message };
          throw e;
        }
      }
      const parsed = parsePermissionInput(call.input);
      if (!parsed.ok) return { error: parsed.error };
      const asked = [parsed.value.title, ...parsed.value.rows.map((r) => `${r.label} ${r.value}`)];
      if (vault) {
        const gone = await missingCardText(db, userId, asked);
        if (gone) return { error: gone };
      }
      // 꺼진 접근은 허락보다 먼저 묻는다: 허락과 카드 확인까지 답한 뒤에야 접근 카드가 떴다(#298). 한 번만 알린다.
      if (vault && !reminded.has(ACCESS_REMINDED) && paysFor(payLabels(parsed.value)) && namesSavedCard(asked) && (await accessState(db, vault, userId, now())) === 'off') {
        reminded.add(ACCESS_REMINDED);
        return { error: ACCESS_FIRST_TEXT };
      }
      const approval = peer ? null : await purchaseApproval(db, taskId, changedAt);
      if (approval && !reminded.has(approval.id) && paysFor(payLabels(parsed.value)) && covered(approval, asked)) {
        reminded.add(approval.id);
        return { error: alreadyApprovedText(approval) };
      }
      const before = !peer && paysFor(payLabels(parsed.value)) ? await previousPayment(db, taskId, asked, parsed.previous) : null;
      if (before && 'error' in before) return before;
      const rows = parsed.value.rows.filter((r) => r.label !== PREVIOUS_LABEL);
      const value = await redactDeep({ ...parsed.value, rows: before ? [before.row, ...rows] : rows }, redact);
      const sited = await withSiteRow(db, { userId, messageId: task.messageId, pageUrl, input: value });
      // 누구의 부탁인지는 서버가 첫 줄에 적는다. 모델이 바꾸지 못한다.
      const input = peer ? { ...sited, rows: [{ label: '부탁', value: task.title ?? '부탁' }, ...sited.rows.filter((r) => r.label.trim() !== '부탁')] } : sited;
      if (peer) askedHosts[call.id] = await currentHost();
      return {
        open: async (base) => {
          // 통화에서 시작한 작업은 카드에도 실제로 쓴 수준을 남긴다.
          const [p] = task.fromCallId ? await db.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, userId)) : [];
          return askPermission({ db, redis }, limits, { ...base, input, asksBefore: askBase, ...(peer ? { autonomy: 'ask_always' } : task.fromCallId ? { autonomy: strictAutonomy(p?.autonomy) } : {}) });
        },
        opened: async () => {
          if (peer || runId) return;
          const titled = await whileOpen(await cardTitleOps({ db }, task, value));
          if (titled.length > 0) await patch(titled);
        },
        title: peer ? (task.title ?? '부탁') : value.title,
        input: false,
      };
    };

    /**
     * 대기를 열고 답을 `call` 의 결과로 이력에 붙인다(`others` 는 같은 응답의 다른 호출 결과).
     * false 면 job 을 끝낸다: 작업은 대기에 남고 답이 오면 재개 job 이 잇는다.
     */
    const resumeState = (others: ToolResults): ResumeState => ({
      messages: shrinkHistory(hideScreen(messages)),
      ...(others.length > 0 ? { results: others.map((r) => (isScreenTool(r.call.name) ? { call: r.call, ok: r.ok, text: SCREEN_HIDDEN } : r)) } : {}),
      state: { seq, resultFiles: resultFiles.list(), flags: { fileWriteTried, fileWritten, lastToolOk, acted, touched: touchedAfterAnswer, everTouched: touched, permitted: permissionAnswered, ...(refusedIdle ? { refusedIdle } : {}), ...(peer ? { askedHosts } : {}), ...(mustAsk ? { mustAsk } : {}), ...(limitRefused ? { limitRefused } : {}), stepBase, askBase, ...(changedAt ? { changedAt: changedAt.toISOString() } : {}) }, stepCount: seq, ...(session?.vault ? { vaultMark: session.vault.mark() } : resumeRequestId && saved?.state.vaultMark ? { vaultMark: saved.state.vaultMark } : {}) },
    });

    /** 컨테이너를 로그인 상태만 남기고 내린다. 이 작업에서는 다시 열지 않는다. */
    const dropComputer = async (): Promise<void> => {
      computerGone = true;
      await keepLogin();
      await session?.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
      session = null;
    };

    /**
     * 화면을 사용자에게 넘기고 답을 `call` 의 결과로 이력에 붙인다(`others` 는 같은 응답의 다른 호출 결과).
     * false 면 job 을 끝낸다: 채팅의 그만두라는 말이 작업을 닫았다.
     */
    const takeOver = async (live: LiveDeps, call: AgentCall, others: ToolResults): Promise<boolean> => {
      const answered = (ok: boolean, text: string) => (messages.push(toolResultMessage([...others, { call, ok, text }])), true);
      const parsed = parseTakeoverInput(call.input);
      if (!parsed.ok) return answered(false, parsed.error);
      if (computerGone) return answered(false, COMPUTER_CLOSED_TEXT);
      const current = session;
      const target = current?.takeover;
      if (!current || !target || (current.alive && !(await current.alive()))) return answered(false, TAKEOVER_REFUSED_TEXT);
      // 조작 뒤의 화면은 사진으로 보내지 않는다. 표시는 대기에 앞서 이어 갈 이력에 남긴다.
      current.vault?.blockScreenshot();
      const askedAt = now();
      const reason = await redact(parsed.value.reason);
      const asked = await openTakeover({ db, redis }, live, limits, { userId, taskId, taskCardId: card.id, callId: call.id, reason, target, resume: resumeState(others), now: askedAt });
      if (!asked) return answered(false, TAKEOVER_REFUSED_TEXT);
      await follow();
      await publishStatus(redis, userId, null);
      // 기다림을 늦추지 않게 발송은 따로 둔다.
      void push.sendPermissionRequest({ ...asked.push, ...(peer ? { title: `${task.title} · ${asked.push.title}` } : {}), ttlMs: live.holdSeconds * 1000 }).catch(() => {});
      deps.onHeld?.();
      const { requestId, run, capAt } = asked;
      const ended = await awaitTakeover({ db, redis }, live, { taskId, requestId, capAt, target, pollMs: limits.pollMs, now, stop: deps.stop, alive: current.alive?.bind(current) });
      // 넘겨받았으면 사이트에서 무언가 나갔을 수 있다.
      if (ended.opened) {
        touched = touchedAfterAnswer = acted = true;
        refusedIdle = false;
      }
      const result = ended.result;
      /** 컨테이너를 남기는 끝은 영상을 끄고 가린 뒤에 잇는다. */
      const keeps = result === 'done' || result === 'dismissed' || (result === 'cancelled' && (await pendingInterrupt(db, taskId)) === 'change');
      const dead = result === 'done' && current.alive && !(await current.alive());
      let failed = false;
      if (keeps) {
        const stopped = await endTakeover(live, { taskId, requestId, target, run }, redis);
        failed = dead || !stopped;
      } else {
        await live.stream.stop(target.endpoint).catch(() => {});
        await live.host.detachLive(taskId).catch(() => {});
        await forgetLive(redis, requestId);
      }
      if (result === 'lost') {
        await closeTakeover(db, redis, { requestId, result: 'lost' });
        await dropComputer();
        throw new TakeoverLostError('직접 조작을 기다리던 화면이 닫혔다');
      }
      if (result === 'cancelled' && !keeps) return false;
      const closing = result === 'done' && capAt.getTime() - now().getTime() < CLOSING_MS;
      if (failed || closing || result === 'timeout') await dropComputer();
      // 기다린 시간은 경과 시간에서 뺀다.
      startedAt = new Date(startedAt.getTime() + (now().getTime() - askedAt.getTime()));
      if (!(await transitionTask(db, taskId, 'running', { startedAt }))) return false;
      await patch([
        { op: 'replace', path: '/status', value: 'running' },
        { op: 'replace', path: '/startedAt', value: startedAt.toISOString() },
      ]);
      await follow();
      await publishStatus(redis, userId, task.title ?? null);
      // 컨테이너가 없으면 시간 넘김처럼 마무리한다.
      if (result === 'timeout' || failed) {
        takeoverMissed = true;
        lastToolOk = true;
        return answered(false, TAKEOVER_TIMEOUT_TEXT);
      }
      if (closing) {
        lastToolOk = true;
        return answered(true, TAKEOVER_DONE_CLOSING_TEXT);
      }
      if (result === 'dismissed') {
        // 사용자가 그만둔 것이다. 그 뒤 아무것도 하지 않고 끝나면 「그만뒀어요」다.
        refusedIdle = true;
        return answered(false, TAKEOVER_DISMISSED_TEXT);
      }
      return answered(result === 'done', result === 'done' ? TAKEOVER_DONE_TEXT : TAKEOVER_CHANGED_TEXT);
    };

    const waitFor = async (call: AgentCall, prepared: Prepared, others: ToolResults): Promise<boolean> => {
      const answered = (ok: boolean, text: string) => messages.push(toolResultMessage([...others, { call, ok, text }]));
      const askedAt = now();
      const asked = await prepared.open({
        userId,
        taskId,
        taskCardId: card.id,
        callId: call.id,
        resume: resumeState(others),
        now: askedAt,
        noContainer: !session,
      });
      if ('error' in asked) {
        limitRefused ||= asked.limit === true;
        return (answered(false, asked.error), true);
      }
      await prepared.opened();
      await follow();
      await publishStatus(redis, userId, null);
      // 기다림을 늦추지 않게 발송은 따로 둔다.
      void push.sendPermissionRequest({ userId, requestId: asked.requestId, taskId, cardId: asked.cardId, title: prepared.title, ...(prepared.input ? { input: true } : {}), ...(prepared.code ? { ttlMs: asked.holdUntil.getTime() - now().getTime() } : {}) }).catch(() => {});
      // 컨테이너를 쥐지 않는 대기: job 을 끝내고 답이 오면 재개 job 이 잇는다.
      if (!asked.held) return false;
      deps.onHeld?.();
      let closedBy: 'yield' | 'timeout' | undefined;
      const resumed = await awaitAnswer(
        { db, redis },
        { userId, taskId, requestId: asked.requestId, startedAt, askedAt, holdUntil: asked.holdUntil, pollMs: limits.pollMs, now, stop: deps.stop, alive: session!.alive?.bind(session), onRelease: (why) => (closedBy = why) },
      );
      // 이어 갈 수 없다: 작업은 허락 대기에 남고 컴퓨터만 내린다. 인증번호 카드는 화면과 함께 만료된다.
      if (!resumed) {
        if (prepared.code && (await expireCode({ db, redis }, { userId, taskId, requestId: asked.requestId, now: now(), ...(closedBy ? { closedBy } : {}) }))) {
          await deps.resumeQueue?.enqueueResume?.(taskId, userId, asked.requestId).catch((e) => logFailure('resume_enqueue_failed', { userId, taskId }, e));
        }
        return false;
      }
      startedAt = resumed.startedAt;
      declined = gaveUp = false;
      freeAnswer = resumed.answeredBy === 'chat' && !resumed.optionId;
      if (freeAnswer) {
        stepBase = seq;
        askBase = await requestCount(db, taskId, 'permission');
      }
      if (prepared.input) {
        const [r] = await db.select({ vault: permissionRequests.vault }).from(permissionRequests).where(eq(permissionRequests.id, asked.requestId));
        const data = r!.vault as VaultRequestData;
        heardInput(data.result);
        if (data.result === 'confirmed' && data.purchase) permissionAnswered = true;
      } else permissionAnswered = true;
      await patch([
        ...(await whileOpen(await retitle())),
        { op: 'replace', path: '/status', value: 'running' },
        { op: 'replace', path: '/startedAt', value: startedAt.toISOString() },
      ]);
      await follow();
      await publishStatus(redis, userId, task.title ?? null);
      const changedTo = await afterAnswer(asked.requestId);
      answered(true, prepared.input ? await inputResultText(db, userId, asked.requestId) : `${permissionResultText(resumed.answeredBy, resumed.answer, resumed.optionLabel, resumed.card)}${changedTo}`);
      return true;
    };

    /** 화면 도구를 쓴 작업은 도구 한도가 두 배다(명세 10 §9). */
    const stepLimit = (): number => (screen && (calledScreen(messages) || pending.some((c) => isScreenTool(c.name))) ? maxSteps * 2 : maxSteps);
    for (;;) {
      const handOver = deps.live && !pcMode ? pending.find((c) => c.name === REQUEST_TAKEOVER) : undefined;
      if (handOver) {
        if (seq - stepBase + pending.length > stepLimit()) throw new StepLimitError(`도구 호출이 ${stepLimit()}번을 넘는다`);
        seq += pending.length;
        const others: ToolResults = pending.filter((c) => c !== handOver).map((call) => ({ call, ok: false, text: TAKEOVER_ALONE_TEXT }));
        const refuse = (text: string) => messages.push(toolResultMessage([...others, { call: handOver, ok: false, text }]));
        if (await heard()) refuse(INTERRUPTED_CALL_TEXT);
        else if (truncated) refuse(TRUNCATED_CALL_TEXT);
        else if (!(await takeOver(deps.live!, handOver, others))) return;
      } else if (pending.some((c) => isAsk(c.name))) {
        if (seq - stepBase + pending.length > stepLimit()) throw new StepLimitError(`도구 호출이 ${stepLimit()}번을 넘는다`);
        const refuse = (text: string) => messages.push(toolResultMessage(pending.map((call) => ({ call, ok: false, text }))));
        const call = pending[0]!;
        seq += pending.length;
        if (await heard()) refuse(INTERRUPTED_CALL_TEXT);
        else if (truncated) refuse(TRUNCATED_CALL_TEXT);
        else if (pending.length > 1) refuse(pending.every((c) => c.name === ASK_PERMISSION) ? PERMISSION_ALONE_TEXT : INPUT_ALONE_TEXT);
        else {
          const prepared = await prepareWait(call);
          if ('error' in prepared) refuse(prepared.error);
          else if (!(await waitFor(call, prepared, []))) return;
        }
      } else if (pending.length > 0) {
        if (seq - stepBase + pending.length > stepLimit()) throw new StepLimitError(`도구 호출이 ${stepLimit()}번을 넘는다`);
        const results: ToolResults = carried;
        carried = [];
        /** PC 를 기다리며 내려놓는 호출. */
        let pcWait: { call: AgentCall; seq: number; rest: AgentCall[]; wait: PcWait } | null = null;
        /** 이 호출은 확인 카드를 띄운다. 남은 호출은 실행하지 않는다. */
        let confirm: { call: AgentCall; request: InputRequest } | null = null;
        // 출력 상한에 걸리면 잘린 것은 마지막 호출뿐이다(모델 출력은 순서대로 나온다). 앞의 온전한 호출까지 버리면
        // 나눠 쓴 문서를 한 응답에 몰아 쓴 경우 매번 전부 버려져 같은 시도를 되풀이하다 단계 상한에 닿는다.
        const cutIndex = truncated ? pending.length - 1 : -1;
        for (const [index, call] of pending.entries()) {
          const cut = index === cutIndex;
          // 그만두거나 바꾸라는 말이 왔으면 남은 호출은 실행하지 않는다.
          if (await heard()) {
            results.push({ call, ok: false, text: INTERRUPTED_CALL_TEXT });
            continue;
          }
          if (confirm) {
            results.push({ call, ok: false, text: AFTER_CONFIRM_TEXT });
            continue;
          }
          // 작업 단계가 아니다: 카드에 줄을 남기지 않는다.
          if (call.name === END_DECLINED && !cut) {
            declined = true;
            gaveUp = saysUnable(call.input);
            results.push({ call, ok: true, text: gaveUp ? END_UNABLE_RESULT : END_DECLINED_RESULT });
            continue;
          }
          // 서버 컴퓨터에서 하던 일을 내 PC 로 옮긴다: 지금까지를 넘겨 적고 `pc-task` 큐에 다시 선다.
          if (call.name === USE_PC && pcAllowed && !pcMode && !cut && deps.pcQueue) {
            const moved: Handoff = { provider, messages: shrinkHistory(messages), calls: pending.slice(index), ...(results.length > 0 ? { doneResults: results } : {}), moved: resumeState([]).state };
            await db.update(tasks).set({ pcTask: true, handoff: moved, resume: null }).where(eq(tasks.id, taskId));
            if (!(await transitionTask(db, taskId, 'queued'))) return;
            await patch([{ op: 'replace', path: '/status', value: 'queued' }]);
            await deps.pcQueue.enqueue(taskId, userId);
            return;
          }
          const resumed = pcResume?.callId === call.id ? pcResume : null;
          const isAction = ACTION_TOOLS.includes(call.name) || (pcMode && PC_ACTION_TOOLS.includes(call.name));
          const overLimit = !cut && limitRefused && isAction;
          let held = overLimit || (!cut && mustAsk && call.name === 'browser_click' && pressesPayButton(call.input, messages));
          let refusal = ASK_FIRST_TEXT;
          const press = peer && !cut && !held ? peerPress(call.name, call.input, messages) : 'free';
          if (press !== 'free' && !(await allowPeerPress(db, { taskId, press, host: await currentHost(), askedHosts, after: changedAt, at: now() }))) {
            held = true;
            refusal = PEER_BLOCKED_TEXT;
          }
          if (overLimit) blockedActions += 1;
          const callSeq = resumed ? resumed.seq : ++seq;
          const startedStep = now();
          if (call.name === 'file_write') fileWriteTried = true;
          if (!cut && !held && isAction) {
            touched = true;
            if (permissionAnswered) touchedAfterAnswer = true;
          }
          if (!peer && !cut && !held && isAction) await spendOnPress(db, { taskId, tool: call.name, input: call.input, seen: messages, at: now() });
          let skippedPc = false;
          let ranPc: PcRan | null = null;
          if (pcMode && !cut && !held && !resumed?.refused && !resumed?.handedBack && (call.name === USE_PC || call.name === REQUEST_TAKEOVER || isPcModeTool(call.name))) {
            attempting ||= isAction;
            ranPc = await runPcTool({ db, redis, ...(screen ? { screen } : {}), pc: deps.pc!, store: deps.store, userId, taskId, fromCall: task.fromCallId !== null, scheduled: runId !== null, now, stopRequested: async () => (await pendingInterrupt(db, taskId)) !== null, running: (pc) => patch([{ op: 'add', path: '/pc', value: pc ? { name: pc.name } : null }, ...(pc ? [{ op: 'replace' as const, path: '/currentLabel', value: `「${pc.name}」에서 실행하는 중` }] : [])]) }, call, callSeq, resumed?.approval ? { approval: resumed.approval } : {});
            if ('wait' in ranPc) {
              pcWait = { call, seq: callSeq, rest: pending.slice(index + 1), wait: ranPc.wait };
              attempting = false;
              break;
            }
            skippedPc = 'skipped' in ranPc;
          }
          const ran: VaultFillOutcome = resumed?.refused
            ? { ok: false, label: '실행하지 않았어요', text: resumed.refused }
            : resumed?.handedBack
              ? { ok: true, label: '직접 하셨어요', text: resumed.handedBack }
            : ranPc && 'outcome' in ranPc
              ? ranPc.outcome
              : cut || held
            ? { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: cut ? TRUNCATED_CALL_TEXT : overLimit ? LIMIT_BLOCKED_TEXT : refusal }
            : isComputerToolName(call.name) && !pcMode
              ? await runTool(call, callSeq, isAction)
              : call.name === VAULT_FILL && vault
                ? await withStall(stallMs, 'vault_fill', () => ((attempting = true), fill(call)))
                : runId && call.name === 'look_up' && (await lookUpCount(db, taskId)) >= LOOK_UPS_PER_RUN
                  ? { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: LOOK_UP_LIMIT_TEXT }
                  : feature.has(call.name)
                  ? await (feature.ownsTime.includes(call.name) ? feature.run(call) : withStall(stallMs, call.name, () => feature.run(call)))
                  : { ok: false, label: stepLabel(call.name, call.input), text: `알 수 없는 도구: ${call.name}` };
          if ('confirm' in ran) {
            confirm = { call, request: ran.confirm };
            attempting = false;
            continue;
          }
          const outcome = ran;
          // 명세 08 §10. 실패한 결과에도 읽은 글이 실린다.
          if (!cut && !held && !resumed?.refused && !ranPc && readsOutside(call.name)) await markTask(db, taskId, await readNow(db));
          if (cut) logFailure('tool_call_truncated', { taskId, seq: callSeq, tool: call.name }, new Error('출력 상한에 걸린 도구 호출'));
          const input = await redactDeep(call.input, redact);
          if (!isScreenTool(call.name)) resultFiles.record({ ...call, input }, outcome);
          if (shopOf(outcome.pageUrl)) pageUrl = outcome.pageUrl!;
          if (outcome.pageUrl) lastHost = hostOfUrl(outcome.pageUrl);
          if (call.name === 'file_write' && outcome.ok) fileWritten = true;
          if (permissionAnswered && outcome.ok && isAction) acted = true;
          if (outcome.ok && (isAction || call.name === 'file_write')) refusedIdle = false;
          if ((isComputerToolName(call.name) || call.name === VAULT_FILL) && !cut && !held && !computerGone && !computerDenied) lastToolOk = outcome.ok; // 잘려서 버렸거나 새 허락 전이라 막은 호출은 도구가 실패한 것이 아니다
          if (skippedPc) computerDenied = true;
          if (pcMode && isPcOnlyToolName(call.name) && !cut && !held) lastToolOk = outcome.ok;
          // 거절은 도구의 실패가 아니다.
          if (resumed?.refused) {
            lastToolOk = true;
            refusedIdle = true;
          }
          await db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId));
          await db.insert(taskSteps).values({ taskId, seq: callSeq, tool: call.name, label: outcome.label, input: pcMode ? redactPcInput(maskScreenInput(call.name, loggedInput(input) as Record<string, unknown>)) : loggedInput(input), outputRef: outcome.outputRef ?? null, startedAt: startedStep, endedAt: now() });
          attempting = false;
          const found = (outcome.receipts ?? []).filter((r) => !receipts.includes(r));
          receipts.push(...found);
          // 주문·예약 번호가 새로 떴으면 무엇을 눌렀든 결제가 됐다.
          if (found.length > 0) await spendApproval(db, taskId, now());
          await patch([
            ...(found.length > 0 ? [{ op: 'add' as const, path: '/receipts', value: [...receipts] }] : []),
            { op: 'add', path: '/steps/-', value: { seq: callSeq, tool: call.name, label: outcome.label } },
            { op: 'replace', path: '/currentLabel', value: outcome.label },
          ]);
          results.push({ call, ok: outcome.ok, text: outcome.text, ...(outcome.image ? { image: outcome.image } : {}) });
        }
        if (pcWait) {
          // 기다림 줄은 따로 센다: 내려놓은 호출의 순번은 PC 가 같은 일인지 보는 값이라 비워 둔다.
          seq += 1;
          const { wait } = pcWait;
          const asked = await openWait({ db, redis }, { ...limits, holdSeconds: wait.holdSeconds }, { userId, taskId, taskCardId: card.id, callId: pcWait.call.id, resume: { ...resumeState(results), pc: { call: pcWait.call, seq: pcWait.seq, rest: pcWait.rest } }, now: now(), noContainer: true }, {
            request: { kind: 'pc', pc: wait.data, emoji: '💻', title: wait.title, rows: wait.rows, options: wait.options },
            createCard: (tx, requestId) => {
              const state: PermissionCardState = { requestId, emoji: '💻', title: wait.title, ...openCardView(wait), status: 'open', answerText: null, answeredBy: null };
              const pc = wait.data.type === 'approve' ? { ...wait.data.request, ...(wait.data.explain ? { explain: wait.data.explain } : {}) } : undefined;
              return createPermissionCardTx(tx, { userId, taskId, requestId, state: { ...state, ...(pc ? { pc } : {}) } });
            },
            step: { tool: 'pc_wait', label: wait.stepLabel, input: {} },
            waitingLabel: wait.waitingLabel,
          });
          if (!('error' in asked)) {
            await follow();
            await publishStatus(redis, userId, null);
            if (wait.data.type === 'busy') setTimeout(() => void offerPcResume({ db, redis }, asked.requestId).catch((e) => console.error('[worker] 「지금 이어서」 더하기 실패', e)), deps.pc?.busyOfferMs ?? PC_BUSY_OFFER_MS).unref();
            if (!wait.quiet) void push.sendPermissionRequest({ userId, requestId: asked.requestId, taskId, cardId: asked.cardId, title: wait.title }).catch(() => {});
            return;
          }
          // 그만두거나 바꾸라는 말이 먼저 왔다.
          messages.push(toolResultMessage([...results, ...[pcWait.call, ...pcWait.rest].map((call) => ({ call, ok: false, text: asked.error }))]));
        } else if (!confirm) messages.push(toolResultMessage(results));
        else if (!(await waitFor(confirm.call, inputWait(confirm.request), results))) return;
        // 막았는데도 거듭 누르면 모델을 더 부르지 않고 끝낸다.
        if (blockedActions >= BLOCKED_ACTIONS_MAX && (await sealTask(db, taskId))) break;
      }
      const note = await takeInterrupt(db, taskId);
      system = await systemNow();
      if (note?.kind === 'cancel') throw new StoppedError();
      if (note) {
        messages.push({ role: 'user', content: changeNotice(note.texts) });
        changedAt = now();
        mustAsk ||= permissionAnswered;
        limitRefused = false;
        stepBase = seq;
        askBase = await requestCount(db, taskId, 'permission');
        declined = gaveUp = false;
        refusedIdle = false;
        changed = true;
      }
      // 묻지 못하고 이어 가는데 아직 컴퓨터가 없으면 이제 연다.
      if (!computerGone && !lazy && !pcMode) session ??= await openSession();
      if (runId && now().getTime() - startedAt.getTime() > RUN_LIMIT_MS) throw new TimeLimitError('예약한 작업의 시간 한도를 넘었다');
      const step = await askModel({ system, messages, tools: toolsNow() });
      messages.push(...step.responseMessages);
      truncated = step.truncated;
      if (step.calls.length === 0) {
        // 답을 만드는 사이에 온 말이 있으면 그 답은 버리고 말을 받아 다시 한다.
        await waitNonePending(redis, 'judging', userId, judgeWaitMs);
        if (!(await sealTask(db, taskId))) {
          pending = [];
          continue;
        }
        answer = withoutInternalMarks(await redact(step.text), '', false);
        break;
      }
      pending = step.calls;
    }
    if (limitRefused && blockedActions > 0) answer = LIMIT_STOPPED_TEXT;
    if (!answer) throw new Error('모델이 빈 답을 돌려줬다');
    answer = withReceipts(answer, receipts);

    // 요약 말풍선 → 파일 카드 순서(채팅에서 요약 밑에 카드가 붙는다). 보관에 실패하면 작업은 실패로 닫힌다.
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: heading + answer, taskCardId: card.id, ...fromAutomation }, clientId: `task-final:${taskId}`, ...(await taskMarks(db, taskId)) });
    answered = true;
    if (fileWriteTried && !fileWritten) throw new FileNotSavedError('file_write 가 하나도 성공하지 못했다');
    // 마지막 도구가 실패한 채 말로만 끝난 일(페이지를 못 열어 문서를 못 만든 경우)은 완료가 아니다.
    // 중간에 한 번 실패해도 뒤 단계가 성공했으면(다른 페이지로 돌아간 경우 등) 요약 답만으로 성립한다(명세 §8).
    // 파일이 하나 남았어도 마지막 도구가 실패했으면 요청의 나머지를 못 한 것이다(메모만 쓰고 열지 못한 주소 같은 경우, S17): 완료가 아니다. 쓴 문서는 실패 뒤에도 남는다.
    // 허락 답 없이 알린 「하지 않았다」는 도구 실패를 덮지 않는다.
    if (!lastToolOk && !(declined && permissionAnswered) && !gaveUp) throw new NoResultError(fileWritten ? '문서는 남겼지만 마지막 도구가 실패로 끝났다' : '결과 파일 없이 마지막 도구가 실패로 끝났다');
    if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: resultFiles.list() }).catch((e) => { throw new StorageError(e); });
    // 허락이 확실하지 않은 답 뒤에 아무 동작도 하지 않고 끝났으면 「완료」로 보이지 않게 한다(명세 §6).
    if (freeAnswer && !acted && !fileWritten) declined = true;
    // 로그인 카드가 닫힌 채 결과물 없이 끝난 일은 완료가 아니다(#286).
    if (vault && !fileWritten && !acted && (await loginBlocked(db, taskId))) declined = true;
    // 입력 카드나 직접 조작을 그만두고 그 뒤 아무것도 하지 않은 일도 완료가 아니다(#333). 결제 번호가 있으면 한 일이다.
    if (refusedIdle && !fileWritten && receipts.length === 0) declined = true;
    // 직접 해 주셔야 하는 단계를 넘기지 못한 채 끝난 일은 「못 함」이다.
    if (takeoverMissed && receipts.length === 0) declined = true;
    // 한도 때문에 아무것도 움직이지 못한 일도 완료가 아니다(#327).
    const limited = limitRefused && !acted && !fileWritten;
    if (limited) declined = true;
    // 컴퓨터를 열지 못한 채 끝난 일도 하지 못한 것이다.
    if (computerDenied && !fileWritten) declined = true;
    // 막혀서 못 했다고 알렸으면 허락을 받은 뒤라도 「하지 못했어요」다. 주문 번호가 있으면 한 일이다(#337).
    if (gaveUp && receipts.length > 0) declined = false;
    const blocked = gaveUp && receipts.length === 0 && !refusedIdle && !(vault && (await inputRefused(db, taskId)));
    // 사용자가 거절하거나 말을 바꾼 적이 없는데 하지 않고 끝났으면 「그만뒀어요」가 아니다(#269).
    const unable = limited || (computerDenied && declined) || blocked || (takeoverMissed && declined) || (declined && !permissionAnswered && !changed && !refusedIdle && !(vault && (await inputRefused(db, taskId))));
    const finishedAt = now();
    // 하지 않고 끝난 일의 제목은 마지막 부탁 그대로 둔다.
    const retitled = declined ? [] : await retitle(answer);
    await transitionTask(db, taskId, 'succeeded', { finishedAt });
    const declinedText = declined && !unable ? await pcEndedText(db, taskId, false) : undefined;
    await patch([
      ...(await finalTitle(retitled)),
      // 작업 상태는 `succeeded` 그대로다(옛 앱도 읽는다). 거절로 끝난 것은 카드 상태의 `declined` 로 가른다.
      ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
      ...(unable ? [{ op: 'add' as const, path: '/unable', value: true }] : []),
      ...(declinedText ? [{ op: 'add' as const, path: '/declinedText', value: declinedText }] : []),
      { op: 'replace', path: '/status', value: 'succeeded' },
      { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
    ]);
    await notify(true, oneLine(declined ? `${unable ? UNABLE_TEXT : (declinedText ?? DECLINED_TEXT)} · ${answer}` : answer), declined);
  } catch (e) {
    // 그만두라는 말이 온 작업은 그 뒤 오류가 나도 실패가 아니다.
    if (e instanceof StoppedError || (await takeCancel(db, taskId))) {
      if (!(e instanceof StoppedError)) logFailure('task_stopped_after_error', { taskId }, e);
      await finishStopped(e instanceof StoppedError);
      return;
    }
    // 칸이 찬 것은 실패가 아니라 기다릴 일이다.
    if (busy && !busy.giveUp && !running && e instanceof ComputerOpenError && e.cause instanceof LauncherError && e.cause.code === 'busy') {
      if (!(await transitionTask(db, taskId, resumeRequestId ? 'awaiting_permission' : 'queued'))) return;
      if (!busy.waiting) await patch([{ op: 'replace', path: '/status', value: (card.state as TaskCardState).status }]);
      return 'busy';
    }
    const code = e instanceof ComputerOpenError ? 'computer_unavailable' : errorCodeOf(e);
    logFailure('task_failed', { taskId, code, ...(e instanceof StalledError || e instanceof PageStalledError ? { at: e.at } : {}) }, e instanceof ComputerOpenError ? e.cause : e);
    const finishedAt = now();
    // 새 컨테이너로도 첫 단계를 못 했으면 「하지 못했어요」로 닫는다. 아무것도 나가지 않았다.
    if (e instanceof StartStalledError) {
      await transitionTask(db, taskId, 'running', { startedAt: finishedAt });
      if (!(await transitionTask(db, taskId, 'succeeded', { errorCode: code, finishedAt }))) return;
      await patch([
        { op: 'add', path: '/declined', value: true },
        { op: 'add', path: '/unable', value: true },
        { op: 'replace', path: '/status', value: 'succeeded' },
        { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
      ]).catch((pe) => console.error('[worker] 실패 카드 패치 실패', { taskId }, pe));
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: START_STALLED_TEXT, [SYSTEM_BODY_FLAG]: true, taskCardId: card.id }, clientId: `task-failed:${taskId}` }).catch((pe) => console.error('[worker] 실패 안내 실패', { taskId }, pe));
      await notify(true, `${UNABLE_TEXT} · ${START_STALLED_TEXT}`, true);
      return;
    }
    if (await transitionTask(db, taskId, 'failed', { errorCode: code, finishedAt })) {
      await patch([
        { op: 'replace', path: '/status', value: 'failed' },
        { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
      ]).catch((pe) => console.error('[worker] 실패 카드 패치 실패', { taskId }, pe));
      // 이미 쓴 md 는 실패해도 보관함·파일 카드로 남긴다(보관이 실패해 닫힌 경우는 다시 하지 않는다).
      const kept = deps.store && code !== 'storage_failed' ? resultFiles.size : 0;
      // 피클이 이미 답으로 사정을 말했으면(결과 없음·파일 못 씀) 고정 문구는 겹쳐 붙이지 않는다. 카드의 「실패」로 충분하고,
      // 남긴 문서는 뒤따르는 파일 카드가 보여 준다(문서가 남았을 때도 말풍선이 둘이 되어 뜻이 겹쳤다, S22).
      const silent = answered && (code === 'no_result' || code === 'file_not_saved');
      const text = taskFailedText(code, kept, !(permissionAnswered ? touchedAfterAnswer : touched));
      if (!silent) await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text, [SYSTEM_BODY_FLAG]: true, taskCardId: card.id }, clientId: `task-failed:${taskId}` }).catch((pe) => console.error('[worker] 실패 안내 실패', { taskId }, pe));
      if (kept > 0) await saveResultFiles({ db, redis, store: deps.store!, userId, taskId, files: resultFiles.list() }).catch((se) => logFailure('task_files_not_kept', { taskId }, se));
      await notify(false, oneLine(text));
    }
  } finally {
    // 작업이 끝났으면 남은 맡긴 값을 지운다(대기에 남은 작업의 것은 둔다).
    if (vault) await discardOneTime(db, vault, { taskId }).catch((de) => logFailure('one_time_not_discarded', { taskId }, de));
    // 컴퓨터를 내리는 모든 길(끝·대기 중 내림·preempt)이 여기를 지난다. 브라우저가 죽었으면 남기지 못하고 넘어간다.
    await keepLogin();
    // 끝났든 실패했든 컴퓨터는 바로 내린다.
    if (session) await session.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
    await publishStatus(redis, userId, null).catch(() => {});
  }
}
