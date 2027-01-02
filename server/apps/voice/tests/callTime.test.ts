import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { usageTickets, users } from '@pickle/db';

import type { UsageSettings } from '@pickle/protocol';
import { eq } from 'drizzle-orm';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import { meterCall } from '../src/callTime.js';
import { ManualClock, settle } from './voiceHelpers.js';
import { loadUsageSettings } from '@pickle/protocol';

const NOW = new Date('2026-12-22T12:00:00+09:00');

describe('통화의 1분 전 안내', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(async () => {
    await e.close();
  });

  async function warnsAfterOneMinute(limits: (minute: number) => Partial<UsageSettings>, kind: 'full' | 'half') {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ ticketAuto: true }).where(eq(users.id, userId));
    await e.t.db.insert(usageTickets).values({ userId, reason: 'purchase', source: kind, kind });
    const base = loadUsageSettings(process.env);
    const clock = new ManualClock();
    const warn = vi.fn();
    const stop = meterCall({
      db: e.t.db, redis: e.redis, clock, now: () => new Date(NOW.getTime() + clock.now()), userId, callId: userId,
      settings: { ...base, ...limits(base.callMinuteUnits) }, warn, exhausted: () => {}, maxed: () => {},
    });
    await settle();
    await clock.advance(60_000);
    await stop();
    return warn.mock.calls.length;
  }

  it('기간 한도로 끝날 통화는 티켓이 있어도 안내한다', async () => {
    expect(await warnsAfterOneMinute((m) => ({ dailyUnits: m * 100, periodUnits: { week: m * 2 } }), 'full')).toBe(1);
  });

  it('자동 사용으로 이어질 통화는 반 장 티켓만 있어도 안내하지 않는다', async () => {
    expect(await warnsAfterOneMinute((m) => ({ dailyUnits: m * 2 }), 'half')).toBe(0);
  });
});
