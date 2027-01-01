// `computer` 큐의 지켜보기 확인 job(명세 11 §9 「컴퓨터」). 예약 몫의 자리를 쓰고 사용자의 일 뒤에 선다.
// 못 들어가면 기다리지 않고 버린다: 다음 차례에 다시 본다.
import { automations, automationUsage, messages, users } from '@pickle/db';
import { DEFAULT_TIME_ZONE, everyText, wallTime } from '@pickle/protocol';
import { isSeatWatch, seatEveryMs, webEveryMs } from '@pickle/core/automation/seats.js';
import { and, eq, gt, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { firstSaidId, pauseAutomation, tellAutomation } from '@pickle/core/automation/engine.js';
import { takeUsage } from '../base/automationUsage.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { publishEvent } from '@pickle/events';
import { runAutomationJob } from '@pickle/core/base/feature.js';
import type { ScheduleSeat } from '../run/slots.js';
import { LockBusy, type UserLock } from '@pickle/core/base/userLock.js';
import { pageReader, type ComputerContext } from './computerReader.js';
import { FIRST_RETRY_AFTER, JITTER } from './watcher.js';

/** 사람당 하루에 컴퓨터로 보는 횟수. */
export const WATCH_RUNS_PER_DAY = 8;
/** 확인하는 동안의 임대. 고아 정리는 임대가 살아 있는 컴퓨터를 지우지 않는다. */
const LEASE_MS = 10 * 60_000;

export const COMPUTER_EVERY_TEXT = '이 페이지는 작업 컴퓨터로 봐야 해서 3시간마다 확인해요';

async function usedToday(deps: FeatureDeps, userId: string): Promise<number> {
  const [u] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  const day = wallTime(deps.now(), u?.timezone ?? DEFAULT_TIME_ZONE).toISOString().slice(0, 10);
  const [row] = await deps.db
    .select({ n: sql<number>`coalesce(sum(${automationUsage.count}), 0)::int` })
    .from(automationUsage)
    .where(and(eq(automationUsage.userId, userId), isNull(automationUsage.automationId), eq(automationUsage.day, day), eq(automationUsage.kind, 'computer')));
  return row!.n;
}

export async function runWatchJob(
  features: Features,
  o: Omit<ComputerContext, 'used'> & { seat: ScheduleSeat; lock: UserLock; job: { automationId: string; userId: string } },
): Promise<void> {
  const { deps } = features;
  const { automationId, userId } = o.job;
  // 기능을 끈 배포에서는 남은 job 을 버린다.
  if (!features.list.some((m) => m.automationJob && !m.automationsOff) || (await o.userBusy())) return;
  const release = await o.seat.take(automationId);
  if (!release) return;
  try {
    await o.lock.run(userId, async () => {
      const where = and(eq(automations.id, automationId), eq(automations.userId, userId), eq(automations.state, 'on'), isNull(automations.deletedAt));
      const free = or(isNull(automations.leaseUntil), lte(automations.leaseUntil, deps.now()));
      const [automation] = await deps.db.update(automations).set({ leaseUntil: new Date(deps.now().getTime() + LEASE_MS) }).where(and(where, free)).returning();
      if (!automation) return;
      const done = () => deps.db.update(automations).set({ leaseUntil: null }).where(eq(automations.id, automationId));
      if (automation.method !== 'computer') {
        const [other] = await deps.db
          .select({ id: automations.id })
          .from(automations)
          .where(and(eq(automations.userId, userId), eq(automations.state, 'on'), isNull(automations.deletedAt), eq(automations.method, 'computer'), ne(automations.id, automationId)))
          .limit(1);
        if (other) {
          await done();
          return pauseAutomation(deps, automation, 'computer_limit');
        }
      }
      // 좌석 지켜보기는 간격과 끝나는 때가 한도라 하루 몫을 쓰지 않는다.
      const seats = isSeatWatch(automation.trigger);
      if (!seats && (await usedToday(deps, userId)) >= WATCH_RUNS_PER_DAY) return void (await done());
      // 다시 켠 뒤의 첫 확인은 첫 말풍선을 되풀이하지 않으므로, 컴퓨터로 넘어간 것을 따로 알려야 한다.
      // rewound-ok: 이미 냈는지 찾는다
      const [said] = await deps.db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, firstSaidId(automationId))));
      const ctx: ComputerContext = { computer: o.computer, ...(o.loginStates ? { loginStates: o.loginStates } : {}), userBusy: o.userBusy, ...(o.limitMs ? { limitMs: o.limitMs } : {}) };
      try {
        await pageReader.inside(automationId, ctx, () => runAutomationJob(features, { kind: 'web', userId, automationId }));
      } finally {
        if (ctx.used && !seats) await takeUsage(deps.db, { userId, automationId: null, kind: 'computer', max: WATCH_RUNS_PER_DAY, now: deps.now() });
      }
      if (!ctx.used) return;
      const [after] = await deps.db.select().from(automations).where(where);
      if (after?.method !== 'computer') return;
      // 확인하는 사이에 당긴 것(지난 시각으로 바뀐 것)은 남긴다.
      const notPulled = or(automation.nextCheckAt ? eq(automations.nextCheckAt, automation.nextCheckAt) : undefined, gt(automations.nextCheckAt, deps.now()));
      // 첫 확인이 실패해 곧 다시 보기로 한 것은 늦추지 않는다.
      const retrying = !after.baselineAt && after.nextCheckAt !== null && after.nextCheckAt.getTime() <= deps.now().getTime() + FIRST_RETRY_AFTER;
      // 확인이 흩뜨린 주기보다 뒤로 잡은 것(하루 한도)은 당기지 않는다.
      const next = new Date(deps.now().getTime() + webEveryMs(automation.trigger, 'computer'));
      const notLater = or(isNull(automations.nextCheckAt), lt(automations.nextCheckAt, new Date(next.getTime() + JITTER)));
      if (!retrying) await deps.db.update(automations).set({ nextCheckAt: next }).where(and(eq(automations.id, automationId), notPulled, notLater));
      // 첫 확인이 끝났거나 주기가 한 시간에서 바뀌었을 때만 화면이 다시 읽는다.
      if (after.baselineAt && (!automation.baselineAt || automation.method !== 'computer')) await publishEvent(deps.db, deps.redis, userId, 'schedule.updated', { scheduleId: automationId });
      // 첫 확인의 말풍선이 주기를 함께 말한다. 그 뒤에 컴퓨터로 넘어간 것만 따로 알린다.
      if (automation.method === 'computer') return;
      if (automation.baselineAt || said) await tellAutomation(deps, after, `automation-computer:${automationId}`, seats ? `이 페이지는 작업 컴퓨터로 봐야 해서 ${everyText(seatEveryMs('computer'))}마다 확인해요` : COMPUTER_EVERY_TEXT);
    });
  } catch (e) {
    if (!(e instanceof LockBusy)) throw e;
  } finally {
    await release();
  }
}
