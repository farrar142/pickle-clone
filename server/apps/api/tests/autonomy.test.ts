import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, messages, pickles, users } from '@pickle/db';
import { createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const ready = async (step = 'done') => {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: step }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: '콩이', autonomy: 'ask_always' });
  return s;
};
const put = (s: Session, autonomy: unknown) => h.app.inject({ method: 'PUT', url: '/v1/pickle/autonomy', headers: { authorization: `Bearer ${s.accessToken}` }, payload: { autonomy } });
const changes = async (userId: string) => (await h.t.db.select().from(events).where(eq(events.userId, userId))).filter((e) => e.type === 'autonomy.changed');

describe('PUT /v1/pickle/autonomy', () => {
  it('바뀌면 autonomy.changed 를 남기고 말풍선은 없다. 같은 값은 이벤트 없이 200', async () => {
    const s = await ready();
    expect((await put(s, 'ask_when_needed')).json()).toEqual({ autonomy: 'ask_when_needed' });
    expect((await put(s, 'ask_when_needed')).statusCode).toBe(200);
    expect((await changes(s.user.id)).map((e) => e.payload)).toEqual([{ autonomy: 'ask_when_needed' }]);
    expect((await h.t.db.select().from(pickles).where(eq(pickles.userId, s.user.id)))[0]!.autonomy).toBe('ask_when_needed');
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toEqual([]);
  });

  it('첫 선택지를 안 누른 사용자도 바꿀 수 있고 가입이 끝난다. 같은 값(채팅으로 이미 바꾼 뒤)도 같다', async () => {
    for (const level of ['ask_when_needed', 'ask_always']) {
      const s = await ready('autonomy');
      expect((await put(s, level)).statusCode).toBe(200);
      expect((await h.t.db.select().from(users).where(eq(users.id, s.user.id)))[0]!.onboardingStep).toBe('done');
    }
  });

  it('세 값이 아니면 400, 온보딩 전이면 409', async () => {
    const s = await ready('setting');
    expect((await put(s, 'never')).statusCode).toBe(400);
    const res = await put(s, 'ask_when_needed');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'onboarding_required' } });
    expect(await changes(s.user.id)).toEqual([]);
  });
});
