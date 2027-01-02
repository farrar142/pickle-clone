import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connectionRequests } from '@pickle/db';
import { CONNECTION_REQUESTS_MAX } from '@pickle/core/base/connectionRequests.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

describe('연결 부탁(명세 21 §16.10)', () => {
  it('연결 설정이 없어도 이름을 남기고, 같은 이름은 한 번만, 수에는 상한이 있다', async () => {
    const s = await newSession(h);
    const ask = async (name: unknown) => (await h.app.inject({ method: 'POST', url: '/v1/connection-requests', headers: bearer(s), payload: { name } })).statusCode;
    expect([await ask('  메모   앱 '), await ask('메모 앱'), await ask(''), await ask('가'.repeat(51)), await ask(3)]).toEqual([204, 204, 400, 400, 400]);
    const rows = () => h.t.db.select().from(connectionRequests).where(eq(connectionRequests.userId, s.user.id));
    expect((await rows()).map((r) => r.name)).toEqual(['메모 앱']);
    for (let i = 1; i < CONNECTION_REQUESTS_MAX; i++) await h.t.db.insert(connectionRequests).values({ userId: s.user.id, name: `서비스 ${i}` });
    expect(await ask('하나 더')).toBe(429);

    await h.t.db.delete(connectionRequests).where(eq(connectionRequests.name, '서비스 1'));
    expect((await Promise.all(Array.from({ length: 20 }, (_, i) => ask(`동시 ${i}`)))).filter((code) => code === 204)).toHaveLength(1);
  });
});
