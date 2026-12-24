import { pcs, users } from '@pickle/db';
import { pcOnlineKey } from '@pickle/events';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkPc } from '../src/checkPc.js';
import { createHarness, type Harness } from './helpers.js';

const failed = async (h: Harness, base: string, env: NodeJS.ProcessEnv, workers = 1) =>
  (await checkPc({ env, db: h.t.db, redis: h.redis, baseUrl: base, workers: async () => workers, timeoutMs: 3000 })).filter((r) => !r.ok).map((r) => r.name);

describe('deploy/check-pc.sh 의 확인', () => {
  let off: Harness;
  let on: Harness;
  let offBase: string;
  let onBase: string;

  beforeAll(async () => {
    off = await createHarness();
    offBase = await off.app.listen({ port: 0, host: '127.0.0.1' });
    on = await createHarness({ pcUserIds: ['*'] });
    onBase = await on.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => {
    await on.close();
    await off.close();
  });

  it('켠 서버는 모두 통과한다', async () => {
    expect(await failed(on, onBase, { PC_USER_IDS: '*' })).toEqual([]);
  });

  it('꺼진 서버는 값과 PC 경로에서 떨어진다', async () => {
    expect(await failed(off, offBase, {})).toEqual(expect.arrayContaining(['PC_USER_IDS 가 있다', '로그인 없는 PC 접속(WebSocket)이 거절된다']));
  });

  it('worker 가 없거나 서버에 닿지 않으면 떨어진다', async () => {
    expect(await failed(on, 'http://127.0.0.1:1', { PC_USER_IDS: '*' }, 0)).toEqual(['worker 가 pc-task 큐를 돈다', '로그인 없는 PC 접속(WebSocket)이 거절된다']);
  });

  it('화면 다루기 사용자가 PC_USER_IDS 밖이면 떨어진다', async () => {
    expect(await failed(on, onBase, { PC_USER_IDS: 'a', PC_SCREEN_USER_IDS: 'a,b' })).toEqual(['PC_SCREEN_USER_IDS 가 PC_USER_IDS 안에 있다']);
  });

  it('붙은 PC 프로그램이 화면을 알리지 않았으면 떨어진다', async () => {
    const env = { PC_USER_IDS: '*', PC_SCREEN_USER_IDS: '*' };
    const [user] = await on.t.db.insert(users).values({}).returning();
    const [pc] = await on.t.db.insert(pcs).values({ userId: user!.id, name: 'pc', pcPublicKey: 'k', phonePublicKey: 'p', cap: {}, version: '1' }).returning();
    expect(await failed(on, onBase, env)).toEqual([]);
    await on.redis.set(pcOnlineKey(pc!.id), '1', 'PX', 60_000);
    expect(await failed(on, onBase, env)).toEqual(['붙은 PC 프로그램이 화면 다루기를 지원한다']);
    await on.redis.del(pcOnlineKey(pc!.id));
  });
});
