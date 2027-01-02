// 예약과 자동화가 함께 쓰는 한도·오류·잠금. `schedules` → `automations` → 여기 한 방향이다.
import { eq, sql } from 'drizzle-orm';
import { schedules, users, type DbExecutor, type scheduleRuns } from '@pickle/db';

export type ScheduleRunStatus = (typeof scheduleRuns.$inferSelect)['status'];

/** 아직 끝나지 않은 실행의 상태. */
export const UNFINISHED_RUNS: ScheduleRunStatus[] = ['queued', 'running', 'delivering', 'waiting'];

/** 켜진 예약(브리핑 제외)과 피클이 스스로 만드는 것의 상한. */
export const SCHEDULE_LIMITS = { on: 10, pickleOn: 3, pickleNewPerDay: 2, pickleLifeDays: 14, pickleDailyRuns: 7, reviveDays: 90 };

/** 먼저 말하기가 갈래마다 따로 세는 예약(명세 22 §9). 아래 상한들에 세지 않는다. */
export const OWN_ORIGINS = ['deadline', 'follow_up', 'reply_check'];
export const notOwnOrigin = sql`COALESCE(${schedules.target}->>'origin', '') NOT IN ('deadline', 'follow_up', 'reply_check')`;
export const ownOrigin = (s: { target: unknown }): boolean => OWN_ORIGINS.includes((s.target as { origin?: string } | null)?.origin ?? '');

export const INSTRUCTION_MAX = 200;
/** 주기 자동화와 예약의 하루 합의 상한(명세 11 §4). */
export const CYCLE_DAILY_MAX = 20;
/** 켜기 한도에 걸렸을 때 사용자에게 하는 말: 어느 한도인지와 할 일. */
export const ON_LIMIT_TEXT = `켜 둘 수 있는 것은 예약과 자동화를 합쳐 ${SCHEDULE_LIMITS.on}개까지예요. 「예약한 작업」에서 멈추거나 지워 주세요.`;
export const CYCLE_LIMIT_TEXT = `주기로 도는 일은 예약과 합쳐 하루 ${CYCLE_DAILY_MAX}번까지예요. 「예약한 작업」에서 멈추거나 지워 주세요.`;

export type ScheduleErrorCode = 'invalid' | 'not_found' | 'version' | 'limit' | 'past' | 'revived' | 'disconnected';

const MESSAGES: Record<ScheduleErrorCode, string> = {
  invalid: '요청이 올바르지 않아요.',
  not_found: '찾을 수 없어요.',
  version: '그새 바뀌었어요. 새로 불러와 주세요.',
  limit: '켜 둘 수 있는 예약이 꽉 찼어요.',
  past: '지난 시각이에요. 시각을 새로 정해 주세요.',
  revived: '지웠거나 멈춘 것과 같아요.',
  disconnected: '연결이 없어요. 「연결된 앱 및 서비스」에서 연결한 뒤 다시 켜 주세요.',
};

export class ScheduleError extends Error {
  /** [said] 는 사용자에게 그대로 보일 까닭. 없으면 코드의 기본 말. */
  constructor(
    readonly code: ScheduleErrorCode,
    readonly said?: string,
  ) {
    super(said ?? MESSAGES[code]);
  }
}

/** 사용자 행을 잠근다: 같은 사람의 한도 검사와 실행 만들기가 줄 선다. */
export async function lockScheduleOwner(tx: DbExecutor, userId: string): Promise<{ timezone: string; quietOn: boolean; quietFrom: number; quietTo: number } | null> {
  const [u] = await tx.select({ timezone: users.timezone, quietOn: users.quietOn, quietFrom: users.quietFrom, quietTo: users.quietTo }).from(users).where(eq(users.id, userId)).for('no key update');
  return u ?? null;
}
