import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contacts, peerErrands, peerProposals, users } from '@pickle/db';
import { beginTurn, commitTurn, lockPeerPair, onConnected, onDisconnected, openErrand, runPeer, type PeerDeps, type SpeakerAction } from '@pickle/events';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
let deps: PeerDeps;
beforeAll(async () => {
  h = await createHarness();
  deps = { db: h.t.db, redis: h.redis, now: () => new Date(h.clock.now), transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } };
});
afterAll(() => h.close());

type Session = Awaited<ReturnType<typeof newSession>>;
const userOf = async (s: Session) => (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
const get = (s: Session, url: string) => h.app.inject({ method: 'GET', url, headers: bearer(s) });
const post = (s: Session, url: string, payload: object = {}) => h.app.inject({ method: 'POST', url, headers: bearer(s), payload });

async function setup() {
  const [sa, sb] = [await newSession(h), await newSession(h)];
  const [a, b] = [await userOf(sa), await userOf(sb)];
  await h.t.db.update(users).set({ createdAt: new Date('2026-01-01T00:00:00Z') }).where(eq(users.id, a));
  const [ca] = await h.t.db.insert(contacts).values({ userId: a, peerUserId: b, alias: '민수' }).returning();
  const [cb] = await h.t.db.insert(contacts).values({ userId: b, peerUserId: a, alias: '지은' }).returning();
  const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '저녁 되는 날 물어봐' });
  if (!r.ok) throw new Error(r.reason);
  const id = r.errandId;
  const say = async (action: SpeakerAction) => commitTurn(deps, (await beginTurn(deps, id))!, action);
  return { sa, sb, a, b, ca: ca!.id, cb: cb!.id, id, say };
}

describe('용건 API', () => {
  it('참여자만 보고, 상대의 인용·질문·id 는 나가지 않는다', async () => {
    const { sa, sb, a, b, ca, id, say } = await setup();
    await say({ kind: 'reply', text: '토요일 저녁 돼?' });
    await say({ kind: 'ask_owner', question: '토요일에 시간 돼요?' });

    const mine = (await get(sa, `/v1/peer/errands/${id}`)).json();
    expect(mine).toMatchObject({ contactName: '민수', firstLine: '저녁 되는 날 물어봐', state: 'active', question: null });
    // 검색에서 그 말로 가는 번호.
    expect(mine.messages.map((m: { n: number }) => m.n)).toEqual(mine.messages.map((_: unknown, i: number) => i + 1));
    const theirs = await get(sb, `/v1/peer/errands/${id}`);
    expect(theirs.json()).toMatchObject({ contactName: '지은', firstLine: '토요일 저녁 돼?', state: 'waiting_owner', question: { question: '토요일에 시간 돼요?' } });
    expect(theirs.body).not.toContain('물어봐');
    expect(theirs.body).not.toContain(a);
    expect((await get(sa, `/v1/peer/errands/${id}`)).body).not.toContain(b);
    expect((await get(sa, `/v1/contacts/${ca}/errands`)).json().errands.map((e: { id: string }) => e.id)).toEqual([id]);

    const other = await newSession(h);
    const q = theirs.json().question.id;
    for (const res of [
      await get(other, `/v1/peer/errands/${id}`),
      await get(sb, `/v1/contacts/${ca}/errands`),
      await post(other, `/v1/peer/errands/${id}/cancel`),
      await post(sa, `/v1/peer/questions/${q}/answer`, { text: '응' }),
      await get(sa, '/v1/peer/errands/x'),
    ]) expect(res.statusCode).toBe(404);

    expect((await post(sb, `/v1/peer/questions/${q}/answer`, { text: '계좌는 123' })).statusCode).toBe(400);
    expect((await post(sb, `/v1/peer/questions/${q}/answer`, { text: null })).statusCode).toBe(204);
    expect((await post(sb, `/v1/peer/questions/${q}/answer`, { text: '응' })).statusCode).toBe(409);
  });

  it('옛 판의 승인은 409 이고, 확정한 약속은 혼자 취소한다. 부탁의 줄은 요청자에게 보이지 않는다', async () => {
    const { sa, sb, id, say } = await setup();
    await say({ kind: 'reply', text: '돼?' });
    await say({ kind: 'propose', startsAt: '2026-12-26T19:00', place: '강남역' });
    const [p] = (await get(sa, `/v1/peer/errands/${id}`)).json().proposals;
    const answer = (s: Session, version: number) => post(s, `/v1/peer/proposals/${p.id}/answer`, { version, approve: true });
    const notifies = async (s: Session) => (await get(s, `/v1/peer/errands/${id}`)).json().stopNotifies;
    expect([await notifies(sa), await notifies(sb)]).toEqual([false, true]);
    expect((await answer(sa, p.version + 1)).statusCode).toBe(409);
    expect((await answer(sa, p.version)).statusCode).toBe(204);
    // 「내 확인이 필요해요」는 답할 것이 남은 쪽에만 뜬다.
    const state = async (s: Session) => (await get(s, `/v1/peer/errands/${id}`)).json().state;
    expect([await state(sa), await state(sb)]).toEqual(['active', 'waiting_owner']);
    expect((await answer(sb, p.version)).statusCode).toBe(204);
    expect(await notifies(sa)).toBeUndefined();
    expect((await get(sb, `/v1/peer/errands/${id}`)).json().proposals[0]).toMatchObject({ status: 'agreed', cancellable: true, myAnswer: 'approve' });
    expect((await post(sb, `/v1/peer/proposals/${p.id}/cancel`)).statusCode).toBe(204);
    expect((await h.t.db.select().from(peerProposals).where(eq(peerProposals.id, p.id)))[0]!.status).toBe('cancelled');
    for (const s of [sa, sb]) expect((await get(s, `/v1/peer/errands/${id}`)).json()).toMatchObject({ closedReason: 'agreed', appointmentCancelled: true, outcomeText: '취소한 약속', outcomeKind: 'no' });

    const x = await setup();
    await x.say({ kind: 'reply', text: '예약해 줘' });
    await x.say({ kind: 'request_owner_action', rows: [{ label: '할 일', value: '식당 예약' }] });
    expect((await get(x.sa, `/v1/peer/errands/${x.id}`)).json().proposals).toEqual([]);
    expect((await get(x.sb, `/v1/peer/errands/${x.id}`)).json().proposals[0].rows).toEqual([{ label: '할 일', value: '식당 예약' }]);
  });

  it('약속 확인의 줄 이름은 사용자 언어로, 값은 저장한 그대로 보낸다', async () => {
    const { sa, id, say } = await setup();
    await say({ kind: 'reply', text: '돼?' });
    await say({ kind: 'propose', startsAt: '2026-12-26T19:00', place: '장소', memo: '메모' });
    const rows = async (language?: string) =>
      (await h.app.inject({ method: 'GET', url: `/v1/peer/errands/${id}`, headers: { ...bearer(sa), ...(language ? { 'accept-language': language } : {}) } })).json().proposals[0].rows as { label: string; value: string }[];
    const ko = await rows();
    for (const [language, labels] of [['en', ['Time', 'Place', 'Memo']], ['ja', ['時刻', '場所', 'メモ']]] as const) {
      expect(await rows(language)).toEqual(ko.map((r, i) => ({ label: labels[i], value: r.value })));
    }
  });

  it('요청자가 끝낼 때는 상대가 승인해 둔 약속이 있어야 알림이 간다', async () => {
    const { sa, sb, id, say } = await setup();
    await say({ kind: 'reply', text: '돼?' });
    await say({ kind: 'propose', startsAt: '2026-12-26T19:00', place: '강남역' });
    const [p] = (await get(sb, `/v1/peer/errands/${id}`)).json().proposals;
    expect((await post(sb, `/v1/peer/proposals/${p.id}/answer`, { version: p.version, approve: true })).statusCode).toBe(204);
    expect((await get(sa, `/v1/peer/errands/${id}`)).json().stopNotifies).toBe(true);
  });

  it('차단당한 쪽의 용건은 차단한 사람에게 없는 것이고, 요청자에게는 연결 대기다', async () => {
    const { sa, sb, a, b, cb, id } = await setup();
    await h.t.db.delete(contacts).where(eq(contacts.id, cb));
    await runPeer(deps, (w) => onDisconnected(w, b, a, { blocked: true }));
    expect((await get(sb, `/v1/peer/errands/${id}`)).statusCode).toBe(404);
    expect((await get(sa, `/v1/peer/errands/${id}`)).json()).toMatchObject({ state: 'held', closedReason: null, proposals: [], question: null });
    expect((await h.t.db.select().from(peerErrands).where(eq(peerErrands.id, id)))[0]!.noRedeliver).toBe(true);
    expect((await post(sa, `/v1/peer/errands/${id}/cancel`)).statusCode).toBe(204);
  });

  it('상대가 나를 추가하는 도중에 연 용건은 추가가 끝나기를 기다려 held 로 남지 않는다', async () => {
    const [a, b] = [await userOf(await newSession(h)), await userOf(await newSession(h))];
    await h.t.db.insert(contacts).values({ userId: a, peerUserId: b, alias: '민수' });
    const waiting = async () => {
      const r = await h.t.db.execute(sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      return r.rows.length > 0;
    };
    let opened!: ReturnType<typeof openErrand>;
    await runPeer(deps, async (w) => {
      await lockPeerPair(w.tx, b, a);
      await w.tx.insert(contacts).values({ userId: b, peerUserId: a, alias: '지은' });
      let done = false;
      opened = openErrand(deps, { requesterId: a, responderId: b, quote: '저녁 되는 날 물어봐' }).finally(() => (done = true));
      // openErrand 가 잠금에 걸리거나(정상) 그냥 끝날 때까지.
      while (!done && !(await waiting())) await new Promise((next) => setImmediate(next));
      await onConnected(w, b, a);
    });
    const r = await opened;
    if (!r.ok) throw new Error(r.reason);
    expect((await h.t.db.select().from(peerErrands).where(eq(peerErrands.id, r.errandId)))[0]!.state).toBe('active');
  });
});
