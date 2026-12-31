// 모델 호출의 주인(명세 21 §3). worker 의 job·음성의 통화 차례·api 의 판정이 시작하는 자리에서 감싼다.
import { withUsageCharge } from '@pickle/agent';
import type { Db } from '@pickle/db';
import { chargeUsage } from '@pickle/events';
import type { Redis } from 'ioredis';

/** [run] 안의 모델 호출을 [userId] 의 하루 사용량에서 깎는다. */
export const billUsage = <T>(deps: { db: Db; redis: Redis; now?: () => Date }, userId: string, run: () => T): T =>
  withUsageCharge((units) => chargeUsage(deps.db, deps.redis, userId, units, deps.now?.() ?? new Date()), run);
