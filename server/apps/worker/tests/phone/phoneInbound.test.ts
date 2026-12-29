// 전에 받은 걸어 온 전화의 보관 기간(명세 14 §18.1).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { phoneInbound } from '@pickle/db';
import { sweepInbound } from '@pickle/core/phone/inboundResult.js';
import { createEnv, type Env } from '../helpers.js';

const NOW = new Date('2026-12-23T03:00:00Z');

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => e.close());

describe('지난 걸어 온 전화', () => {
  it('주인을 모르는 기록은 30일 뒤 지운다', async () => {
    const id = randomUUID();
    await e.t.db.insert(phoneInbound).values({ id, sipCallId: id, startedAt: new Date(NOW.getTime() - 31 * 24 * 60 * 60_000) });
    await sweepInbound({ db: e.t.db, now: () => NOW });
    expect(await e.t.db.select().from(phoneInbound).where(eq(phoneInbound.id, id))).toHaveLength(0);
  });
});
