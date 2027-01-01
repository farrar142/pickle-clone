// 지난 대화 검색, 날짜, 말풍선 앞뒤 읽기(명세 16 §4).
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, contacts, messages, peerErrands, peerMessages, phoneCalls, phoneInbound, phoneInboundLines, phoneLines, users } from '@pickle/db';
import type { SearchHit, SearchResponse } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

type Session = Awaited<ReturnType<typeof newSession>>;
const userOf = async (s: Session) => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
const get = (s: Session, url: string) => h.app.inject({ method: 'GET', url, headers: bearer(s) });
const post = (s: Session, payload: object) => h.app.inject({ method: 'POST', url: '/v1/search', headers: bearer(s), payload });
const search = async (s: Session, q: string, cursor?: string) => (await post(s, { q, ...(cursor ? { cursor } : {}) })).json() as SearchResponse;
const texts = (hits: SearchHit[]) => hits.map((x) => x.snippet);

let seq = 1000;
async function bubble(userId: string, text: string, at: string, o: { role?: 'user' | 'pickle'; kind?: string; body?: Record<string, unknown> } = {}) {
  const n = ++seq;
  const [m] = await h.t.db.insert(messages).values({ userId, role: o.role ?? 'user', kind: o.kind ?? 'text', body: o.body ?? { text }, seq: n, createdAt: new Date(at) }).returning();
  return { id: m!.id, seq: n };
}

async function errand(requesterId: string, responderId: string, quote: string, at: string, lines: Array<[string, string]>, noRedeliver = false) {
  const [e] = await h.t.db.insert(peerErrands).values({ requesterId, responderId, quote, state: 'active', turnUserId: responderId, createdAt: new Date(at), noRedeliver }).returning();
  let n = 0;
  for (const [senderId, text] of lines) await h.t.db.insert(peerMessages).values({ errandId: e!.id, n: ++n, senderId, kind: 'model', text, createdAt: new Date(Date.parse(at) + n * 1000) });
  return e!.id;
}

async function phone(userId: string, label: string, at: string, said: string[], o: Partial<typeof phoneCalls.$inferInsert> = {}) {
  const [c] = await h.t.db.insert(phoneCalls).values({ userId, label, purpose: '예약', status: 'completed', createdAt: new Date(at), calledAt: new Date(at), ...o }).returning();
  let n = 0;
  for (const text of said) await h.t.db.insert(phoneLines).values({ phoneCallId: c!.id, seq: ++n, speaker: 'other', text, createdAt: new Date(Date.parse(at) + n * 1000) });
  return c!.id;
}

async function incoming(userId: string, at: string, text: string) {
  const [call] = await h.t.db.insert(calls).values({ userId, kind: 'inbound', status: 'ended' }).returning();
  await h.t.db.insert(phoneInbound).values({ id: call!.id, userId, sipCallId: call!.id, startedAt: new Date(at), endedAt: new Date(at) });
  await h.t.db.insert(phoneInboundLines).values({ inboundId: call!.id, seq: 1, speaker: 'other', text, createdAt: new Date(at) });
  return call!.id;
}

async function pair() {
  const [sa, sb] = [await newSession(h), await newSession(h)];
  const [a, b] = [await userOf(sa), await userOf(sb)];
  const [c] = await h.t.db.insert(contacts).values({ userId: a, peerUserId: b, alias: '민수' }).returning();
  return { sa, sb, a, b, ca: c!.id };
}

describe('검색 API', () => {
  it('채팅·피클 대화·전화 기록을 최신 순으로 함께 찾고, 남의 것과 지운 것은 빼며 번호는 가린다', async () => {
    const { sa, sb, a, b, ca } = await pair();
    const m1 = await bubble(a, '강남 식당 이름이 뭐였지', '2026-12-01T00:00:00Z');
    const m2 = await bubble(a, '', '2026-12-02T00:00:00Z', { kind: 'file', body: { artifactId: 'x', name: '식당 목록.pdf'.normalize('NFD') } });
    await bubble(a, '', '2026-12-02T00:00:01Z', { kind: 'card', body: { cardId: 'x', note: '식당' } });
    await bubble(b, '남의 식당', '2026-12-02T00:00:02Z');
    const e = await errand(a, b, '저녁 식당 물어봐', '2026-12-03T00:00:00Z', [[a, '어느 식당이 좋아?'], [b, '비밀번호는 abc123! 식당 010-1234-5678 로 해']]);
    // 차단당한 쪽이 연 용건은 받는 쪽에 없다.
    await errand(b, a, '몰래 식당', '2026-12-04T00:00:00Z', [[b, '안 보이는 식당']], true);
    const p = await phone(a, '한솔 미용실', '2026-12-05T00:00:00Z', ['식당 옆 건물이에요']);
    await phone(a, '지운 식당', '2026-12-06T00:00:00Z', ['지운 식당'], { deletedAt: new Date('2026-12-07T00:00:00Z') });
    await phone(a, '확인 전 식당', '2026-12-06T00:00:00Z', [], { status: 'awaiting_approval', calledAt: null });
    const inbound = await incoming(a, '2026-12-08T00:00:00Z', '여기 식당인데요');

    const res = await search(sa, '식당');
    expect(res.next).toBeNull();
    expect(res.results).toMatchObject([
      { kind: 'phone', phoneCallId: inbound, line: 1, from: 'other', inbound: true },
      { kind: 'phone', phoneCallId: p, line: 1, from: 'other', name: '한솔 미용실' },
      { kind: 'peer', errandId: e, n: 2, from: 'peer', contactId: ca, contactName: '민수' },
      { kind: 'peer', errandId: e, n: 1, from: 'me' },
      { kind: 'peer', errandId: e, n: null, from: 'me', snippet: '저녁 식당 물어봐' },
      { kind: 'chat', seq: m2.seq, snippet: '식당 목록.pdf' },
      { kind: 'chat', seq: m1.seq, from: 'me', at: '2026-12-01T00:00:00.000Z' },
    ]);
    expect(res.results[2]!.snippet).toBe('비밀번호는 •••• 식당 •••• 로 해');
    // 응답자는 요청자의 인용을 찾지 못하고, 내 채팅도 못 본다.
    expect((await search(sb, '저녁')).results).toEqual([]);
    expect(texts((await search(sb, '식당')).results)).toEqual(['안 보이는 식당', '몰래 식당', '비밀번호는 •••• 식당 •••• 로 해', '어느 식당이 좋아?', '남의 식당']);
  });

  it('띄어 쓴 낱말은 모두 든 것만, 와일드카드는 글자로, 별명·상대 이름·제목으로도 찾는다', async () => {
    const { sa, sb, a, b } = await pair();
    await bubble(a, 'Lunch at 100% 확실', '2026-12-01T00:00:00Z');
    await bubble(a, 'lunch 100원', '2026-12-02T00:00:00Z');
    await bubble(a, 'a_b\\c', '2026-12-02T00:00:01Z');
    await bubble(a, 'aXb', '2026-12-02T00:00:02Z');
    const e = await errand(a, b, '주말 약속 잡아 줘', '2026-12-03T00:00:00Z', [[a, '토요일 어때']]);
    const p = await phone(a, '한솔 미용실', '2026-12-04T00:00:00Z', ['네 여보세요'], { title: '커트 예약' });

    expect(texts((await search(sa, 'LUNCH 100%')).results)).toEqual(['Lunch at 100% 확실']);
    expect(texts((await search(sa, 'a_b\\c')).results)).toEqual(['a_b\\c']);
    expect((await search(sa, '민수')).results).toMatchObject([{ kind: 'peer', errandId: e, n: null }]);
    expect((await search(sa, '미용실')).results).toMatchObject([{ kind: 'phone', phoneCallId: p, line: null, from: null }]);
    expect((await search(sa, '커트 예약')).results).toMatchObject([{ kind: 'phone', phoneCallId: p, line: null }]);
    // 바꾼 이름은 내 쪽 것만 찾는다. 내가 지운 대화는 안 나오고 상대에게는 남는다.
    const inPeer = async (q: string, s: Session) => (await search(s, q)).results.filter((x) => x.kind === 'peer');
    await h.t.db.update(peerErrands).set({ requesterTitle: '등산 모임' }).where(eq(peerErrands.id, e));
    expect(await inPeer('등산', sa)).toMatchObject([{ errandId: e, n: null, snippet: expect.stringContaining('등산 모임') }]);
    expect(await inPeer('등산', sb)).toEqual([]);
    await h.t.db.update(peerErrands).set({ requesterDeletedAt: new Date() }).where(eq(peerErrands.id, e));
    for (const q of ['등산', '토요일', '민수']) expect(await inPeer(q, sa)).toEqual([]);
    expect(await inPeer('토요일', sb)).toHaveLength(1);
    // 한 글자부터 찾는다.
    for (const q of ['가', '식 당']) expect((await post(sa, { q })).statusCode).toBe(200);
    for (const q of ['', ' ', 'x'.repeat(101)]) expect((await post(sa, { q })).statusCode).toBe(400);
    expect((await post(sa, { q: '식당', cursor: 'x' })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'POST', url: '/v1/search', payload: { q: '식당' } })).statusCode).toBe(401);
  });

  it('탈퇴한 상대는 저장한 별명이 있어도 검색과 대화 목록에 「탈퇴한 사용자」로 나온다', async () => {
    const { sa, a, b } = await pair();
    const e = await errand(a, b, '산책 가자', '2026-12-03T00:00:00Z', [[b, '산책 좋아']]);
    await h.t.db.update(users).set({ deletedAt: new Date() }).where(eq(users.id, b));

    expect((await search(sa, '산책 좋아')).results).toMatchObject([{ errandId: e, contactName: '탈퇴한 사용자' }]);
    expect((await get(sa, '/v1/conversations')).json().items).toMatchObject([{ id: e, name: '탈퇴한 사용자' }]);
  });

  it('30개씩 넘긴다', async () => {
    const { sa, a } = await pair();
    // 같은 시각의 말도 빠지거나 겹치지 않는다.
    for (let i = 0; i < 31; i++) await bubble(a, `쪽 넘김 ${i}`, '2026-12-01T00:00:00Z');
    const first = await search(sa, '넘김');
    const second = await search(sa, '넘김', first.next!);
    expect(first.results).toHaveLength(30);
    expect(texts(second.results)).toEqual(['쪽 넘김 0']);
    expect(second.next).toBeNull();
  });
});

describe('날짜', () => {
  it('대화가 있는 날과, 그날 첫 말풍선·피클 대화·전화를 사용자 시간대로 준다', async () => {
    const { sa, a, b } = await pair();
    // 서울 10월 3일 = UTC 10월 2일 15:00 부터.
    await bubble(a, '전날', '2026-10-02T14:59:00Z');
    const first = await bubble(a, '그날 첫 말', '2026-10-02T15:00:00Z');
    await bubble(a, '그날 둘째 말', '2026-10-03T01:00:00Z');
    const later = await bubble(a, '나중', '2026-10-07T00:00:00Z');
    const e = await errand(a, b, '물어봐', '2026-10-03T02:00:00Z', [[a, '첫 줄'], [b, '끝 줄']]);
    const p = await phone(a, '한솔 미용실', '2026-10-05T02:00:00Z', ['네']);

    expect((await get(sa, '/v1/search/days?month=2026-10')).json()).toEqual({ days: ['2026-10-02', '2026-10-03', '2026-10-05', '2026-10-07'] });
    expect((await get(sa, '/v1/search/days?month=2026-09')).json()).toEqual({ days: [] });
    expect((await get(sa, '/v1/search/days/2026-10-03')).json()).toMatchObject({ seq: first.seq, peer: [{ errandId: e, n: 2, snippet: '끝 줄' }], phone: [] });
    // 그날 말이 없으면 그 뒤 첫 말풍선, 그것도 없으면 마지막 말풍선.
    expect((await get(sa, '/v1/search/days/2026-10-05')).json()).toMatchObject({ seq: later.seq, peer: [], phone: [{ phoneCallId: p }] });
    expect((await get(sa, '/v1/search/days/2026-10-30')).json()).toMatchObject({ seq: later.seq });
    expect((await get(await newSession(h), '/v1/search/days/2026-10-03')).json()).toEqual({ seq: null, peer: [], phone: [] });
    for (const url of ['/v1/search/days?month=2026-13', '/v1/search/days', '/v1/search/days/2026-02-30']) expect((await get(sa, url)).statusCode).toBe(400);
  });
});

describe('말풍선 앞뒤 읽기', () => {
  it('around 와 after 로 옛 구간을 받는다', async () => {
    const { sa, sb, a } = await pair();
    const all: number[] = [];
    for (let i = 0; i < 60; i++) all.push((await bubble(a, `말 ${i}`, '2026-12-01T00:00:00Z')).seq);
    const read = async (q: string) => (await get(sa, `/v1/messages?${q}`)).json();
    const seqs = (r: { messages: Array<{ seq: number }> }) => r.messages.map((m) => m.seq);

    const mid = await read(`around=${all[30]}`);
    expect(seqs(mid)).toEqual(all.slice(5, 56));
    expect(mid).toMatchObject({ hasOlder: true, hasNewer: true, openCards: [] });
    expect(mid.lastEventId).toEqual(expect.any(Number));
    expect(await read(`around=${all[0]}`)).toMatchObject({ hasOlder: false, hasNewer: true });

    const next = await read(`after=${all[55]}&limit=3`);
    expect(seqs(next)).toEqual(all.slice(56, 59));
    expect(next).toMatchObject({ hasOlder: true, hasNewer: true });
    const end = await read(`after=${all[58]}`);
    expect(seqs(end)).toEqual([all[59]]);
    expect(end.hasNewer).toBe(false);

    expect((await get(sb, `/v1/messages?around=${all[30]}`)).statusCode).toBe(404);
    for (const q of ['around=0', 'after=x', `around=${all[1]}&after=${all[1]}`, `after=${all[1]}&before=${all[9]}`]) {
      expect((await get(sa, `/v1/messages?${q}`)).statusCode).toBe(400);
    }
  });
});

describe('말풍선 10만 개', () => {
  let s: Session;
  beforeAll(async () => {
    const x = await pair();
    s = x.sa;
    await h.t.db.execute(sql`
      INSERT INTO messages (user_id, role, kind, body, seq, created_at)
      SELECT ${x.a}::uuid, 'user', 'text', jsonb_build_object('text', '오늘 점심은 무엇을 먹을지 고민하다가 결국 김치찌개를 먹었어 ' || i), 1000000 + i, timestamptz '2026-01-01' + i * interval '1 minute'
      FROM generate_series(1, 100000) i`);
    await h.t.db.execute(sql`ANALYZE messages`);
  });
  // 「1초 안」은 걸린 시간이 조건이라 벽시계로 본다. 없는 낱말이 끝까지 훑는 가장 긴 경우다.
  it('검색 한 번이 1초 안이다', async () => {
    const started = performance.now();
    expect((await search(s, '없는말')).results).toEqual([]);
    expect(performance.now() - started).toBeLessThan(1000);
    expect((await search(s, '김치 점심')).results).toHaveLength(30);
  });
});
