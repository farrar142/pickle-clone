import { and, asc, count, eq, desc, exists, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import type { Redis } from 'ioredis';
import { logFailure, permissionTaskLimitText, permissionWaitingLimitText, type PermissionInput, type toolResultMessage, type AnsweredCard, type AgentCall } from '@pickle/agent';
import type { VaultMark } from '@pickle/computer';
import { cards, permissionRequests, pickles, taskSteps, tasks, type Db, type DbExecutor } from '@pickle/db';
import { createPermissionCardTx, patchCardTx, permissionChannel, preemptChannel, publishEnvelope, type Envelope, subscriberConnection } from '@pickle/events';
import { openCardView } from '@pickle/protocol';
import type { ResultFile } from './artifacts.js';
import { INTERRUPTED_CALL_TEXT } from '../base/texts.js';
import { transitionTask } from './taskState.js';

export interface PermissionLimits {
  holdSeconds: number;
  maxWaiting: number;
  maxAsksPerTask: number;
  /** 컨테이너를 쥔 채 기다리는 job 의 전체 서버 상한. 넘치는 대기는 컨테이너를 내린 채 시작한다. */
  maxHolding: number;
  /** 동시에 하는 직접 조작의 상한(`TAKEOVER_MAX_CONCURRENT`). 칸 수를 넘지 않는다. */
  maxTakeovers: number;
  /** 인증번호를 쥔 채 기다리는 job 의 전체 서버 상한. 허락의 것과 따로 센다. 넘치면 묻지 않는다. */
  maxCodeHolding: number;
  /**
   * 컴퓨터 칸 수(동시에 도는 job). 쥔 대기는 종류를 합쳐 `slots - 1` 을 넘지 않는다: 새 일이 돌 칸이 하나는 남는다.
   * worker 는 큐의 동시 실행 수를 여기 넣는다.
   */
  slots: number;
  /** 알림을 놓쳤을 때를 위해 요청 행을 다시 읽는 간격. */
  pollMs: number;
}

export const DEFAULT_PERMISSION_LIMITS: PermissionLimits = { holdSeconds: 600, maxWaiting: 5, maxAsksPerTask: 5, maxHolding: 1, maxTakeovers: 2, maxCodeHolding: 1, slots: 2, pollMs: 30_000 };

export const CODE_BUSY_TEXT = '지금은 기다릴 수 없다. 이 동작은 하지 않고 지금까지의 결과로 마무리한 뒤 잠시 뒤에 다시 부탁해 달라고 전한다.';

export const WAITING_LABEL = '허락을 기다리는 중';
/** 말로 바꿔 닫힌 카드 위의 작업 줄: 새 카드가 따로 있다는 것이 읽히게(#299). */
export const ASKED_AGAIN_LABEL = '바꾼 내용으로 다시 여쭤봤어요';

export const answeredCardOf = (r: { title: string; rows: unknown }): AnsweredCard => ({ title: r.title, rows: r.rows as AnsweredCard['rows'] });

/** 컨테이너를 내렸다가 이어 갈 때 되살릴 것: 체크포인트의 채널이거나, 앞 버전이 남긴 `tasks.resume`. */
export interface ResumeState {
  messages: ModelMessage[];
  /** 확인 카드를 띄운 응답의 다른 호출 결과. 답과 함께 붙인다. */
  results?: Parameters<typeof toolResultMessage>[0];
  /** PC 를 기다리며 내려놓은 호출과 같은 응답의 남은 호출. 답이 오면 이것부터 다시 한다. */
  pc?: { call: AgentCall; seq: number; rest: AgentCall[] };
  state: { seq: number; resultFiles: ResultFile[]; flags: { fileWriteTried: boolean; fileWritten: boolean; lastToolOk: boolean; acted?: boolean; touched?: boolean; everTouched?: boolean; permitted?: boolean; refusedIdle?: boolean; askedHosts?: Record<string, string>; changedAt?: string; mustAsk?: boolean; limitRefused?: boolean; stepBase?: number; modelCalls?: number; askBase?: number }; stepCount: number; vaultMark?: VaultMark; /** 내 PC 작업이 작업 상태를 모두 갖고 남겼다. */ onPc?: boolean };
}

/** 대기 하나를 여는 데 드는 것(허락·입력 공통). */
export interface WaitInput {
  userId: string;
  taskId: string;
  taskCardId: string;
  callId: string;
  /** 카드를 연 단계의 순번(`task_steps`). */
  seq: number;
  now: Date;
  /** 컨테이너를 열지 않고 물었다: 내린 채로 시작한다. */
  noContainer?: boolean;
  /** 대기에 남길 것(체크포인트)을 같은 트랜잭션에 적는 법. */
  keep: () => Promise<void>;
}

export interface AskInput extends WaitInput {
  input: PermissionInput;
  /** 사용자가 마지막으로 바꾸라고 하기 전까지의 허락 요청 수. 한도는 그 뒤부터 센다(#312). */
  asksBefore?: number;
  /** 부탁 작업의 허락은 주인의 수준 대신 `ask_always` 로 남긴다(명세 05 §8). */
  autonomy?: string;
}

export interface WaitSpec {
  request: Pick<typeof permissionRequests.$inferInsert, 'kind' | 'vault' | 'pc' | 'emoji' | 'title' | 'rows' | 'options' | 'choice'>;
  createCard: (tx: DbExecutor, requestId: string) => Promise<{ card: { cardId: string }; envs: Envelope[] }>;
  step: { tool: string; label: string; input: unknown };
  waitingLabel: string;
  /** 인증번호: 따로 둔 자리를 쥐지 못하면 열지 않는다. */
  codeSlot?: boolean;
  /** 대기 작업 상한을 넘었을 때의 글. 주면 여는 트랜잭션 안에서 한 번 더 센다. */
  waitingLimit?: string;
  /** 지정하면 주인의 자율 수준 대신 이 수준을 남긴다. */
  autonomy?: string;
}

export type Opened = { requestId: string; cardId: string; held: boolean; holdUntil: Date } | { error: string; reason: string; limit?: boolean };

/** 답을 기다리는 일이 사용자마다 너무 많지 않은가. */
export async function tooManyWaiting(db: Db, userId: string, max: number): Promise<boolean> {
  const [waiting] = await db.select({ n: count() }).from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.status, 'awaiting_permission')));
  return waiting!.n >= max;
}

/** 이 작업이 지금까지 연 요청 수(허락과 입력은 따로 센다). */
export async function requestCount(db: Db, taskId: string, kind: 'permission' | 'vault'): Promise<number> {
  // 다른 일에 비켜 닫힌 것은 세지 않는다.
  const [asked] = await db.select({ n: count() }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, kind), eq(permissionRequests.choice, false), sql`coalesce(${permissionRequests.vault}->>'closedBy', '') <> 'yield'`));
  return asked!.n;
}

/**
 * [taskIds] 가운데 사용자가 직접 조작을 마친 화면을 아직 갖고 있는 작업. 그 뒤에 컨테이너를 내린 대기가 있으면 화면은 이미 없다.
 * 이 화면은 사람이 다시 손대야 만들어지므로 자리를 낼 때 마지막에 낸다(02-autonomy §8 「칸」).
 */
export async function drivenTasks(db: DbExecutor, taskIds: string[]): Promise<Set<string>> {
  const driven = new Set<string>();
  if (taskIds.length === 0) return driven;
  const rows = await db
    .select({ taskId: permissionRequests.taskId, kind: permissionRequests.kind, done: sql<boolean>`coalesce(${permissionRequests.takeover}->>'result', '') = 'done'`, released: permissionRequests.containerReleasedAt })
    .from(permissionRequests)
    .where(inArray(permissionRequests.taskId, taskIds))
    .orderBy(asc(permissionRequests.createdAt));
  for (const r of rows) {
    if (r.done) driven.add(r.taskId);
    else if (r.kind !== 'takeover' && r.released) driven.delete(r.taskId);
  }
  return driven;
}

/** 자리를 낼 순서: 직접 조작이 없었던 대기가 앞, 같으면 오래된 것이 앞. */
export const spareFirst = <T extends { taskId: string }>(rows: T[], driven: ReadonlySet<string>): T[] => [...rows].sort((a, b) => Number(driven.has(a.taskId)) - Number(driven.has(b.taskId)));

/**
 * 대기를 연다: 요청 행·카드·`running → awaiting_permission`·이어갈 이력·단계 줄·작업 카드 패치를 한 트랜잭션에 쓴다.
 * 그만두거나 바꾸라는 말이 와 있으면 아무것도 쓰지 않는다.
 */
export async function openWait(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: WaitInput, spec: WaitSpec): Promise<Opened> {
  const { db, redis } = deps;
  const { label } = spec.step;
  const holdUntil = new Date(a.now.getTime() + limits.holdSeconds * 1000);
  const out = await db.transaction(async (tx) => {
    // 쥔 대기의 수는 서버 전체에서 하나씩 센다(동시에 물어도 상한을 넘지 않게).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pickle:permission-holding'))`);
    // 앞에서 센 뒤에 다른 작업이 대기를 열었을 수 있다.
    if (spec.waitingLimit && (await tooManyWaiting(tx, a.userId, limits.maxWaiting))) return { refused: spec.waitingLimit, reason: 'waiting_limit', limit: true };
    const holding = await tx
      .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, kind: permissionRequests.kind, code: sql<boolean>`coalesce(${permissionRequests.vault}->>'form', '') = 'code'` })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt), gt(permissionRequests.holdUntil, a.now)))
      .orderBy(asc(permissionRequests.createdAt));
    const codeSlot = spec.codeSlot === true;
    const driven = await drivenTasks(tx, [...holding.map((h) => h.taskId), a.taskId]);
    // 직접 조작을 마친 화면의 대기는 직접 조작이 없었던 대기의 자리를 받는다.
    const keep = !codeSlot && driven.has(a.taskId);
    const same = holding.filter((h) => h.code === codeSlot).length;
    let held = !a.noContainer && (keep || same < (codeSlot ? limits.maxCodeHolding : limits.maxHolding));
    // 종류를 합친 상한: 넘치면 인증번호 대기만 허락 대기를 비키게 하고 들어간다(허락은 나중에 처음부터 이어 갈 수 있다).
    const over = holding.length - (limits.slots - 1) + 1;
    // 직접 조작은 비키지 않고 길게 간다. 그동안의 인증번호 대기는 비킬 것이 모자라면 새 일 몫의 칸까지 쥔다(넷째 조각 명세 §6).
    const plain = holding.filter((h) => !h.code && h.kind !== 'takeover');
    const yieldable = codeSlot ? spareFirst(plain, driven) : keep ? plain.filter((h) => !driven.has(h.taskId)) : [];
    // 비켜야 들어갈 수 있는 수: 종류를 합친 상한과, 지키는 대기면 허락 대기의 상한.
    const need = Math.max(over, keep ? same - limits.maxHolding + 1 : 0);
    const spare = codeSlot && holding.some((h) => h.kind === 'takeover') ? 1 : 0;
    if (need > yieldable.length + spare) held = false;
    if (spec.codeSlot && !held) {
      const reason = a.noContainer ? 'no_computer' : holding.filter((h) => h.code).length >= limits.maxCodeHolding ? 'code_slot_taken' : 'slots_full';
      return { refused: CODE_BUSY_TEXT, reason };
    }
    // 카드 → 사용자 순서로 잠근다(답을 확정하는 쪽과 같은 순서).
    await tx.select({ id: cards.id }).from(cards).where(eq(cards.id, a.taskCardId)).for('update');
    // 그만두거나 바꾸라는 말이 와 있으면 옛 내용의 카드를 만들지 않는다.
    if (!(await transitionTask(tx, a.taskId, 'awaiting_permission', { unlessInterrupted: true }))) {
      const [t] = await tx.select({ interrupt: tasks.interrupt }).from(tasks).where(eq(tasks.id, a.taskId));
      if (t?.interrupt) return { refused: INTERRUPTED_CALL_TEXT, reason: 'interrupted' };
      throw new Error('작업이 허락을 기다릴 수 있는 상태가 아니다');
    }
    await a.keep();
    // 앞 버전이 `tasks.resume` 에 남긴 것은 비운다.
    await tx.update(tasks).set({ resume: null }).where(eq(tasks.id, a.taskId));
    // 「왜 허락 받았어?」에 답할 수 있게 물을 때의 수준을 남긴다(#274).
    const [p] = await tx.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, a.userId));
    const [request] = await tx
      .insert(permissionRequests)
      .values({ userId: a.userId, taskId: a.taskId, callId: a.callId, ...spec.request, autonomy: spec.autonomy ?? p?.autonomy ?? 'ask_always', holdUntil, containerReleasedAt: held ? null : a.now })
      .returning({ id: permissionRequests.id });
    const requestId = request!.id;
    const { card, envs } = await spec.createCard(tx, requestId);
    const { seq } = a;
    await tx.insert(taskSteps).values({ taskId: a.taskId, seq, tool: spec.step.tool, label, input: spec.step.input, startedAt: a.now, endedAt: a.now });
    const patched = await patchCardTx(tx, {
      userId: a.userId,
      cardId: a.taskCardId,
      ops: [
        { op: 'add', path: '/steps/-', value: { seq, tool: spec.step.tool, label } },
        { op: 'replace', path: '/status', value: 'awaiting_permission' },
        { op: 'replace', path: '/currentLabel', value: spec.waitingLabel },
      ],
    });
    // 여기까지 와야 비키게 한다(말이 와서 열지 않는 대기 때문에 남의 것을 내리지 않게). 답이 온 것은 건드리지 않는다.
    const yielded: Array<{ requestId: string; taskId: string }> = [];
    for (const h of held && need > 0 ? yieldable.slice(0, need) : []) {
      if (await releaseContainer(tx, h.requestId, a.now)) yielded.push(h);
    }
    return { requestId, cardId: card.cardId, held, envs: [...envs, patched.env], yielded };
  });
  if (out.refused !== undefined) return { error: out.refused, reason: out.reason, ...(out.limit ? { limit: true } : {}) };
  for (const env of out.envs) await publishEnvelope(redis, a.userId, env);
  // 쥔 job 을 깨운다: 요청 행에 내린 시각이 적힌 것을 보고 컨테이너를 내린다.
  for (const y of out.yielded) await redis.publish(permissionChannel(y.taskId), y.requestId);
  return { requestId: out.requestId, cardId: out.cardId, held: out.held, holdUntil };
}

/**
 * 허락을 여쭙는다. 한도를 넘었으면 아무것도 쓰지 않고 모델에 돌려줄 오류 글을 낸다.
 */
export async function askPermission(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: AskInput): Promise<Opened> {
  if ((await requestCount(deps.db, a.taskId, 'permission')) - (a.asksBefore ?? 0) >= limits.maxAsksPerTask) return { error: permissionTaskLimitText(limits.maxAsksPerTask), reason: 'task_limit', limit: true };
  if (await tooManyWaiting(deps.db, a.userId, limits.maxWaiting)) return { error: permissionWaitingLimitText(limits.maxWaiting), reason: 'waiting_limit', limit: true };

  const { emoji, title, rows } = a.input;
  // 거절 선택지 표시는 요청 행에만 남긴다. 카드 상태에는 싣지 않는다.
  const stored = a.input.options.map((o, i) => ({ id: `o${i + 1}`, label: o.label, ...(o.declines ? { declines: true } : {}), ...(o.wallet ? { wallet: true } : {}) }));
  const [last] = await deps.db.select({ by: permissionRequests.answeredBy, optionId: permissionRequests.optionId }).from(permissionRequests).where(eq(permissionRequests.taskId, a.taskId)).orderBy(desc(permissionRequests.createdAt)).limit(1);
  return openWait(deps, limits, a, {
    waitingLimit: permissionWaitingLimitText(limits.maxWaiting),
    request: { emoji, title, rows, options: stored },
    ...(a.autonomy ? { autonomy: a.autonomy } : {}),
    createCard: (tx, requestId) => createPermissionCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state: { requestId, emoji, title, ...openCardView({ title, rows, options: stored }), status: 'open', answerText: null, answeredBy: null } }),
    step: { tool: 'ask_permission', label: `허락을 여쭤봤어요: ${title}`, input: a.input },
    waitingLabel: last?.by === 'chat' && !last.optionId ? ASKED_AGAIN_LABEL : WAITING_LABEL,
  });
}

export const CHOICE_WAITING_LABEL = '선택을 기다리는 중';
export const MAX_CHOICES_PER_TASK = 2;
const CHOICE_LIMIT_TEXT = '이 작업에서 로그인 방법은 더 묻지 않는다. 화면에 있는 방법으로 진행하거나 사용자에게 말로 알린다.';

/** 로그인 방법을 고르게 한다. 고른 답은 어떤 동작의 허락도 아니다. */
export async function askChoice(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: WaitInput & { host: string; methods: string[]; others?: string[] }): Promise<Opened> {
  const [asked] = await deps.db.select({ n: count() }).from(permissionRequests).where(and(eq(permissionRequests.taskId, a.taskId), eq(permissionRequests.choice, true), sql`${permissionRequests.options}->0->'device' is null`));
  if (asked!.n >= MAX_CHOICES_PER_TASK) return { error: CHOICE_LIMIT_TEXT, reason: 'task_limit' };
  if (await tooManyWaiting(deps.db, a.userId, limits.maxWaiting)) return { error: permissionWaitingLimitText(limits.maxWaiting), reason: 'waiting_limit', limit: true };
  const emoji = '🔑';
  const title = `${a.host} 로그인 방법`;
  const rows = [{ label: '사이트', value: a.host }];
  // 화면의 다른 방법도 눌러 고른다: 고른 이름이 답으로 간다.
  const names = [...new Set([...a.methods, ...(a.others ?? [])])];
  const options = [...names.map((label, i) => ({ id: `o${i + 1}`, label })), { id: `o${names.length + 1}`, label: '그만두기', declines: true }];
  return openWait(deps, limits, a, {
    waitingLimit: permissionWaitingLimitText(limits.maxWaiting),
    request: { emoji, title, rows, options, choice: true },
    createCard: (tx, requestId) => createPermissionCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state: { requestId, emoji, title, ...openCardView({ title, rows, options }), choice: true, status: 'open', answerText: null, answeredBy: null } }),
    step: { tool: 'choose_login_method', label: '로그인 방법을 여쭤봤어요', input: { methods: a.methods } },
    waitingLabel: CHOICE_WAITING_LABEL,
  });
}

const MAX_DEVICE_ASKS_PER_TASK = 3;

/** 다른 기기에서 승인했는지 묻는 카드. 고르기 카드처럼 어떤 허락도 아니다. */
export async function askDevice(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: WaitInput & { host: string; number?: string }): Promise<Opened> {
  const [asked] = await deps.db.select({ n: count() }).from(permissionRequests).where(and(eq(permissionRequests.taskId, a.taskId), sql`${permissionRequests.options}->0->'device' is not null`));
  if (asked!.n >= MAX_DEVICE_ASKS_PER_TASK) return { error: '휴대폰 승인은 더 묻지 않는다. 할 수 없다고 말하고 끝낸다.', reason: 'task_limit' };
  const emoji = '📱';
  const title = `${a.host} 휴대폰 승인`;
  const rows = [{ label: '사이트', value: a.host }, ...(a.number ? [{ label: '화면의 숫자', value: a.number }] : [])];
  const options = [{ id: 'o1', label: '휴대폰에서 승인했어요', device: true }, { id: 'o2', label: '그만두기', declines: true }];
  return openWait(deps, limits, a, {
    request: { emoji, title, rows, options, choice: true },
    createCard: (tx, requestId) => createPermissionCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state: { requestId, emoji, title, ...openCardView({ title, rows, options }), choice: true, status: 'open', answerText: null, answeredBy: null } }),
    step: { tool: 'confirm_on_device', label: '휴대폰 승인을 여쭤봤어요', input: {} },
    waitingLabel: CHOICE_WAITING_LABEL,
  });
}

/** 「내림」: 답이 아직 없고 아무도 내리지 않았을 때만 이긴다. 진 쪽은 그 사이 답이 확정됐거나 이미 내려진 것이다. */
export async function releaseContainer(db: DbExecutor, requestId: string, at: Date): Promise<boolean> {
  const rows = await db
    .update(permissionRequests)
    .set({ containerReleasedAt: at })
    .where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt)))
    .returning({ id: permissionRequests.id });
  return rows.length > 0;
}

/** 답이 확정된 요청의 컨테이너가 없어졌다고 적는다(재개 길로 넘긴다). */
export async function markReleased(db: Db, requestId: string, at: Date): Promise<void> {
  await db.update(permissionRequests).set({ containerReleasedAt: at }).where(and(eq(permissionRequests.id, requestId), isNull(permissionRequests.containerReleasedAt)));
}

/** 이 요청이 아직 재개 대상인가: 그 작업의 마지막 요청이 답을 받았고 작업이 그대로 허락 대기다. */
export async function isResumable(db: Db, taskId: string, requestId: string): Promise<boolean> {
  const [last] = await db
    .select({ id: permissionRequests.id, status: permissionRequests.status, kind: permissionRequests.kind, task: tasks.status })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(eq(permissionRequests.taskId, taskId))
    .orderBy(desc(permissionRequests.createdAt))
    .limit(1);
  // 직접 조작은 재개가 없다: 컨테이너가 내려가면 끝이다.
  return last?.id === requestId && last.kind !== 'takeover' && last.status === 'answered' && last.task === 'awaiting_permission';
}

/** 다른 일에 비켜 닫힌 요청인가: 그 재개는 사용자의 답이 아니라서 새 일보다 먼저 돌지 않는다. */
export async function isYielded(db: Db, requestId: string): Promise<boolean> {
  const [r] = await db.select({ vault: permissionRequests.vault }).from(permissionRequests).where(eq(permissionRequests.id, requestId)).limit(1);
  return (r?.vault as { closedBy?: string } | null | undefined)?.closedBy === 'yield';
}

/** 확정된 답이 가리키는 선택지의 문구. */
export const optionLabelOf = (r: { options: unknown; optionId: string | null }): string | undefined =>
  (r.options as Array<{ id: string; label: string }>).find((x) => x.id === r.optionId)?.label;

/** 답이 온 지 [olderThanMs] 넘었는데 작업이 아직 허락 대기인 요청: 재개 job 이 못 들어갔거나 잃었다. */
export async function stuckAnswers(db: Db, before: Date): Promise<Array<{ requestId: string; taskId: string; userId: string }>> {
  const rows = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, userId: permissionRequests.userId })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.status, 'answered'), eq(tasks.status, 'awaiting_permission'), lt(permissionRequests.answeredAt, before)));
  const stuck = [];
  for (const r of rows) if (await isResumable(db, r.taskId, r.requestId)) stuck.push(r);
  return stuck;
}

export interface AwaitInput {
  userId: string;
  taskId: string;
  requestId: string;
  startedAt: Date;
  askedAt: Date;
  /** 이 시각까지만 컨테이너를 쥔다. */
  holdUntil: Date;
  pollMs: number;
  now: () => Date;
  /** worker 가 내려가는 중(SIGTERM). */
  stop?: AbortSignal;
  /** 컨테이너가 아직 있는가(launcher 의 최대 나이 정리가 지웠을 수 있다). */
  alive?: () => Promise<boolean>;
  /** 답 없이 내렸고 까닭이 다른 일에 비킨 것(`yield`)이거나 쥘 시간이 지난 것(`timeout`)일 때 알린다. */
  onRelease?: (why: 'yield' | 'timeout') => void;
}

/**
 * 컨테이너를 쥔 채 답을 기다린다(Redis 알림, 놓치면 `pollMs` 마다 다시 읽기). 답이 오면 `awaiting_permission → running` 을
 * 이긴 쪽만 같은 화면에서 이어 간다. `holdUntil`·비켜 달라는 신호·`stop`·구독이나 DB 오류는 「내림」으로 가고, 그때와 이어 갈 수 없을 때는 null 이다 —
 * 작업은 허락 대기에 남고 부른 쪽이 컨테이너를 내린다.
 */
export async function awaitAnswer(deps: { db: Db; redis: Redis }, o: AwaitInput): Promise<{ answer: string; answeredBy: string | null; optionId: string | null; optionLabel?: string; card: AnsweredCard; startedAt: Date } | null> {
  const { db, redis } = deps;
  const sub = subscriberConnection(redis);
  let wake = (): void => {};
  let broken = false;
  let preempted = false;
  const onStop = (): void => wake();
  o.stop?.addEventListener('abort', onStop);
  try {
    sub.on('message', (channel: string, from: string) => {
      // 자기 작업의 낡은 재개 job 이 쏜 신호로는 비키지 않는다.
      if (channel === preemptChannel(o.userId)) {
        if (from === o.taskId) return;
        preempted = true;
      }
      wake();
    });
    sub.on('error', () => {
      broken = true;
      wake();
    });
    await sub.subscribe(permissionChannel(o.taskId), preemptChannel(o.userId));
    for (;;) {
      // 읽기 전에 귀를 연다: 읽는 사이에 온 알림을 놓치지 않는다.
      let timer: NodeJS.Timeout | undefined;
      const woke = new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, Math.max(0, Math.min(o.pollMs, o.holdUntil.getTime() - o.now().getTime())));
      });
      try {
        const [r] = await db.select().from(permissionRequests).where(eq(permissionRequests.id, o.requestId)).limit(1);
        if (!r || r.containerReleasedAt) return null;
        if (r.status === 'answered') {
          const at = o.now();
          if (o.alive && !(await o.alive())) {
            await markReleased(db, o.requestId, at);
            return null;
          }
          // 기다린 시간은 경과 시간에서 뺀다. 소식 시각도 같은 갱신에 쓴다(곧바로 끊긴 작업으로 닫지 않게).
          const startedAt = new Date(o.startedAt.getTime() + (at.getTime() - o.askedAt.getTime()));
          const held = db.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.id, o.requestId), isNull(permissionRequests.containerReleasedAt)));
          const won = await db
            .update(tasks)
            .set({ status: 'running', startedAt, heartbeatAt: at })
            .where(and(eq(tasks.id, o.taskId), eq(tasks.status, 'awaiting_permission'), exists(held)))
            .returning({ id: tasks.id });
          if (won.length === 0) return null;
          return { answer: r.answerText ?? '', answeredBy: r.answeredBy, optionId: r.optionId, optionLabel: optionLabelOf(r), card: answeredCardOf(r), startedAt };
        }
        if (broken || preempted || o.stop?.aborted || o.now() >= o.holdUntil) {
          if (await releaseContainer(db, o.requestId, o.now())) {
            if (preempted) o.onRelease?.('yield');
            else if (!broken && !o.stop?.aborted) o.onRelease?.('timeout');
            return null;
          }
          continue; // 졌다: 그 사이 답이 왔거나 이미 내려졌다.
        }
        await woke;
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    // 내림에 이기면 작업은 허락 대기에 남는다. 지면(그 사이 확정) 오류를 그대로 올린다.
    if (await releaseContainer(db, o.requestId, o.now())) {
      logFailure('permission_wait_failed', { taskId: o.taskId }, e);
      return null;
    }
    throw e;
  } finally {
    o.stop?.removeEventListener('abort', onStop);
    sub.disconnect();
  }
}
