import { and, asc, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { cards, messages, permissionRequests, pickles, taskSteps, tasks, type Db } from '@pickle/db';
import type { TaskCardState } from '@pickle/events';
import type { OpenPermission } from '@pickle/agent';
import { listRules } from './settings.js';
import { permissionOutcomeText } from './texts.js';

export interface WaitingPermission extends OpenPermission {
  taskId: string;
  task: string;
}

/** 답을 기다리는(작업이 허락 대기인) 요청들. */
export async function openPermissions(db: Db, userId: string): Promise<WaitingPermission[]> {
  const rows = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, task: tasks.title, title: permissionRequests.title, options: permissionRequests.options, rows: permissionRequests.rows })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'), eq(tasks.status, 'awaiting_permission')))
    .orderBy(asc(permissionRequests.createdAt));
  return rows.map((r) => ({ ...r, task: r.task ?? '작업', options: r.options as OpenPermission['options'], rows: r.rows as OpenPermission['rows'] }));
}

/** 문맥에 싣는 최근 허락의 수와 기간. */
const RECORD_LIMIT = 5;
const RECORD_AGE_MS = 24 * 60 * 60_000;

/**
 * 최근에 답을 받은 허락과 그 뒤에 한 일(명세 §6). 작업의 이력은 넘겨받은 때에서 멈춰 있어, 그 뒤에 다른 작업에서
 * 받은 허락과 결과는 여기로만 들어간다. [excludeTaskId] 의 것은 그 작업의 이력에 이미 있다.
 */
export async function permissionRecords(db: Db, userId: string, excludeTaskId?: string): Promise<string[]> {
  const rows = await db
    .select({ request: permissionRequests, task: tasks.title, status: tasks.status, card: cards.state })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(
      and(
        eq(permissionRequests.userId, userId),
        eq(permissionRequests.status, 'answered'),
        gt(permissionRequests.answeredAt, new Date(Date.now() - RECORD_AGE_MS)),
        ...(excludeTaskId ? [ne(permissionRequests.taskId, excludeTaskId)] : []),
      ),
    )
    .orderBy(desc(permissionRequests.answeredAt))
    .limit(RECORD_LIMIT);
  if (rows.length === 0) return [];
  const taskIds = rows.map((r) => r.request.taskId);
  const steps = await db.select().from(taskSteps).where(and(inArray(taskSteps.taskId, taskIds), ne(taskSteps.tool, 'ask_permission'))).orderBy(asc(taskSteps.seq));
  const finals = await db
    .select({ clientId: messages.clientId, body: messages.body })
    .from(messages)
    .where(and(eq(messages.userId, userId), inArray(messages.clientId, taskIds.map((id) => `task-final:${id}`))));
  return rows.reverse().map(({ request, task, status, card }) =>
    permissionOutcomeText({
      title: request.title,
      rows: request.rows as Array<{ label: string; value: string }>,
      answer: request.answerText ?? '',
      answeredBy: request.answeredBy,
      task: task ?? '작업',
      status,
      declined: (card as TaskCardState | null)?.declined === true,
      steps: steps.filter((s) => s.taskId === request.taskId && s.startedAt !== null && s.startedAt >= request.answeredAt!).map((s) => s.label),
      result: (finals.find((f) => f.clientId === `task-final:${request.taskId}`)?.body as { text?: string } | undefined)?.text,
    }),
  );
}

/** 시스템 프롬프트에서 모델을 부를 때마다 DB 에서 다시 읽는 값(둘째 조각 명세 §6). */
export async function promptState(db: Db, userId: string, taskId?: string) {
  const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
  const waiting = await openPermissions(db, userId);
  return {
    pickleName: p?.name ?? '피클',
    autonomy: p?.autonomy,
    rules: await listRules(db, userId),
    records: await permissionRecords(db, userId, taskId),
    waiting: waiting.map((w) => ({ task: w.task, title: w.title, options: w.options.map((o) => o.label) })),
    open: waiting,
  };
}
