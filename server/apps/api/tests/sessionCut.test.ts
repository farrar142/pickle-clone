import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authIdentities, sessions, users } from '@pickle/db';
import { countLockedOutUsers } from '../src/login/adapters.js';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

let h: Harness;
let base: string;
const open: TestWs[] = [];

beforeAll(async () => {
  h = await createHarness();
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  for (const c of open) if (c.ws.readyState === c.ws.OPEN) c.ws.terminate();
  await h.close();
});

const connect = async (s: Session): Promise<TestWs> => {
  const c = await TestWs.connect(`${base}/v1/ws`, s.accessToken);
  open.push(c);
  await c.waitForFrame('hello');
  return c;
};
const refresh = (refreshToken: string) => h.app.inject({ method: 'POST', url: '/v1/auth/refresh', payload: { refreshToken } });
const revoked = { code: 4401, reason: 'session_revoked' };

describe('세션을 폐기하면 열린 연결을 닫는다', () => {
  it('로그아웃', async () => {
    const s = await newSession(h);
    const c = await connect(s);
    await h.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: bearer(s) });
    expect(await c.waitClosed()).toMatchObject(revoked);
  });

  it('지난 갱신 토큰이 다시 왔을 때', async () => {
    const s = await newSession(h);
    const c = await connect(s);
    await refresh(s.refreshToken);
    h.clock.now += (h.config.refreshGraceSeconds + 1) * 1000;
    expect((await refresh(s.refreshToken)).statusCode).toBe(401);
    expect(await c.waitClosed()).toMatchObject(revoked);
  });

  it('같은 기기에 다른 사람이 로그인하면 앞사람의 연결만', async () => {
    const deviceId = randomUUID();
    const first = await newSession(h, deviceId);
    const c = await connect(first);
    await newSession(h, deviceId);
    expect(await c.waitClosed()).toMatchObject(revoked);
  });
});

describe('세션의 로그인 방식', () => {
  it('만든 방식을 적고, 끈 방식의 세션은 갱신을 거절한다. 방식이 없는 옛 세션은 갱신한다', async () => {
    const s = await newSession(h);
    const mine = eq(sessions.userId, s.user.id);
    const [row] = await h.t.db.select({ method: sessions.method }).from(sessions).where(mine);
    expect(row!.method).toBe('oidc');

    await h.t.db.update(sessions).set({ method: 'code' }).where(mine);
    expect((await refresh(s.refreshToken)).statusCode).toBe(401);

    await h.t.db.update(sessions).set({ method: null }).where(mine);
    expect((await refresh(s.refreshToken)).statusCode).toBe(200);
  });

  it('켠 방식이 하나도 없는 계정을 센다', async () => {
    const before = await countLockedOutUsers(h.t.db, ['oidc']);
    const add = async (providers: string[]) => {
      const [u] = await h.t.db.insert(users).values({}).returning({ id: users.id });
      await h.t.db.insert(authIdentities).values(providers.map((provider) => ({ userId: u!.id, provider, subject: randomUUID() })));
    };
    await add(['self']);
    await add(['self', 'oidc']);
    expect(await countLockedOutUsers(h.t.db, ['oidc'])).toBe(before + 1);
    expect(await countLockedOutUsers(h.t.db, ['oidc', 'code'])).toBe(before);
  });
});
