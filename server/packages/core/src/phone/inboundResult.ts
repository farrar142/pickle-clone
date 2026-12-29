// 전에 받은 걸어 온 전화의 보관 기간(명세 14 §18.1).
import { and, isNull, lt } from 'drizzle-orm';
import { phoneInbound } from '@pickle/db';
import { INBOUND_LIMITS } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';

/** 주인을 모르는 기록은 보관 기간이 지나면 지운다. */
export async function sweepInbound(deps: Pick<FeatureDeps, 'db' | 'now'>): Promise<void> {
  await deps.db.delete(phoneInbound).where(and(isNull(phoneInbound.userId), lt(phoneInbound.startedAt, new Date(deps.now().getTime() - INBOUND_LIMITS.keepUnownedMs))));
}
