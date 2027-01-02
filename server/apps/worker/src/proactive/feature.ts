// 먼저 말하기의 worker 모듈(명세 22 §4). 확인 자체는 자동화와 같은 연결 확인(`mailWatcher`)이 한다: 여기서는 때를 잡는다.
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { logFailure } from '@pickle/agent';
import type { WorkerFeature, FeatureDeps } from '@pickle/core/base/feature.js';
import { connections, pendingActions, users } from '@pickle/db';
import { acceptSuggestion, requeueAccepted } from './answer.js';
import { CHECK_EVERY_MS } from './policy.js';
import { postSuggestions, releaseHeld, retireSuggestions } from './suggestions.js';
import { suggestionTools } from './tool.js';

/** 연결 확인의 임대. 자동화의 확인과 같은 것을 나눠 쓴다. */
const LEASE_MS = 4 * 60_000;
const CLAIM_BATCH = 100;
/** 적고도 올리지 못한 제안은 이만큼 지나 다시 올린다. */
const REPOST_AFTER_MS = 60_000;

const free = (now: Date) => or(isNull(connections.watchLeaseUntil), lte(connections.watchLeaseUntil, now));

const dueMail = (deps: FeatureDeps, now: Date) =>
  deps.db
    .select({ id: connections.id, userId: connections.userId, at: connections.nextWatchAt })
    .from(connections)
    .innerJoin(users, eq(users.id, connections.userId))
    .where(
      and(
        eq(connections.mailOn, true),
        eq(connections.status, 'connected'),
        or(isNull(connections.nextWatchAt), lte(connections.nextWatchAt, now)),
        free(now),
        isNull(users.suspendedAt),
        isNull(users.deletingAt),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(sql`${connections.nextWatchAt} ASC NULLS FIRST`)
    .limit(CLAIM_BATCH);

async function claim(deps: FeatureDeps, c: { id: string; userId: string }, trigger: 'mail' | 'calendar', now: Date): Promise<void> {
  try {
    const next = new Date(now.getTime() + CHECK_EVERY_MS);
    const claimed = await deps.db
      .update(connections)
      .set({
        watchLeaseUntil: new Date(now.getTime() + LEASE_MS),
        ...(trigger === 'mail' ? { nextWatchAt: next } : { nextCalendarWatchAt: next }),
        proactiveSince: sql`COALESCE(${connections.proactiveSince}, ${now.toISOString()}::timestamptz)`,
      })
      .where(and(eq(connections.id, c.id), free(now)))
      .returning({ id: connections.id });
    if (claimed.length > 0) await deps.queues.automations.add('check', { kind: 'connection', userId: c.userId, connectionId: c.id, trigger }, { jobId: `watch-${c.id}-${trigger}` });
  } catch (e) {
    logFailure('proactive_claim_failed', { connectionId: c.id }, e);
  }
}

const dueCalendar = (deps: FeatureDeps, now: Date) =>
  deps.db
    .select({ id: connections.id, userId: connections.userId, at: connections.nextCalendarWatchAt })
    .from(connections)
    .innerJoin(users, eq(users.id, connections.userId))
    .where(
      and(
        eq(connections.calendarOn, true),
        inArray(connections.provider, ['google', 'microsoft']),
        eq(connections.status, 'connected'),
        or(isNull(connections.nextCalendarWatchAt), lte(connections.nextCalendarWatchAt, now)),
        free(now),
        isNull(users.suspendedAt),
        isNull(users.deletingAt),
        isNull(users.deletedAt),
      ),
    )
    .orderBy(sql`${connections.nextCalendarWatchAt} ASC NULLS FIRST`)
    .limit(CLAIM_BATCH);


/**
 * 메일과 일정의 확인 때는 따로 두고 임대는 나눠 쓴다. 둘 다 때가 됐으면 더 오래 밀린 것부터 잡는다:
 * 앞의 것이 늘 임대를 먼저 가져가면 뒤의 것이 밀린다.
 */
async function claimWatches(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const due = [
    ...(await dueMail(deps, now)).map((c) => ({ ...c, trigger: 'mail' as const })),
    ...(await dueCalendar(deps, now)).map((c) => ({ ...c, trigger: 'calendar' as const })),
  ].sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0));
  for (const c of due) await claim(deps, c, c.trigger, now);
}

export const proactiveFeature: WorkerFeature = {
  name: 'proactive',
  connectJobs: { suggestion: (deps, job) => acceptSuggestion(deps, job) },
  chatTools: suggestionTools,
  async sweep(deps) {
    await retireSuggestions(deps);
    await releaseHeld(deps);
    await requeueAccepted(deps);
    await claimWatches(deps);
    const createdBefore = new Date(deps.now().getTime() - REPOST_AFTER_MS);
    const left = await deps.db
      .selectDistinct({ userId: pendingActions.userId })
      .from(pendingActions)
      .where(and(eq(pendingActions.kind, 'suggestion'), eq(pendingActions.state, 'open'), sql`NOT ${pendingActions.payload} ? 'posted' AND NOT ${pendingActions.payload} ? 'held'`, lte(pendingActions.createdAt, createdBefore)));
    for (const { userId } of left) await postSuggestions(deps, userId, { createdBefore });
  },
};
