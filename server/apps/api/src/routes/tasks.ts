// 작업 목록·상세·취소 `/v1/tasks` 와 「한 일」 `/v1/history`(명세 16 §5). 남의 작업은 없는 것(404)이다.
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import { giveUpSetup } from '@pickle/core/connect/setupTask.js';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { artifacts, automations, cards, contacts, messages, pendingActions, peerErrands, phoneCalls, schedules, scheduleRuns, tasks, taskSteps, notRewound } from '@pickle/db';
import { ACTIVE_STATUSES, interruptTask, peerNameOf, taskOutcome } from '@pickle/events';
import { liveLeaseKey, phoneResultLabel, type HistoryItem, type HistoryPage, type TaskDetail, type TaskViewStatus } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { unpaidPurchase } from '@pickle/core/purchase/purchase.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HISTORY_PAGE = 30;
const UNTITLED = '작업';
const CANCEL_TEXT = '그만두기';
const NOT_PAID_LABEL = '결제하지 않았어요';

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');

type Task = typeof tasks.$inferSelect;

/** 「한 일」의 상태. 그만두라는 답으로 끝난 일은 취소와 같게 보인다(옛 앱이 아는 값이다). */
function viewStatus(t: Task, card: { declined?: boolean; unable?: boolean } | null | undefined): TaskViewStatus {
  const outcome = taskOutcome(t, card);
  return outcome === 'declined' ? 'cancelled' : outcome;
}

/** 쪽을 넘기는 자리: 때(ms)와 id. */
function cursorOf(value: unknown): { at: string; id: string } | null {
  if (value === undefined) return null;
  const [at, id] = typeof value === 'string' ? value.split('|') : [];
  if (!at || Number.isNaN(Date.parse(at)) || !id || !UUID.test(id)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
  return { at, id };
}

export function registerTaskRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, computerQueue } = ctx;
  const auth = requireAuth(ctx);

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, id: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST', url: string, handle: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handle(req, reply, req.auth!.userId, (req.params as { id?: string }).id ?? '');
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  async function own(userId: string, id: string): Promise<Task> {
    const [row] = UUID.test(id) ? await db.select().from(tasks).where(and(eq(tasks.id, id), eq(tasks.userId, userId))) : [];
    if (!row) throw notFound();
    return row;
  }

  async function originOf(t: Task): Promise<TaskDetail['origin']> {
    if (t.peerErrandId) {
      const [errand] = await db.select().from(peerErrands).where(eq(peerErrands.id, t.peerErrandId));
      if (!errand) return null;
      const other = errand.requesterId === t.userId ? errand.responderId : errand.requesterId;
      const [contact] = await db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, t.userId), eq(contacts.peerUserId, other)));
      return contact ? { kind: 'peer', name: await peerNameOf(db, t.userId, other) } : null;
    }
    if (!t.scheduleRunId) return null;
    const [run] = await db
      .select({ schedule: schedules.title, automation: automations.title })
      .from(scheduleRuns)
      .leftJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
      .leftJoin(automations, eq(automations.id, scheduleRuns.automationId))
      .where(eq(scheduleRuns.id, t.scheduleRunId));
    if (run?.automation) return { kind: 'automation', name: run.automation };
    return run?.schedule ? { kind: 'schedule', name: run.schedule } : null;
  }

  /** 이 작업이 올려 아직 끝나지 않은 전화. 작업을 취소해도 남는다. */
  async function keepsCall(taskId: string): Promise<boolean> {
    const rows = await db
      .select({ id: phoneCalls.id })
      .from(pendingActions)
      .innerJoin(phoneCalls, sql`${phoneCalls.id}::text = ${pendingActions.payload}->>'phoneCallId'`)
      .where(and(eq(pendingActions.taskId, taskId), eq(pendingActions.kind, 'phone_call'), isNull(phoneCalls.deletedAt), inArray(phoneCalls.status, ['awaiting_approval', 'scheduled', 'queued', 'calling', 'dialing', 'active', 'waiting_owner'])))
      .limit(1);
    return rows.length > 0;
  }

  /** 그만두라는 답으로 끝난 작업들. */
  /** 작업 카드에 적힌 「하지 않음」·「하지 못함」. */
  async function endedOf(taskIds: string[]): Promise<Map<string, { declined?: boolean; unable?: boolean }>> {
    if (taskIds.length === 0) return new Map();
    const rows = await db
      .select({ taskId: cards.taskId, state: cards.state })
      .from(cards)
      .where(and(inArray(cards.taskId, taskIds), isNull(cards.requestId), sql`${cards.state}->>'declined' = 'true' or ${cards.state}->>'unable' = 'true'`));
    return new Map(rows.map((r) => [r.taskId!, r.state as { declined?: boolean; unable?: boolean }]));
  }

  route('GET', '/v1/tasks/:id', async (_req, _reply, userId, id): Promise<TaskDetail> => {
    const task = await own(userId, id);
    // 단계의 입력값과 화면은 싣지 않는다.
    const steps = await db.select({ label: taskSteps.label, at: taskSteps.startedAt }).from(taskSteps).where(eq(taskSteps.taskId, task.id)).orderBy(asc(taskSteps.seq));
    const said = await db
      .select({ clientId: messages.clientId, body: messages.body })
      .from(messages)
      .where(and(notRewound, eq(messages.userId, userId), inArray(messages.clientId, [`task-final:${task.id}`, `task-failed:${task.id}`])));
    const failed = said.find((m) => m.clientId?.startsWith('task-failed:'));
    const [card] = said.some((m) => m.clientId?.startsWith('task-final:')) ? await db.select({ id: cards.id }).from(cards).where(and(eq(cards.taskId, task.id), isNull(cards.requestId))) : [];
    const files = await db
      .select({ id: artifacts.id, name: artifacts.name })
      .from(artifacts)
      // 사용자가 올린 첨부(`message_id`)는 만든 파일이 아니다.
      .where(and(eq(artifacts.userId, userId), eq(artifacts.taskId, task.id), isNull(artifacts.messageId), isNull(artifacts.deletedAt)))
      .orderBy(asc(artifacts.createdAt));
    const status = viewStatus(task, (await endedOf([task.id])).get(task.id));
    // 결제를 그만둔 일은 결제하지 않았다는 줄을 남긴다. 결제가 나갔을 수 있으면 적지 않는다.
    const unpaid = status === 'cancelled' && (await unpaidPurchase(db, task.id));
    const reason = (failed?.body as { text?: unknown } | undefined)?.text;
    return {
      id: task.id,
      title: task.title ?? UNTITLED,
      status,
      createdAt: task.queuedAt.toISOString(),
      finishedAt: task.finishedAt?.toISOString() ?? null,
      origin: await originOf(task),
      steps: [...steps.map((s) => ({ label: s.label, at: s.at?.toISOString() ?? null })), ...(unpaid ? [{ label: NOT_PAID_LABEL, at: task.finishedAt?.toISOString() ?? null }] : [])],
      resultCardId: card?.id ?? null,
      files,
      reason: typeof reason === 'string' ? reason : task.status === 'succeeded' && task.errorCode ? (task.errorCode === 'partial' ? '일부만 끝냈어요' : '하지 못했어요') : null,
      keepsCall: ACTIVE_STATUSES.some((s) => s === task.status) && (await keepsCall(task.id)),
      browserView: !!ctx.config.live && (await ctx.redis.exists(liveLeaseKey(task.id))) === 1,
    };
  });

  route('POST', '/v1/tasks/:id/cancel', async (_req, reply, userId, id) => {
    const task = await own(userId, id);
    // 네이버 메일 설정은 끝난 뒤에도 휴대폰이 받기 전이면 그만둘 수 있다.
    const gaveUp = await giveUpSetup({ db, redis }, userId, id);
    // 요청을 한 번 적었으면 몇 번을 불러도 받아들인다.
    if (task.cancelRequestedAt) return reply.status(204).send();
    const deps = { db, redis, computerQueue, log: (event: string, c: Record<string, unknown>, e: unknown) => app.log.error({ ...c, err: e }, event) };
    const reached = await interruptTask(deps, { userId, taskId: id, kind: 'cancel', text: CANCEL_TEXT });
    if (!reached && !gaveUp && !(await own(userId, id)).cancelRequestedAt) throw new ApiError(409, 'task_ending', '이미 끝나서 취소하지 못했어요.');
    return reply.status(204).send();
  });

  /** 새것부터 한 쪽. [phones] 면 대행 전화를 함께 섞는다. */
  async function page(userId: string, query: unknown, phones: boolean): Promise<HistoryPage> {
    const before = cursorOf((query as { before?: unknown }).before);
    const older = (at: SQL<Date>, id: AnyPgColumn) => (before ? or(sql`${at} < ${before.at}::timestamptz`, and(sql`${at} = ${before.at}::timestamptz`, sql`${id} < ${before.id}`)) : undefined);
    const taskAt = sql<Date>`date_trunc('milliseconds', ${tasks.queuedAt})`;
    const made = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.userId, userId), older(taskAt, tasks.id)))
      .orderBy(desc(taskAt), desc(tasks.id))
      .limit(HISTORY_PAGE + 1);
    const ended = await endedOf(made.map((t) => t.id));
    const phoneAt = sql<Date>`date_trunc('milliseconds', coalesce(${phoneCalls.calledAt}, ${phoneCalls.createdAt}))`;
    const called = !phones ? [] : await db
      .select()
      .from(phoneCalls)
      // 「전화 기록」과 같은 전화: 카드에서 멈춘 것은 전화가 아니다.
      .where(and(eq(phoneCalls.userId, userId), isNull(phoneCalls.deletedAt), ne(phoneCalls.status, 'awaiting_approval'), or(ne(phoneCalls.status, 'cancelled'), isNotNull(phoneCalls.calledAt)), older(phoneAt, phoneCalls.id)))
      .orderBy(desc(phoneAt), desc(phoneCalls.id))
      .limit(HISTORY_PAGE + 1);
    const all: HistoryItem[] = [
      ...made.map((t): HistoryItem => ({ kind: 'task', id: t.id, title: t.title ?? UNTITLED, status: viewStatus(t, ended.get(t.id)), at: t.queuedAt.toISOString() })),
      ...called.map((p): HistoryItem => ({ kind: 'phone', id: p.id, title: p.title ?? p.label, status: p.status, resultLabel: phoneResultLabel({ kind: p.kind, status: p.status, result: p.result, answered: !!p.answeredAt, busy: p.outcome === 'busy' }), at: (p.calledAt ?? p.createdAt).toISOString() })),
    ].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const items = all.slice(0, HISTORY_PAGE);
    const last = items.at(-1);
    return { items, next: all.length > HISTORY_PAGE && last ? `${last.at}|${last.id}` : null };
  }

  route('GET', '/v1/tasks', (req, _reply, userId) => page(userId, req.query, false));
  route('GET', '/v1/history', (req, _reply, userId) => page(userId, req.query, true));
}
