import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { createAutomation, createRedis, UNCHANGED_TEXT, updateAutomation } from '../src/index.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
const now = new Date('2026-12-30T00:00:00Z');

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  redis.disconnect();
  await t.drop();
});

describe('말로 고치기', () => {
  it('바뀌는 것이 없으면 거절하고, 있으면 고친다', async () => {
    const userId = (await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id }))[0]!.id;
    const trigger = { type: 'web', url: 'https://example.com/fx', watch: 'price', above: 1400 } as const;
    const made = await createAutomation(t.db, redis, { userId, instruction: '1,400원 넘으면 알려 줘', trigger, action: 'notify', options: { repeat: 'once', ringAtNight: false } }, now);
    const change = (o: { above?: number; state?: 'on' }) => updateAutomation(t.db, redis, { userId, id: made.id, requireChange: true, ...o }, now);
    for (const same of [{ above: 1400 }, { state: 'on' as const }, {}]) await expect(change(same)).rejects.toMatchObject({ code: 'invalid', said: UNCHANGED_TEXT });
    await expect(change({ above: 1450 })).resolves.toMatchObject({ version: made.version + 1, trigger: { above: 1450 } });
    // 앱의 API 는 같은 값을 다시 저장해도 받는다.
    await expect(updateAutomation(t.db, redis, { userId, id: made.id, state: 'on' }, now)).resolves.toBeDefined();
  });
});
