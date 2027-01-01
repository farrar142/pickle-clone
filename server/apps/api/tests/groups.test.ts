// 연락처 그룹과 추가 대화(명세 16 §9).
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contactGroupMembers, contacts, peerErrands, peerMessages, phoneCalls, pickles } from '@pickle/db';
import type { ContactGroupDto, ConversationsResponse } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

const call = (s: Session, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
const userOf = async (s: Session) => (await call(s, 'GET', '/v1/me')).json().user.id as string;

async function pair() {
  const [sa, sb] = [await newSession(h), await newSession(h)];
  const [a, b] = [await userOf(sa), await userOf(sb)];
  const [ca] = await h.t.db.insert(contacts).values({ userId: a, peerUserId: b, alias: '민수' }).returning();
  const [cb] = await h.t.db.insert(contacts).values({ userId: b, peerUserId: a, alias: '지영' }).returning();
  return { sa, sb, a, b, ca: ca!.id, cb: cb!.id };
}

describe('연락처 그룹', () => {
  it('만들고 사람을 넣고 이름을 바꾸고 지운다. 남의 그룹·연락처는 거절하고 연락처는 남는다', async () => {
    const { sa, sb, ca, cb } = await pair();
    const made = await call(sa, 'POST', '/v1/groups', { name: ' 동아리 ' });
    expect(made.statusCode).toBe(201);
    const id = (made.json() as ContactGroupDto).id;
    expect((await call(sa, 'POST', '/v1/groups', { name: '동아리' })).json().error.code).toBe('group_exists');
    for (const name of ['', '가'.repeat(21)]) expect((await call(sa, 'POST', '/v1/groups', { name })).statusCode).toBe(400);

    expect((await call(sa, 'PATCH', `/v1/groups/${id}`, { contactIds: [ca, cb] })).statusCode).toBe(404);
    expect((await call(sa, 'PATCH', `/v1/groups/${id}`, { contactIds: [ca], name: '밴드' })).json()).toEqual({ id, name: '밴드', contactIds: [ca] });
    expect((await call(sb, 'PATCH', `/v1/groups/${id}`, { name: '훔침' })).statusCode).toBe(404);
    expect((await call(sb, 'DELETE', `/v1/groups/${id}`)).statusCode).toBe(404);
    expect((await call(sb, 'GET', '/v1/groups')).json().groups).toEqual([]);
    expect((await call(sa, 'GET', '/v1/groups')).json().groups).toEqual([{ id, name: '밴드', contactIds: [ca] }]);

    expect((await call(sa, 'DELETE', `/v1/groups/${id}`)).statusCode).toBe(204);
    expect((await call(sa, 'GET', '/v1/contacts')).json().contacts).toHaveLength(1);
    expect(await h.t.db.select().from(contactGroupMembers).where(eq(contactGroupMembers.contactId, ca))).toEqual([]);
  });

  it('연락처를 추가하면서 공개 범위와 그룹을 함께 정한다. 남의 그룹이면 추가하지 않는다', async () => {
    const [sa, sb] = [await newSession(h), await newSession(h)];
    await h.t.db.insert(pickles).values({ userId: await userOf(sb), name: '콩이' }).onConflictDoNothing();
    const { contactId } = (await call(sb, 'GET', '/v1/contact-id')).json();
    const mine = (await call(sa, 'POST', '/v1/groups', { name: '동아리' })).json() as ContactGroupDto;
    const others = (await call(sb, 'POST', '/v1/groups', { name: '남' })).json() as ContactGroupDto;
    expect((await call(sa, 'POST', '/v1/contacts', { contactId, groupIds: [others.id] })).statusCode).toBe(404);
    expect((await call(sa, 'GET', '/v1/contacts')).json().contacts).toEqual([]);
    const added = await call(sa, 'POST', '/v1/contacts', { contactId, level: 'close', groupIds: [mine.id] });
    expect(added.json()).toMatchObject({ level: 'close' });
    expect((await call(sa, 'GET', '/v1/groups')).json().groups[0].contactIds).toEqual([added.json().id]);
  });

  it('20개까지 만든다', async () => {
    const s = await newSession(h);
    for (let i = 0; i < 20; i++) expect((await call(s, 'POST', '/v1/groups', { name: `모임 ${i}` })).statusCode).toBe(201);
    expect((await call(s, 'POST', '/v1/groups', { name: '하나 더' })).json().error.code).toBe('group_full');
  });
});

async function errand(requesterId: string, responderId: string, quote: string, at: string, state: 'active' | 'closed') {
  const [e] = await h.t.db
    .insert(peerErrands)
    .values({ requesterId, responderId, quote, state, closedReason: state === 'closed' ? 'done' : null, turnUserId: responderId, createdAt: new Date(at) })
    .returning();
  await h.t.db.insert(peerMessages).values({ errandId: e!.id, n: 1, senderId: requesterId, kind: 'model', text: `${quote}?`, createdAt: new Date(at) });
  return e!.id;
}
const list = async (s: Session, query = '') => (await call(s, 'GET', `/v1/conversations${query}`)).json() as ConversationsResponse;

describe('추가 대화', () => {
  it('용건과 전화를 최신 순으로 보이고, 이름·넣어두기·삭제는 내 쪽만 바꾼다', async () => {
    const { sa, sb, a, b } = await pair();
    const old = await errand(a, b, '저녁 약속', '2026-12-01T00:00:00Z', 'closed');
    const live = await errand(b, a, '책 빌려줘', '2026-12-03T00:00:00Z', 'active');
    const [p] = await h.t.db.insert(phoneCalls).values({ userId: a, label: '한솔 미용실', purpose: '예약', status: 'completed', createdAt: new Date('2026-12-02T00:00:00Z'), calledAt: new Date('2026-12-02T00:00:00Z') }).returning();

    expect((await list(sa)).items).toMatchObject([
      { kind: 'peer', id: live, name: '민수', title: '책 빌려줘?', active: true },
      { kind: 'phone', id: p!.id, name: '한솔 미용실', active: false, outcome: 'done' },
      { kind: 'peer', id: old, name: '민수', title: '저녁 약속', active: false },
    ]);

    // 진행 중인 것은 지우지 못한다.
    expect((await call(sa, 'DELETE', `/v1/conversations/${live}`)).json().error.code).toBe('errand_active');
    const stranger = await newSession(h);
    expect((await call(stranger, 'PATCH', `/v1/conversations/${old}`, { title: '훔침' })).statusCode).toBe(404);
    expect((await call(stranger, 'DELETE', `/v1/conversations/${old}`)).statusCode).toBe(404);

    expect((await call(sa, 'PATCH', `/v1/conversations/${old}`, { title: '회식', archived: true })).statusCode).toBe(204);
    expect((await list(sa)).items.map((i) => i.id)).toEqual([live, p!.id]);
    expect((await list(sa, '?archived=true')).items).toMatchObject([{ id: old, title: '회식', archived: true }]);
    // 상대의 화면은 그대로다.
    expect((await list(sb)).items.find((i) => i.id === old)).toMatchObject({ title: '저녁 약속?', archived: false });

    expect((await call(sa, 'DELETE', `/v1/conversations/${old}`)).statusCode).toBe(204);
    expect((await list(sa, '?archived=true')).items).toEqual([]);
    expect((await call(sa, 'GET', `/v1/peer/errands/${old}`)).statusCode).toBe(404);
    expect((await call(sb, 'GET', `/v1/peer/errands/${old}`)).statusCode).toBe(200);
    expect((await list(sb)).items.map((i) => i.id)).toContain(old);
  });

  it('30개씩 넘긴다', async () => {
    const s = await newSession(h);
    const userId = await userOf(s);
    await h.t.db.insert(phoneCalls).values(
      Array.from({ length: 31 }, (_, i) => ({ userId, label: `가게 ${i}`, purpose: '예약', status: 'completed' as const, createdAt: new Date(1_790_000_000_000 + i), calledAt: new Date(1_790_000_000_000 + i) })),
    );
    const first = await list(s);
    expect(first.items).toHaveLength(30);
    const rest = await list(s, `?before=${encodeURIComponent(first.next!)}`);
    expect(rest.items.map((i) => i.name)).toEqual(['가게 0']);
    expect(rest.next).toBeNull();
  });
});
