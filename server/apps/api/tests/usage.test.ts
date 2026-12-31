// 사용량 `GET /v1/usage`(명세 21 §3).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chargeUsage, usageSettings } from '@pickle/events';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('사용량 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(async () => {
    await h.close();
  });

  it('로그인한 사람의 남은 비율과 소진을 준다', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/usage' })).statusCode).toBe(401);
    const s = await newSession(h);
    const userId = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    const read = async () => (await h.app.inject({ method: 'GET', url: '/v1/usage', headers: bearer(s) })).json();
    expect(await read()).toEqual({ enabled: true, percent: 0, resetAt: expect.any(String), exhausted: false, tickets: 0, auto: false });

    await chargeUsage(h.t.db, h.redis, userId, usageSettings().dailyUnits * 2, new Date(h.clock.now));
    expect(await read()).toMatchObject({ percent: 100, exhausted: true, resetAt: expect.any(String) });
  });
});
