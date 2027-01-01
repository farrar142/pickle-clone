import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks, contacts, friendRequests, invites, pickles, users } from '@pickle/db';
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
  await h.t.db.update(users).set({ name, birthDate: '1990-01-01' }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: `${name}의 피클` });
  const address = `10.1.0.${++ip}`;
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) =>
    h.app.inject({ method, url, headers: bearer(s), remoteAddress: address, ...(payload ? { payload } : {}) });
  const contactId: string = (await call('GET', '/v1/contact-id')).json().contactId;
  return { id: s.user.id, contactId, call };
}
type Person = Awaited<ReturnType<typeof person>>;
const add = (a: Person, b: Person) => a.call('POST', '/v1/contacts', { contactId: b.contactId });
const befriend = async (a: Person, b: Person) => {
  await add(a, b);
  await add(b, a);
};
/** 추가하고 「친구 요청 보내기」를 누른다. */
async function ask(a: Person, b: Person) {
  const added = await add(a, b);
  const { id } = added.json() as { id: string };
  expect((await a.call('POST', `/v1/contacts/${id}/request`)).statusCode).toBe(204);
  return { added, id };
}
const requests = async (p: Person): Promise<Array<{ id: string; name: string }>> => (await p.call('GET', '/v1/friend-requests')).json().items;
const contactsOf = async (p: Person): Promise<Array<{ id: string; level: string }>> => (await p.call('GET', '/v1/contacts')).json().contacts;
const noticesTo = (...people: Person[]) => jobs.filter((j) => people.some((p) => p.id === j.userId)).map((j) => [j.what, j.userId]);

describe('친구 요청', () => {
  it('추가만으로는 요청도 알림도 없다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await add(a, b);
    expect(await requests(b)).toEqual([]);
    expect((await a.call('GET', '/v1/contacts')).json().contacts).toMatchObject([{ friend: 'none' }]);
    await add(b, a);
    expect(noticesTo(a, b)).toEqual([]);
  });

  it('요청을 보내면 상대에게 뜨고, 수락하면 「처음 보는 사이」로 맺어져 요청한 쪽에 알린다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await ask(a, b);
    expect(await requests(b)).toMatchObject([{ name: '가나' }]);
    expect(await requests(a)).toEqual([]);
    const [r] = await requests(b);
    expect((await a.call('POST', `/v1/friend-requests/${r!.id}/accept`)).statusCode).toBe(404);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/accept`)).json()).toMatchObject({ alias: '가나', level: 'stranger' });
    expect(await requests(b)).toEqual([]);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/accept`)).statusCode).toBe(404);
    expect(noticesTo(a, b)).toEqual([['request', b.id], ['accept', a.id]]);
  });

  it('받은 요청이 있는데 ID 로 추가하면 수락이다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await ask(a, b);
    expect((await add(b, a)).statusCode).toBe(201);
    expect(await requests(b)).toEqual([]);
    await add(b, a);
    await add(a, b);
    expect(noticesTo(a, b)).toEqual([['request', b.id], ['accept', a.id]]);
  });

  it('초대 링크로 이어진 둘은 처음 추가할 때 바로 친구가 되고, 지운 쪽에는 다시 넣지 않는다', async () => {
    const [inviter, invitee] = [await person('가나'), await person('민수')];
    await h.t.db.insert(invites).values({ codeHash: invitee.id, createdBy: 'invite-link', inviterUserId: inviter.id, usedBy: invitee.id, usedAt: new Date(h.clock.now) });
    await add(invitee, inviter);
    expect(await contactsOf(inviter)).toHaveLength(1);
    expect((await invitee.call('GET', '/v1/contacts')).json().contacts[0]).not.toHaveProperty('friend');
    expect(noticesTo(inviter, invitee)).toEqual([]);

    const [theirs] = await contactsOf(inviter);
    await inviter.call('DELETE', `/v1/contacts/${theirs!.id}`);
    const [mine] = await contactsOf(invitee);
    await invitee.call('DELETE', `/v1/contacts/${mine!.id}`);
    await add(invitee, inviter);
    expect(await contactsOf(inviter)).toEqual([]);
  });

  it('초대 링크로 이어졌어도 나를 지운 사람의 연락처에는 다시 들어가지 않는다', async () => {
    const [inviter, invitee] = [await person('초대'), await person('가입')];
    await h.t.db.insert(invites).values({ codeHash: invitee.id, createdBy: 'invite-link', inviterUserId: inviter.id, usedBy: invitee.id, usedAt: new Date(h.clock.now) });
    // 한쪽만 이어진 채(주소록 자동 추가) 그쪽이 지운다.
    const [only] = await h.t.db.insert(contacts).values({ userId: invitee.id, peerUserId: inviter.id, alias: '초대', fromPhonebook: true }).returning({ id: contacts.id });
    expect((await invitee.call('DELETE', `/v1/contacts/${only!.id}`)).statusCode).toBe(204);
    await add(inviter, invitee);
    expect(await h.t.db.select().from(contacts).where(eq(contacts.userId, invitee.id))).toEqual([]);
  });

  it('거절과 차단은 요청한 쪽의 응답에서 구별되지 않는다', async () => {
    const [a, b, c, d] = [await person('가나'), await person('민수'), await person('가나'), await person('민수')];
    await d.call('POST', '/v1/contacts', { contactId: c.contactId });
    const [made] = await contactsOf(d);
    await d.call('POST', '/v1/blocks', { contact: made!.id });
    jobs.length = 0;

    const { added: toB } = await ask(a, b);
    const [r] = await requests(b);
    expect((await b.call('POST', `/v1/friend-requests/${r!.id}/decline`)).statusCode).toBe(204);
    const { added: toD } = await ask(c, d);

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
    // 거절한 요청은 다시 눌러도 살아나지 않는다.
    const [toMinsu] = await contactsOf(a);
    await a.call('POST', `/v1/contacts/${toMinsu!.id}/request`);
    expect(await requests(b)).toEqual([]);
  });

  it('차단하면 받은 요청이 사라지고 풀어도 살아나지 않는다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await ask(a, b);
    await add(b, a);
    const [mine] = await contactsOf(b);
    const blocked = (await b.call('POST', '/v1/blocks', { contact: mine!.id })).json();
    await b.call('DELETE', `/v1/blocks/${blocked.id}`);
    expect(await requests(b)).toEqual([]);
  });

  it('동시에 서로 추가해도 친구가 되고 알림은 없다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const res = await Promise.all([add(a, b), add(b, a)]);
    expect(res.map((r) => r.statusCode)).toEqual([201, 201]);
    const rows = await h.t.db.select().from(friendRequests).where(eq(friendRequests.state, 'accepted'));
    expect(rows.filter((r) => [a.id, b.id].includes(r.fromUserId))).toHaveLength(1);
    expect(noticesTo(a, b)).toEqual([]);
  });

  it('보낸 요청은 거절이든 차단이든 「기다리는 중」이고, 친구였다가 지워지면 다시 요청할 수 있다', async () => {
    const [a, b, c] = [await person('가나'), await person('민수'), await person('하나')];
    const state = async (p: Person) => (await p.call('GET', '/v1/contacts')).json().contacts.map((x: { friend?: string }) => x.friend);
    await add(c, a);
    const [made] = await contactsOf(c);
    await c.call('POST', '/v1/blocks', { contact: made!.id });
    await ask(a, b);
    await ask(a, c);
    const [r] = await requests(b);
    await b.call('POST', `/v1/friend-requests/${r!.id}/decline`);
    expect(await state(a)).toEqual(['pending', 'pending']);

    const [d, e] = [await person('가나'), await person('민수')];
    await befriend(d, e);
    expect(await state(d)).toEqual([undefined]);
    const [theirs] = await contactsOf(e);
    await e.call('DELETE', `/v1/contacts/${theirs!.id}`);
    expect(await state(d)).toEqual(['none']);
    const [mine] = await contactsOf(d);
    expect((await d.call('POST', `/v1/contacts/${mine!.id}/request`)).statusCode).toBe(204);
    expect(await state(d)).toEqual(['pending']);
    expect(await requests(e)).toHaveLength(1);
    expect((await e.call('POST', `/v1/contacts/${mine!.id}/request`)).statusCode).toBe(404);
  });

  it('정지된 사람의 요청은 목록에 없다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    await ask(a, b);
    await h.t.db.update(users).set({ suspendedAt: new Date(h.clock.now) }).where(eq(users.id, a.id));
    expect(await requests(b)).toEqual([]);
  });

  it('친구의 생일은 해 없이 가까운 것부터 보인다', async () => {
    const [a, b, c, d] = [await person('가나'), await person('민수'), await person('하나'), await person('두리')];
    for (const p of [b, c]) await befriend(a, p);
    await add(a, d);
    const today = new Date(h.clock.now).toISOString().slice(0, 10);
    const born = (p: Person, at: number) => h.t.db.update(users).set({ birthDate: `1990-${new Date(at).toISOString().slice(5, 10)}` }).where(eq(users.id, p.id));
    await born(b, h.clock.now + 40 * DAY);
    await born(c, h.clock.now + 5 * DAY);
    await born(d, h.clock.now);
    const items = (await a.call('GET', '/v1/friends/birthdays')).json().items as Array<Record<string, unknown>>;
    expect(items.map((i) => i.name), today).toEqual(['하나', '민수']);
    expect(Object.keys(items[0]!).sort()).toEqual(['contactId', 'day', 'month', 'name']);
    // 숨긴 친구와, 따로 켜지 않은 미성년 친구는 빠진다.
    await h.t.db.update(users).set({ birthdayVisible: false }).where(eq(users.id, b.id));
    await h.t.db.update(users).set({ birthDate: `${new Date(h.clock.now).getUTCFullYear() - 15}-${today.slice(5)}` }).where(eq(users.id, c.id));
    expect((await a.call('GET', '/v1/friends/birthdays')).json().items).toEqual([]);
    await h.t.db.update(users).set({ birthdayVisible: true }).where(eq(users.id, c.id));
    expect((await a.call('GET', '/v1/friends/birthdays')).json().items).toMatchObject([{ name: '하나' }]);
  });

  it('친구의 친구를 추천하고, 넘긴 사람은 다시 나오지 않는다', async () => {
    const [me, friend, x, y] = [await person('가나'), await person('민수'), await person('하나'), await person('두리')];
    for (const [p, q] of [[me, friend], [friend, x], [friend, y]] as const) await befriend(p, q);
    const suggestions = async () => (await me.call('GET', '/v1/friends/suggestions')).json().items as Array<{ id: string; name: string; mutual: number }>;
    expect((await suggestions()).map((s) => [s.name, s.mutual]).sort()).toEqual([['두리', 1], ['하나', 1]]);
    // 상대의 차단은 거절처럼 보이므로 추천에서 빠지지 않는다.
    await h.t.db.insert(blocks).values({ userId: y.id, peerUserId: me.id });
    expect((await suggestions()).map((s) => s.name).sort()).toEqual(['두리', '하나']);
    // 끈 사람, 미성년, 생년월일이 없는 사람은 나오지 않는다.
    const set = (values: object) => h.t.db.update(users).set(values).where(eq(users.id, x.id));
    for (const hidden of [{ suggestMe: false }, { birthDate: `${new Date(h.clock.now).getUTCFullYear() - 15}-01-01`, suggestMe: true }, { birthDate: null }]) {
      await set(hidden);
      expect((await suggestions()).map((s) => s.name)).toEqual(['두리']);
      await set({ suggestMe: null, birthDate: '1990-01-01' });
    }
    expect((await me.call('DELETE', `/v1/friends/suggestions/${x.id}`)).statusCode).toBe(204);
    expect((await me.call('POST', `/v1/friends/suggestions/${x.id}/add`)).statusCode).toBe(404);
    expect((await me.call('POST', `/v1/friends/suggestions/${y.id}/add`)).statusCode).toBe(201);
    expect(await suggestions()).toEqual([]);
    expect(await requests(y)).toEqual([]);
    // 아직 친구가 아닌 상대라 상세에서 친구 요청을 보낼 수 있다.
    const added = (await me.call('GET', '/v1/contacts')).json().contacts as Array<{ friend?: string }>;
    expect(added.map((c) => c.friend)).toContain('none');
  });

  it('보낸 사람이 상대를 지우면 요청을 거두고, 다시 보내도 알림은 30일에 한 번이다', async () => {
    const [a, b] = [await person('가나'), await person('민수')];
    const again = async () => {
      const [c] = await contactsOf(a);
      await a.call('DELETE', `/v1/contacts/${c!.id}`);
      expect(await requests(b)).toEqual([]);
      await add(a, b);
      expect(await requests(b)).toEqual([]);
      const [next] = await contactsOf(a);
      await a.call('POST', `/v1/contacts/${next!.id}/request`);
      expect(await requests(b)).toHaveLength(1);
    };
    await ask(a, b);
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
