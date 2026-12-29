// 자동화의 알림(명세 11 §11): 신호의 말풍선과 폰 알림, 하루 20번을 넘은 것의 묶음, 밤사이 모은 것의 8시 알림.
// 밤에 울리지 않는 판정은 여기가 아니라 관문(`gate.ts`)이 한다.
import { and, asc, eq, gt, inArray, isNull, like, lt, ne, sql } from 'drizzle-orm';
import { automationEvents, automations, automationUsage, heldNotices, messages, permissionRequests, scheduleRuns, schedules, users, type DbExecutor } from '@pickle/db';
import { lockScheduleOwner, postMessageTx, publishEnvelope, UNFINISHED_RUNS, type NewMessage } from '@pickle/events';
import { wallTime, type AutomationTrigger } from '@pickle/protocol';
import type { FeatureDeps, WorkerFeature } from '../base/feature.js';
import { markColumns, NO_MARKS, readNow } from '../base/marks.js';
import { inBriefingWindow, isQuiet, isTimed, ringsAtNight } from '../notify/quiet.js';

export const DAILY_NOTICE_MAX = 20;
export const BUNDLE_LINES = 10;
export const BUNDLING_TEXT = `오늘 자동화 알림이 ${DAILY_NOTICE_MAX}번을 넘었어요. 다음 알림부터는 한 시간에 한 번 모아 알려 드려요.`;
export const AUTOMATION_PUSH_TITLE = '자동화 알림이 있어요';
export const heldPushTitle = (n: number) => `밤사이 알려 드릴 일이 ${n}건 있어요`;
export const heldBriefingLine = (n: number) => `밤사이 자동화가 알려 드린 것 ${n}건이 위에 있어요`;
const HOUR = 3_600_000;

const localDay = (at: Date, timeZone: string) => wallTime(at, timeZone).toISOString().slice(0, 10);

/**
 * 신호 하나의 알림. `new` 인 신호만 다루므로 여러 번 불러도 하나다.
 * 그날 `DAILY_NOTICE_MAX` 번을 넘으면 말풍선 없이 `held` 로 두고 한 시간 묶음에 싣는다.
 */
export async function noticeSignal(
  deps: FeatureDeps,
  o: { userId: string; automationId: string; eventId: string; message: Omit<NewMessage, 'userId' | 'clientId'>; pushTitle?: string },
): Promise<void> {
  const out = await deps.db.transaction(async (tx) => {
    const user = await lockScheduleOwner(tx, o.userId);
    const [row] = await tx
      .select({ status: automationEvents.status, trigger: automations.trigger })
      .from(automationEvents)
      .innerJoin(automations, eq(automations.id, automationEvents.automationId))
      .where(and(eq(automationEvents.id, o.eventId), eq(automations.id, o.automationId), eq(automations.userId, o.userId)))
      .for('update', { of: automationEvents });
    if (!user || row?.status !== 'new') return null;
    const [used] = await tx
      .insert(automationUsage)
      .values({ userId: o.userId, automationId: null, day: localDay(deps.now(), user.timezone), kind: 'notice', count: 1 })
      .onConflictDoUpdate({ target: [automationUsage.userId, automationUsage.automationId, automationUsage.day, automationUsage.kind], set: { count: sql`${automationUsage.count} + 1` } })
      .returning({ count: automationUsage.count });
    const bundled = used!.count > DAILY_NOTICE_MAX && !isTimed(row.trigger as AutomationTrigger);
    await tx.update(automationEvents).set({ status: bundled ? 'held' : 'delivered' }).where(eq(automationEvents.id, o.eventId));
    // 그날 처음 묶을 때만 남는다(clientId). 알림으로 세지 않고 폰도 울리지 않는다.
    if (bundled) {
      const note = await postMessageTx(tx, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: BUNDLING_TEXT }, clientId: `automation-bundling:${localDay(deps.now(), user.timezone)}` });
      return { env: note.env, ring: false };
    }
    const posted = await postMessageTx(tx, { ...o.message, userId: o.userId, clientId: `automation-event:${o.eventId}` });
    return { env: posted.env, ring: true };
  });
  if (!out?.env) return;
  await publishEnvelope(deps.redis, o.userId, out.env);
  if (!out.ring) return;
  await deps.push.sendNotice?.(o.userId, { type: 'schedule', scheduleId: o.automationId, title: o.pushTitle ?? AUTOMATION_PUSH_TITLE });
}

/** 지난 시까지 묶인 신호를 사람·날마다 말풍선 하나로 낸다. 폰은 그날 첫 묶음에만 울린다. */
async function flushBundles(deps: FeatureDeps): Promise<void> {
  const before = new Date(Math.floor(deps.now().getTime() / HOUR) * HOUR);
  const waiting = and(eq(automationEvents.status, 'held'), lt(automationEvents.createdAt, before), isNull(automations.deletedAt));
  const owners = await deps.db.selectDistinct({ userId: automations.userId }).from(automationEvents).innerJoin(automations, eq(automations.id, automationEvents.automationId)).where(waiting);
  for (const { userId } of owners) {
    const out = await deps.db.transaction(async (tx) => {
      const user = await lockScheduleOwner(tx, userId);
      if (!user) return null;
      const rows = await tx
        .select({ id: automationEvents.id, summary: automationEvents.summary, at: automationEvents.createdAt, title: automations.title, automationId: automations.id, trigger: automations.trigger, options: automations.options })
        .from(automationEvents)
        .innerJoin(automations, eq(automations.id, automationEvents.automationId))
        .where(and(waiting, eq(automations.userId, userId)))
        .orderBy(asc(automationEvents.createdAt), asc(automationEvents.id));
      if (rows.length === 0) return null;
      const day = localDay(rows[0]!.at, user.timezone);
      const [sent] = await tx.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), like(messages.clientId, `automation-bundle:${day}:%`))).limit(1);
      const lines = rows.slice(0, BUNDLE_LINES).map((r) => r.summary ?? `「${r.title}」`);
      const external = rows.some((r) => (r.trigger as AutomationTrigger).type !== 'cycle');
      const posted = await postMessageTx(tx, {
        userId,
        role: 'pickle',
        kind: 'text',
        body: { text: [`자동화 알림 ${rows.length}건`, ...lines].join('\n'), ...(external ? { external: true } : {}) },
        clientId: `automation-bundle:${day}:${rows[0]!.id}`,
        ...markColumns(external ? await readNow(tx) : NO_MARKS),
      });
      await tx.update(automationEvents).set({ status: 'delivered' }).where(inArray(automationEvents.id, rows.map((r) => r.id)));
      // 밤에도 알려 달라던 것이 섞였으면 그 자동화의 이름으로 울려 관문을 지나게 한다.
      return { env: posted.env, ring: sent ? null : (rows.find(ringsAtNight) ?? rows[0]!).automationId };
    });
    if (!out) continue;
    if (out.env) await publishEnvelope(deps.redis, userId, out.env);
    if (out.ring) await deps.push.sendNotice?.(userId, { type: 'schedule', scheduleId: out.ring, title: AUTOMATION_PUSH_TITLE });
  }
}

/**
 * 모은 것을 비우고 아직 알릴 것의 수와 그 자동화 하나를 돌려준다. 앱이 채팅을 띄운 뒤에 생긴 것만 세고, 이미 답한 물음은 뺀다.
 * 부르는 쪽이 사용자 잠금을 잡는다.
 */
export async function takeHeld(tx: DbExecutor, userId: string): Promise<{ count: number; automationId: string | null }> {
  const [u] = await tx.select({ seen: users.chatSeenAt }).from(users).where(eq(users.id, userId));
  const taken = await tx.delete(heldNotices).where(eq(heldNotices.userId, userId)).returning();
  const unseen = taken.filter((n) => !u?.seen || n.createdAt > u.seen);
  const asked = unseen.filter((n) => n.kind === 'request').map((n) => n.refId);
  const open = asked.length === 0 ? [] : await tx.select({ id: permissionRequests.id }).from(permissionRequests).where(and(inArray(permissionRequests.id, asked), eq(permissionRequests.status, 'open')));
  const count = unseen.length - asked.length + open.length;
  if (count === 0) return { count, automationId: null };
  // 알림의 `scheduleId` 자리에 넣을 자동화. 앱은 그 값이 비면 알림을 버린다.
  const [a] = await tx.select({ id: automations.id }).from(automations).where(eq(automations.userId, userId)).orderBy(sql`${automations.deletedAt} IS NOT NULL`, asc(automations.createdAt)).limit(1);
  return { count, automationId: a?.id ?? null };
}

/** 오늘 08:00~08:10 에 갈 브리핑이 아직 안 갔다. */
async function briefingComing(db: DbExecutor, userId: string, now: Date, timeZone: string): Promise<boolean> {
  const rows = await db
    .select({ deliverAt: scheduleRuns.deliverAt })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(and(eq(schedules.userId, userId), eq(schedules.kind, 'briefing'), ne(schedules.state, 'paused'), isNull(schedules.deletedAt), inArray(scheduleRuns.status, UNFINISHED_RUNS), gt(scheduleRuns.deliverAt, new Date(now.getTime() - HOUR))));
  return rows.some((r) => inBriefingWindow(r.deliverAt!, timeZone) && localDay(r.deliverAt!, timeZone) === localDay(now, timeZone));
}

/** 조용한 시간이 끝난 사람의 모은 것을 알림 하나로 보낸다. */
async function flushHeld(deps: FeatureDeps): Promise<void> {
  const owners = await deps.db.selectDistinct({ userId: heldNotices.userId }).from(heldNotices);
  for (const { userId } of owners) {
    const held = await deps.db.transaction(async (tx) => {
      const user = await lockScheduleOwner(tx, userId);
      const now = deps.now();
      if (!user || isQuiet(now, user.timezone)) return null;
      // 브리핑이 곧 가면 그 끝에 붙는다. 08:10 까지 못 가면 여기서 보낸다.
      if (inBriefingWindow(now, user.timezone) && (await briefingComing(tx, userId, now, user.timezone))) return null;
      return takeHeld(tx, userId);
    });
    if (held?.automationId) await deps.push.sendNotice?.(userId, { type: 'schedule', scheduleId: held.automationId, title: heldPushTitle(held.count) });
  }
}

export const automationNoticeFeature: WorkerFeature = {
  name: 'automation-notices',
  async sweep(deps) {
    await flushBundles(deps);
    await flushHeld(deps);
  },
};
