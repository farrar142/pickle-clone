import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { friendRequests, pickles, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const DAY = 24 * 60 * 60 * 1000;
let h: Harness;
const jobs: Array<{ what: string; userId: string; peerId: string }> = [];

beforeAll(async () => {
  h = await createHarness({}, { noticeQueue: { add: async (_name: string, job: never) => void jobs.push(job) as never } });
});
afterAll(() => h.close());

let ip = 0;
async function person(name: string) {
  const s = await newSession(h);
  await h.t.db.update(users).set({ name }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const address = `10.1.0.${++ip}`;
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), remoteAddress: address, ...(payload ? { payload } : {}) });
  const contactId: string = (await call('GET', '/v1/contact-id')).json().contactId;
  return { id: s.user.id, contactId, call };
}
type Person = Awaited<ReturnType<typeof person>>;
const add = (a: Person, b: Person) => a.call('POST', '/v1/contacts', { contactId: b.contactId });
const requests = async (p: Person): Promise<Array<{ id: string; name: string }>> => (await p.call('GET', '/v1/friend-requests')).json().items;
const contactsOf = async (p: Person): Promise<Array<{ id: string; level: string }>> => (await p.call('GET', '/v1/contacts')).json().contacts;
const noticesTo = (...people: Person[]) => jobs.filter((j) => people.some((p) => p.id === j.userId)).map((j) => [j.what, j.userId]);

describe('친구 요청', () => {
  it('추가하면 상대에게 요청이 뜨고, 수락하면 「처음 보는 사이」로 맺어져 요청한 쪽에 알린다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await add(a, b);
    expect(await requests(b)).toMatchObject([{ name: '가나' }]);
    expect(await requests(a)).toEqual([]);
    const [r] = await requests(b);
    expect((await a.call('POST', `/v1/friend-requests/${r!.id}/accept`)).statusCode).toBe(404);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/accept`)).json()).toMatchObject({ alias: '가나', level: 'stranger' });
    expect(await requests(b)).toEqual([]);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/accept`)).statusCode).toBe(404);
    expect(noticesTo(a, b)).toEqual([['request', b.id], ['accept', a.id]]);
  });

  it('지난 앱처럼 ID 로 추가해도 친구가 되고 먼저 추가한 쪽에 알린다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await add(a, b);
    expect((await add(b, a)).statusCode).toBe(201);
    expect(await requests(b)).toEqual([]);
    await add(b, a);
    await add(a, b);
    expect(noticesTo(a, b)).toEqual([['request', b.id], ['accept', a.id]]);
  });

  it('거절과 차단은 요청한 쪽의 응답에서 구별되지 않는다', async () => {
    const [a, b, c, d] = [await person('가나'), await person('민수'), await person('가나'), await person('민수')];
    await d.call('POST', '/v1/contacts', { contactId: c.contactId });
    const [made] = await contactsOf(d);
    await d.call('POST', '/v1/blocks', { contact: made!.id });
    jobs.length = 0;

    const toB = await add(a, b);
    const [r] = await requests(b);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/decline`)).statusCode).toBe(204);
    const toD = await add(c, d);

    const shape = (res: typeof toB) => ({ status: res.statusCode, ...res.json(), id: 0, look: 0 });
    expect(shape(toD)).toEqual(shape(toB));
    // 상대가 정한 모습도 거절과 차단에서 똑같이 보인다.
    const look = { kind: 'plain', color: 'red' };
    await h.t.db.update(pickles).set({ look }).where(inArray(pickles.userId, [b.id, d.id]));
    const looks = async (p: Person) => (await p.call('GET', '/v1/contacts')).json().contacts.map((x: { look?: unknown }) => x.look);
    expect(await looks(c)).toEqual(await looks(a));
    for (const p of [a, c]) expect((await p.call('GET', '/v1/friend-requests')).json()).toEqual({ items: [] });
    expect(await requests(b)).toEqual([]);
    expect(await requests(d)).toEqual([]);
    expect(noticesTo(a, c, d)).toEqual([]);
    // 거절한 요청은 이미 있는 연락처를 다시 추가해도 살아나지 않는다.
    await add(a, b);
    expect(await requests(b)).toEqual([]);
  });

  it('차단하면 받은 요청이 사라지고 풀어도 살아나지 않는다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await add(a, b);
    await add(b, a);
    const [mine] = await contactsOf(b);
    const blocked = (await b.call('POST', '/v1/blocks', { contact: mine!.id })).json();
    await b.call('DELETE', `/v1/blocks/${blocked.id}`);
    expect(await requests(b)).toEqual([]);
  });

  it('동시에 서로 추가해도 요청은 한 줄이고 친구가 된다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const res = await Promise.all([add(a, b), add(b, a)]);
    expect(res.map((r) => r.statusCode)).toEqual([201, 201]);
    const rows = await h.t.db.select().from(friendRequests).where(eq(friendRequests.state, 'accepted'));
    expect(rows.filter((r) => [a.id, b.id].includes(r.fromUserId))).toHaveLength(1);
    expect(await requests(a)).toEqual([]);
    expect(await requests(b)).toEqual([]);
    expect(noticesTo(a, b).map(([what]) => what)).toEqual(['request', 'accept']);
  });

  it('지웠다 다시 추가해도 알림은 30일에 한 번이다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const again = async () => {
      const [c] = await contactsOf(a);
      await a.call('DELETE', `/v1/contacts/${c!.id}`);
      expect(await requests(b)).toEqual([]);
      await add(a, b);
      expect(await requests(b)).toHaveLength(1);
    };
    await add(a, b);
    // 세션이 만료되지 않게 서버 시계 대신 마지막 알림 시각을 당긴다.
    const age = (ms: number) => h.t.db.update(friendRequests).set({ notifiedAt: new Date(h.clock.now - ms) }).where(eq(friendRequests.toUserId, b.id));
    await age(29 * DAY);
    await again();
    expect(noticesTo(b)).toEqual([['request', b.id]]);
    await age(30 * DAY);
    await again();
    expect(noticesTo(b)).toEqual([['request', b.id], ['request', b.id]]);
  });
});
