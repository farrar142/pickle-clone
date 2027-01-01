import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, pickles, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

let ip = 0;
async function person(name: string) {
  const s = await newSession(h);
  await h.t.db.update(users).set({ name, onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const address = `10.1.0.${++ip}`;
  const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), remoteAddress: address, ...(payload ? { payload } : {}) });
  const contactId: string = (await call('GET', '/v1/contact-id')).json().contactId;
  return { id: s.user.id, contactId, call };
}
const types = async (userId: string) => (await h.t.db.select({ type: events.type }).from(events).where(eq(events.userId, userId))).map((e) => e.type);

describe('피클 모습', () => {
  it('저장하면 /v1/me 와 상대의 연락처에 보이고, 차단하면 빠진다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    await b.call('POST', '/v1/contacts', { contactId: a.contactId });
    const look = { kind: 'shape', shape: 'ㅎ', color: 'indigo', material: 'gem' };
    expect((await a.call('PUT', '/v1/pickle/look', { look })).statusCode).toBe(200);
    expect((await a.call('GET', '/v1/me')).json().pickle.look).toEqual(look);
    expect(await types(a.id)).toContain('pickle.look');
    expect((await types(b.id)).filter((t) => t === 'contacts.changed').length).toBeGreaterThan(1);
    expect((await b.call('GET', '/v1/contacts')).json().contacts[0].look).toEqual(look);
    expect((await b.call('POST', '/v1/contacts/lookup', { contactId: a.contactId })).json().look).toEqual(look);
    const lookup = async () => (await b.call('POST', '/v1/contacts/lookup', { contactId: a.contactId })).json().look;
    // 상대가 나를 차단한 것은 드러나지 않는다(명세 21 §6).
    await h.t.db.execute(`insert into blocks (user_id, peer_user_id) values ('${a.id}', '${b.id}') on conflict do nothing`);
    expect(await lookup()).toEqual(look);
    await h.t.db.execute(`insert into blocks (user_id, peer_user_id) values ('${b.id}', '${a.id}') on conflict do nothing`);
    expect(await lookup()).toBeUndefined();
  });

  it('삭제한 사용자의 모습은 연락처에 없다', async () => {
    const [a, b] = [await person('가나'), await person('다라')];
    await b.call('POST', '/v1/contacts', { contactId: a.contactId });
    await a.call('PUT', '/v1/pickle/look', { look: { kind: 'plain', color: 'red' } });
    await h.t.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, a.id));
    expect((await b.call('GET', '/v1/contacts')).json().contacts.map((c: { look?: unknown }) => c.look)).toEqual([undefined]);
  });

  it('목록 밖 값·모르는 키는 400, 가입 전은 409', async () => {
    const a = await person('가나');
    for (const body of [{ look: { kind: 'plain', color: 'black' } }, { look: { kind: 'plain', color: 'blue', shape: 'star' } }, { look: null, extra: 1 }, {}]) {
      expect((await a.call('PUT', '/v1/pickle/look', body)).statusCode).toBe(400);
    }
    await h.t.db.update(users).set({ onboardingStep: 'terms' }).where(eq(users.id, a.id));
    expect((await a.call('PUT', '/v1/pickle/look', { look: null })).statusCode).toBe(409);
  });
});
