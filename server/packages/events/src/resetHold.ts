// 비밀번호를 다시 정하거나 계정을 복구하면 사용자 없이 도는 것(예약·자동화·「항상 허락」)을 멈춰 둔다(명세 09 §5).
// 지우지 않는다. 사용자가 앱에서 하나씩 다시 켠다.
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { automationEvents, automations, permissionRules, scheduleRuns, schedules, type Db, type DbExecutor } from '@pickle/db';
import { publishEnvelope, publishEvent, type Envelope } from './bus.js';
import { postMessageTx } from './messages.js';
import { UNFINISHED_RUNS } from './scheduleLimits.js';

export interface ResetHold {
  /** 멈춘 예약과 자동화의 id. */
  stopped: string[];
  notice: Envelope | null;
}

/** 안내 말풍선 글. 멈춘 것이 있을 때만 낸다. */
export const resetHoldText = (stopped: number, rules: number): string =>
  `비밀번호를 다시 정해서 ${[stopped > 0 ? `예약·자동화 ${stopped}개` : null, rules > 0 ? `「항상 허락」 ${rules}개` : null].filter(Boolean).join('와 ')}를 멈춰 뒀어요. 필요한 것만 다시 켜 주세요.`;

/**
 * 사용자 행을 잠근 트랜잭션에서 부른다(`cutSignIns` 뒤). 예약을 잡는 일·신호를 잇는 일과 같은 잠금이라 겹치지 않는다.
 * 사용자가 이미 멈춘 것은 그대로 둔다. 로그인을 마치면 스스로 다시 켜지는 자동화(`login`·`code`)는 함께 멈춘다.
 * 커밋한 뒤 `announceResetHold` 를 부른다.
 */
export async function holdForResetTx(tx: DbExecutor, userId: string, at: Date): Promise<ResetHold> {
  const scheduleIds = tx.select({ id: schedules.id }).from(schedules).where(eq(schedules.userId, userId));
  const automationIds = tx.select({ id: automations.id }).from(automations).where(eq(automations.userId, userId));

  const stoppedAutomations = await tx
    .update(automations)
    .set({ state: 'paused', pausedReason: 'reset', nextCheckAt: null, waiting: null, version: sql`${automations.version} + 1` })
    .where(and(eq(automations.userId, userId), isNull(automations.deletedAt), or(eq(automations.state, 'on'), and(eq(automations.state, 'paused'), inArray(automations.pausedReason, ['login', 'code'])))))
    .returning({ id: automations.id });
  await tx.update(automationEvents).set({ status: 'skipped' }).where(and(inArray(automationEvents.automationId, automationIds), eq(automationEvents.status, 'new')));

  const stoppedSchedules = await tx
    .update(schedules)
    .set({ state: 'paused', pausedReason: 'reset', nextAt: null, version: sql`${schedules.version} + 1` })
    .where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt), eq(schedules.state, 'on')))
    .returning({ id: schedules.id });

  // 줄 선 것과 도는 것까지. 끝난 것으로 적힌 한 번짜리의 실행도 걷는다. 작업을 닫는 것은 `cutGrants` 가 한다.
  await tx
    .update(scheduleRuns)
    .set({ status: 'cancelled', summary: null, finishedAt: at })
    .where(and(or(inArray(scheduleRuns.scheduleId, scheduleIds), inArray(scheduleRuns.automationId, automationIds)), inArray(scheduleRuns.status, UNFINISHED_RUNS)));

  const rules = await tx.update(permissionRules).set({ pausedAt: at }).where(and(eq(permissionRules.userId, userId), isNull(permissionRules.pausedAt))).returning({ id: permissionRules.id });

  const stopped = [...stoppedSchedules, ...stoppedAutomations].map((r) => r.id);
  if (stopped.length === 0 && rules.length === 0) return { stopped, notice: null };
  const line = await postMessageTx(tx, { userId, role: 'pickle', kind: 'text', body: { text: resetHoldText(stopped.length, rules.length) }, clientId: `reset-hold:${at.getTime()}` });
  return { stopped, notice: line.env ?? null };
}

export async function announceResetHold(db: Db, redis: Redis, userId: string, held: ResetHold): Promise<void> {
  if (held.notice) await publishEnvelope(redis, userId, held.notice);
  for (const scheduleId of held.stopped) await publishEvent(db, redis, userId, 'schedule.updated', { scheduleId });
}
