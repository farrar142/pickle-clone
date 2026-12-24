import { isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('POST /v1/chat/seen', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it('부른 사람의 채팅 본 시각만 적고, 로그인이 없으면 401', async () => {
    const s = await newSession(h);
    await newSession(h);
    expect((await h.app.inject({ method: 'POST', url: '/v1/chat/seen' })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'POST', url: '/v1/chat/seen', headers: bearer(s) })).statusCode).toBe(204);
    const rows = await h.t.db.select({ seen: users.chatSeenAt }).from(users);
    expect(rows.map((r) => r.seen).filter(Boolean)).toEqual([new Date(h.clock.now)]);
    expect((await h.t.db.select().from(users).where(isNull(users.chatSeenAt))).length).toBe(1);
  });
});
