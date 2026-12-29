// 명세 16 §8 기본 공개 범위.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { invites, pickles, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

let ip = 0;
async function person(name: string) {
  const s = await newSession(h);
  await h.t.db.update(users).set({ name }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const remoteAddress = `10.1.0.${++ip}`;
  const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), remoteAddress, ...(payload ? { payload } : {}) });
  const contactId: string = (await call('GET', '/v1/contact-id')).json().contactId;
  return { id: s.user.id, contactId, call };
}
type Person = Awaited<ReturnType<typeof person>>;
const add = async (a: Person, b: Person) => (await a.call('POST', '/v1/contacts', { contactId: b.contactId })).json();

describe('기본 공개 범위', () => {
  it('처음 값은 처음 보는 사이이고 초대로 이어진 둘에게만 적용하며 있던 연락처는 두고 본다', async () => {
    const [a, b, c, d] = [await person('가나'), await person('다라'), await person('마바'), await person('사아')];
    expect((await a.call('GET', '/v1/contacts/defaults')).json()).toEqual({ invite: 'stranger', phonebook: 'stranger' });
    await h.t.db.insert(invites).values([
      { codeHash: 'h1', inviterUserId: a.id, usedBy: b.id },
      { codeHash: 'h2', inviterUserId: d.id, usedBy: a.id },
    ]);
    expect((await add(a, c)).level).toBe('stranger');
    expect((await a.call('PATCH', '/v1/contacts/defaults', { invite: 'close' })).json()).toEqual({ invite: 'close', phonebook: 'stranger' });
    expect((await add(a, b)).level).toBe('close');
    expect((await add(a, d)).level).toBe('close');
    // 상대 쪽은 상대의 기본값이다.
    expect((await add(b, a)).level).toBe('stranger');
    expect((await a.call('PATCH', '/v1/contacts/defaults', { phonebook: 'all' })).json()).toEqual({ invite: 'close', phonebook: 'all' });
    expect((await a.call('GET', '/v1/contacts')).json().contacts.map((x: { level: string }) => x.level).sort()).toEqual(['close', 'close', 'stranger']);
    // 요청에 단계가 있으면 초대로 이어진 둘이어도 그 단계다.
    const e = await person('자차');
    await h.t.db.insert(invites).values({ codeHash: 'h3', inviterUserId: a.id, usedBy: e.id });
    expect((await a.call('POST', '/v1/contacts', { contactId: e.contactId, level: 'acquaintance' })).json().level).toBe('acquaintance');
    for (const body of [{}, { invite: 'best' }, { phonebook: 1 }]) expect((await a.call('PATCH', '/v1/contacts/defaults', body)).statusCode).toBe(400);
  });
});
