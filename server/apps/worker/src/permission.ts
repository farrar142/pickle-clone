import { and, count, eq } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import type { Redis } from 'ioredis';
import { permissionAnswerText, permissionTaskLimitText, permissionWaitingLimitText, type PermissionInput } from '@pickle/agent';
import { cards, permissionRequests, taskSteps, tasks, type Db } from '@pickle/db';
import { createPermissionCardTx, patchCardTx, permissionChannel, publishEnvelope } from '@pickle/events';
import type { ResultFile } from './artifacts.js';
import { transitionTask } from './taskState.js';

export interface PermissionLimits {
  holdSeconds: number;
  maxWaiting: number;
  maxAsksPerTask: number;
  /** 알림을 놓쳤을 때를 위해 요청 행을 다시 읽는 간격. */
  pollMs: number;
}

export const DEFAULT_PERMISSION_LIMITS: PermissionLimits = { holdSeconds: 600, maxWaiting: 5, maxAsksPerTask: 5, pollMs: 30_000 };

export const WAITING_LABEL = '허락을 기다리는 중';

/** `tasks.resume`: 컨테이너를 내렸다가 이어 갈 때 되살릴 것. */
export interface ResumeState {
  messages: ModelMessage[];
  state: { seq: number; resultFiles: ResultFile[]; flags: { fileWriteTried: boolean; fileWritten: boolean; lastToolOk: boolean }; stepCount: number };
}

export interface AskInput {
  userId: string;
  taskId: string;
  taskCardId: string;
  callId: string;
  input: PermissionInput;
  resume: ResumeState;
  now: Date;
}

/**
 * 허락을 여쭙는다: 요청 행·허락 카드·`running → awaiting_permission`·이어갈 이력·단계 줄·작업 카드 패치를 한 트랜잭션에 쓴다.
 * 한도를 넘었으면 아무것도 쓰지 않고 모델에 돌려줄 오류 글을 낸다.
 */
export async function askPermission(deps: { db: Db; redis: Redis }, limits: PermissionLimits, a: AskInput): Promise<{ requestId: string } | { error: string }> {
  const { db, redis } = deps;
  const [asked] = await db.select({ n: count() }).from(permissionRequests).where(eq(permissionRequests.taskId, a.taskId));
  if (asked!.n >= limits.maxAsksPerTask) return { error: permissionTaskLimitText(limits.maxAsksPerTask) };
  const [waiting] = await db.select({ n: count() }).from(tasks).where(and(eq(tasks.userId, a.userId), eq(tasks.status, 'awaiting_permission')));
  if (waiting!.n >= limits.maxWaiting) return { error: permissionWaitingLimitText(limits.maxWaiting) };

  const { emoji, title, rows } = a.input;
  const options = a.input.options.map((o, i) => ({ id: `o${i + 1}`, label: o.label }));
  const label = `허락을 여쭤봤어요: ${title}`;
  const out = await db.transaction(async (tx) => {
    // 카드 → 사용자 순서로 잠근다(답을 확정하는 쪽과 같은 순서).
    await tx.select({ id: cards.id }).from(cards).where(eq(cards.id, a.taskCardId)).for('update');
    if (!(await transitionTask(tx, a.taskId, 'awaiting_permission'))) throw new Error('작업이 허락을 기다릴 수 있는 상태가 아니다');
    await tx.update(tasks).set({ resume: a.resume }).where(eq(tasks.id, a.taskId));
    const [request] = await tx
      .insert(permissionRequests)
      .values({ userId: a.userId, taskId: a.taskId, callId: a.callId, emoji, title, rows, options, holdUntil: new Date(a.now.getTime() + limits.holdSeconds * 1000) })
      .returning({ id: permissionRequests.id });
    const requestId = request!.id;
    const { envs } = await createPermissionCardTx(tx, { userId: a.userId, taskId: a.taskId, requestId, state: { requestId, emoji, title, rows, options, status: 'open', answerText: null, answeredBy: null } });
    const seq = a.resume.state.seq;
    await tx.insert(taskSteps).values({ taskId: a.taskId, seq, tool: 'ask_permission', label, input: a.input, startedAt: a.now, endedAt: a.now });
    const patched = await patchCardTx(tx, {
      userId: a.userId,
      cardId: a.taskCardId,
      ops: [
        { op: 'add', path: '/steps/-', value: { seq, tool: 'ask_permission', label } },
        { op: 'replace', path: '/status', value: 'awaiting_permission' },
        { op: 'replace', path: '/currentLabel', value: WAITING_LABEL },
      ],
    });
    return { requestId, envs: [...envs, patched.env] };
  });
  for (const env of out.envs) await publishEnvelope(redis, a.userId, env);
  return { requestId: out.requestId };
}

const release = (db: Db, requestId: string, at: Date) =>
  db.update(permissionRequests).set({ containerReleasedAt: at }).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.status, 'open')));

/**
 * 컨테이너를 쥔 채 답을 기다린다(Redis 알림, 놓치면 `pollMs` 마다 다시 읽기). 답이 오면 `awaiting_permission → running` 을
 * 이긴 쪽만 같은 화면에서 이어 간다. 이어 갈 수 없으면 null. 기다리다 오류가 나면 컨테이너를 놓았다고 적고 던진다 —
 * 작업은 허락 대기에 남는다(실패로 가는 전이가 없다).
 */
export async function awaitAnswer(
  deps: { db: Db; redis: Redis },
  o: { taskId: string; requestId: string; startedAt: Date; askedAt: Date; pollMs: number; now: () => Date },
): Promise<{ answer: Parameters<typeof permissionAnswerText>[0]; startedAt: Date } | null> {
  const { db, redis } = deps;
  const sub = redis.duplicate();
  let wake = (): void => {};
  try {
    sub.on('message', () => wake());
    await sub.subscribe(permissionChannel(o.taskId));
    for (;;) {
      // 읽기 전에 귀를 연다: 읽는 사이에 온 알림을 놓치지 않는다.
      let timer: NodeJS.Timeout | undefined;
      const woke = new Promise<void>((resolve) => {
        wake = resolve;
        timer = setTimeout(resolve, o.pollMs);
      });
      try {
        const [r] = await db.select().from(permissionRequests).where(eq(permissionRequests.id, o.requestId)).limit(1);
        if (!r || r.containerReleasedAt) return null;
        if (r.status === 'answered') {
          const at = o.now();
          // 기다린 시간은 경과 시간에서 뺀다. 소식 시각도 같은 갱신에 쓴다(곧바로 끊긴 작업으로 닫지 않게).
          const startedAt = new Date(o.startedAt.getTime() + (at.getTime() - o.askedAt.getTime()));
          const won = await db
            .update(tasks)
            .set({ status: 'running', startedAt, heartbeatAt: at })
            .where(and(eq(tasks.id, o.taskId), eq(tasks.status, 'awaiting_permission')))
            .returning({ id: tasks.id });
          const optionLabel = (r.options as Array<{ id: string; label: string }>).find((x) => x.id === r.optionId)?.label;
          return won.length > 0 ? { answer: { answeredBy: r.answeredBy as 'button' | 'chat', text: r.answerText!, optionLabel }, startedAt } : null;
        }
        await woke;
      } finally {
        clearTimeout(timer);
      }
    }
  } catch (e) {
    await release(db, o.requestId, o.now()).catch(() => {});
    throw e;
  } finally {
    sub.disconnect();
  }
}
