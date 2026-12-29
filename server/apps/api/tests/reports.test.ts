// 문제 신고와 전체 알림 값(명세 16 §10).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reports, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const send = (s: Session, payload: object) => h.app.inject({ method: 'POST', url: '/v1/reports', headers: bearer(s), payload });
const stored = (s: Session) => h.t.db.select().from(reports).where(eq(reports.userId, s.user.id));

describe('문제 신고', () => {
  it('종류와 설명 10~2,000자만 받고, 붙인 글은 보낸 때만 저장한다', async () => {
    const s = await newSession(h);
    for (const payload of [{ kind: 'x', body: '가'.repeat(10) }, { kind: 'chat', body: ' 가나다 ' }, { kind: 'chat', body: '가'.repeat(2001) }]) {
      expect((await send(s, payload)).statusCode).toBe(400);
    }
    const r = await send(s, { kind: 'chat', body: '답이 물은 것과 달랐어요', appVersion: '1.2.0', os: 'Android 16', model: 'Pixel' });
    expect(r.statusCode).toBe(201);
    expect(await stored(s)).toEqual([expect.objectContaining({ kind: 'chat', body: '답이 물은 것과 달랐어요', messageText: null, appVersion: '1.2.0', os: 'Android 16', model: 'Pixel' })]);
  });

  it('사용자 시간대의 하루에 5건이다', async () => {
    const s = await newSession(h);
    const report = () => send(s, { kind: 'other', body: '같은 문제가 계속 나요', messageText: '그 답' });
    for (let i = 0; i < 5; i += 1) expect((await report()).statusCode).toBe(201);
    const over = await report();
    expect(over.statusCode).toBe(429);
    expect(over.json().error.code).toBe('report_limit');
    // 어제 것은 세지 않는다.
    await h.t.db.update(reports).set({ createdAt: new Date(Date.now() - 25 * 3600_000) }).where(eq(reports.userId, s.user.id));
    expect((await report()).statusCode).toBe(201);
  });
});

describe('전체 알림', () => {
  it('끄고 켜며, 아래 스위치 값은 남는다', async () => {
    const s = await newSession(h);
    const me = async () => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().settings;
    expect(await me()).toMatchObject({ notifyAll: true });
    const r = await h.app.inject({ method: 'PUT', url: '/v1/settings/notifications', headers: bearer(s), payload: { all: false } });
    expect(r.json()).toEqual({ all: false, taskDone: true, peer: expect.any(Boolean) });
    expect(await me()).toMatchObject({ notifyAll: false, notifyTaskDone: true });
    const [u] = await h.t.db.select({ all: users.notifyAll }).from(users).where(eq(users.id, s.user.id));
    expect(u!.all).toBe(false);
  });
});
