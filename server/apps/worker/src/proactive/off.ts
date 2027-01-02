// 먼저 말하기의 끄기·켜기(명세 22 §9): 끈 즉시 그 갈래의 열린 제안·모음·예약을 한 트랜잭션에서 거둔다.
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { ProactiveKind } from '@pickle/agent';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { isOff, muted, proactiveOf, type Mute, type Proactive } from '@pickle/core/base/proactive.js';
import { cards, heldNotices, pendingActions, schedules, users, type DbExecutor } from '@pickle/db';
import { cancelRunsTx, lockScheduleOwner, patchCardTx, publishEnvelope, publishEvent, ScheduleError, updateSchedule, type Envelope, type ScheduleRow } from '@pickle/events';
import { suggestionKind, type SuggestionPayload } from './suggestions.js';
import { writeValues } from '../connect/calendarCard.js';
import { sameEvent } from '../connect/deviceCalendar.js';
import { instantOf } from '@pickle/protocol';

const MUTES_MAX = 20;

export interface Change {
  on: boolean;
  kinds: ProactiveKind[];
  mute?: Mute;
}

/** 먼저 말하기가 거두는 예약의 갈래. 사용자가 정한 것은 undefined. */
function scheduleKind(s: Pick<ScheduleRow, 'kind' | 'target'>): ProactiveKind | undefined {
  if (s.kind === 'briefing') return 'briefing';
  if (s.kind === 'check_reply') return 'reply_check';
  const origin = s.kind === 'reminder' ? (s.target as { origin?: string } | null)?.origin : undefined;
  return origin === 'deadline' ? 'deadline' : origin === 'follow_up' ? 'followup' : undefined;
}

export const sameMute = (a: Mute, b: Mute) => a.type === b.type && (!b.value || a.value.toLocaleLowerCase('tr') === b.value.toLocaleLowerCase('tr'));

function changed(p: Proactive, c: Change, now: Date): Proactive {
  const off = { ...p.off };
  for (const kind of c.kinds) {
    if (!c.on) off[kind] = { off: true };
    else if (isOff(p, kind)) off[kind] = { since: now.toISOString() };
  }
  const mute = c.mute;
  const mutes = !mute ? p.mutes : c.on ? p.mutes.filter((m) => !sameMute(m, mute)) : [...p.mutes.filter((m) => !sameMute(m, mute)), mute].slice(-MUTES_MAX);
  return { off, mutes };
}

/** 그 제안들의 답을 기다리는 일정 카드를 닫는다. */
async function closeAdds(tx: DbExecutor, userId: string, ids: string[]): Promise<Envelope[]> {
  const mine = eq(pendingActions.userId, userId);
  const open = await tx
    .select({ id: pendingActions.id, version: pendingActions.version })
    .from(pendingActions)
    .where(and(mine, eq(pendingActions.kind, 'calendar_add'), inArray(pendingActions.state, ['open', 'failed']), sql`${pendingActions.payload}->>'suggestionId' IN ${ids}`))
    .for('update');
  const envs: Envelope[] = [];
  for (const a of open) {
    await tx.update(pendingActions).set({ state: 'dismissed', version: a.version + 1 }).where(eq(pendingActions.id, a.id));
    const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
    if (!card) continue;
    const { env } = await patchCardTx(tx, {
      userId,
      cardId: card.id,
      ops: [{ op: 'replace', path: '/status', value: 'dismissed' }, { op: 'replace', path: '/statusText', value: '닫았어요' }, { op: 'replace', path: '/version', value: a.version + 1 }],
    });
    if (env) envs.push(env);
  }
  return envs;
}

/** 열린 제안과 그 일정 카드를 닫고, 모아 둔 알림에서 뺀다. */
async function retract(tx: DbExecutor, userId: string, ids: string[]): Promise<Envelope[]> {
  if (ids.length === 0) return [];
  const mine = eq(pendingActions.userId, userId);
  await tx.update(pendingActions).set({ state: 'dismissed' }).where(and(mine, inArray(pendingActions.id, ids)));
  await tx.delete(heldNotices).where(and(eq(heldNotices.userId, userId), eq(heldNotices.kind, 'suggestion'), inArray(heldNotices.refId, ids)));
  const envs = await closeAdds(tx, userId, ids);
  // 제안의 단추 카드.
  const buttons = await tx
    .select({ id: cards.id, version: pendingActions.version })
    .from(cards)
    .innerJoin(pendingActions, eq(pendingActions.id, cards.actionId))
    .where(and(mine, eq(pendingActions.kind, 'suggestion'), inArray(pendingActions.id, ids)));
  for (const b of buttons) {
    const { env } = await patchCardTx(tx, {
      userId,
      cardId: b.id,
      ops: [{ op: 'replace', path: '/status', value: 'dismissed' }, { op: 'replace', path: '/statusText', value: '닫았어요' }, { op: 'replace', path: '/version', value: b.version }],
    });
    if (env) envs.push(env);
  }
  return envs;
}

/** 아직 답을 기다리는 제안. 24시간으로 닫혔어도 승인을 기다리는 일정 카드가 남은 것을 든다. */
const waitingOf = (db: DbExecutor, userId: string) =>
  db
    .select({ id: pendingActions.id, payload: pendingActions.payload })
    .from(pendingActions)
    .where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'suggestion'), sql`(${pendingActions.state} = 'open' OR ${pendingActions.id}::text IN (SELECT a.payload->>'suggestionId' FROM pending_actions a WHERE a.user_id = ${userId} AND a.kind = 'calendar_add' AND a.state IN ('open', 'failed')))`));

/** 제안한 일정이 캘린더에 들어갔으면 닫는다(명세 22 §4). 답장이 남은 것은 일정 카드만 닫고 답장 제안으로 남긴다. */
export async function closeAdded(
  deps: Pick<FeatureDeps, 'db' | 'redis'>,
  userId: string,
  changed: ReadonlyArray<{ title: string; start: Date | null; end: Date | null; allDay: boolean; cancelled: boolean }>,
  timeZone: string,
): Promise<void> {
  const added = changed.flatMap((e) => (e.cancelled || !e.start || !e.end ? [] : [{ id: '', title: e.title, start: e.start, end: e.end, allDay: e.allDay, place: null }]));
  if (added.length === 0) return;
  const envs = await deps.db.transaction(async (tx) => {
    if (!(await lockScheduleOwner(tx, userId))) return [];
    const done = (await waitingOf(tx, userId)).filter(({ payload }) => {
      const { event } = payload as SuggestionPayload;
      if (!event) return false;
      const values = writeValues(event, timeZone);
      const at = (v: string) => (values.allDay ? instantOf(new Date(`${v}T00:00:00Z`), timeZone) : new Date(v));
      const wanted = { id: '', title: values.title, start: at(values.start), end: at(values.end), allDay: values.allDay, place: null };
      return added.some((e) => sameEvent(e, wanted));
    });
    const replies = done.filter((r) => (r.payload as SuggestionPayload).reply).map((r) => r.id);
    const out = await retract(tx, userId, done.filter((r) => !replies.includes(r.id)).map((r) => r.id));
    if (replies.length === 0) return out;
    await tx.update(pendingActions).set({ payload: sql`${pendingActions.payload} || '{"type": "reply"}'::jsonb` }).where(and(eq(pendingActions.userId, userId), inArray(pendingActions.id, replies)));
    return [...out, ...(await closeAdds(tx, userId, replies))];
  });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

/** 말로 거절한 일정 제안: 그 일정 카드까지 닫는다. */
export async function dismissSuggestion(deps: Pick<FeatureDeps, 'db' | 'redis'>, userId: string, id: string): Promise<void> {
  const envs = await deps.db.transaction((tx) => retract(tx, userId, [id]));
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

/** 다시 켠 갈래의 예약 가운데 때가 남은 것을 다시 켠다. 지워진 것은 되살리지 않는다. */
async function resume(deps: FeatureDeps, userId: string, kinds: readonly ProactiveKind[]): Promise<void> {
  const now = deps.now();
  const rows = await deps.db.select().from(schedules).where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt)));
  for (const s of rows) {
    const kind = scheduleKind(s);
    if (!kind || !kinds.includes(kind) || s.state !== 'paused' || s.pausedReason !== 'proactive' || (s.expiresAt && s.expiresAt <= now)) continue;
    try {
      await updateSchedule(deps.db, deps.redis, { userId, id: s.id, state: 'on' }, now);
    } catch (e) {
      if (!(e instanceof ScheduleError)) throw e;
    }
  }
}

export async function applyProactive(deps: FeatureDeps, userId: string, c: Change): Promise<void> {
  const now = deps.now();
  const done = await deps.db.transaction(async (tx) => {
    // 제안을 적는 쪽(`saveSuggestions`)과 같은 잠금이다.
    if (!(await lockScheduleOwner(tx, userId))) return { envs: [] as Envelope[], moved: [] as string[] };
    const next = changed(await proactiveOf(tx, userId), c, now);
    await tx.update(users).set({ proactiveOff: next.off, proactiveMutes: next.mutes }).where(eq(users.id, userId));
    if (c.on) return { envs: [], moved: [] };
    const mute = c.mute ? [c.mute] : [];
    const open = await waitingOf(tx, userId);
    const ids = open
      .filter(({ payload }) => {
        const s = payload as SuggestionPayload;
        return c.kinds.includes(suggestionKind(s)) || muted(mute, { from: s.from, titles: [s.subject ?? '', s.event?.title ?? '', s.name ?? '', ...(s.events ?? []).map((e) => e.title)] });
      })
      .map((r) => r.id);
    const envs = await retract(tx, userId, ids);
    const rows = await tx.select().from(schedules).where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt), ne(schedules.state, 'ended')));
    const moved: string[] = [];
    for (const s of rows) {
      const kind = scheduleKind(s);
      if (!kind) continue;
      const target = (s.target ?? {}) as { from?: string; subject?: string };
      const dropped = kind === 'deadline' && muted(mute, { from: target.from, titles: [target.subject ?? ''] });
      if (!dropped && !(c.kinds.includes(kind) && s.state === 'on')) continue;
      await tx
        .update(schedules)
        .set({ version: s.version + 1, nextAt: null, ...(dropped ? { deletedAt: now, instruction: '', target: sql`${schedules.target} - 'say' - 'from' - 'subject'` } : { state: 'paused', pausedReason: 'proactive', target: sql`${schedules.target} - 'kept'` }) })
        .where(eq(schedules.id, s.id));
      await cancelRunsTx(tx, s.id, now, { running: true });
      await tx.delete(heldNotices).where(and(eq(heldNotices.userId, userId), eq(heldNotices.kind, 'proactive'), eq(heldNotices.refId, s.id)));
      moved.push(s.id);
    }
    return { envs, moved };
  });
  for (const env of done.envs) await publishEnvelope(deps.redis, userId, env);
  for (const scheduleId of done.moved) await publishEvent(deps.db, deps.redis, userId, 'schedule.updated', { scheduleId });
  if (c.on) await resume(deps, userId, c.kinds);
}
