import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks, cards, contacts, events, peerErrands, peerMessages, peerProposals, peerQuestions, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import {
  answerProposal, answerQuestion, beginTurn, bumpShareVersion, cancelAppointment, cancelErrand, commitTurn, createRedis, expireDue,
  getCardSnapshot, getOpenCards, onConnected, onDisconnected, openErrand, putPeerCardTx, runPeer, type PeerDeps, type SpeakerAction,
} from '../src/index.js';

let t: TestDb;
const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
let now = new Date('2026-12-23T00:00:00Z');
const delivered: Array<[string, number]> = [];
const tasksMade: string[] = [];
const tasksCancelled: Array<{ userId: string; peerId: string }> = [];
let deps: PeerDeps;

beforeAll(async () => {
  t = await createTestDb();
  deps = {
    db: t.db,
    redis,
    now: () => now,
    transport: { deliver: async (id, step) => void delivered.push([id, step]) },
    tasks: {
      create: async (_w, { proposalId }) => void tasksMade.push(proposalId),
      cancel: async (_w, o) => void tasksCancelled.push(o),
    },
  };
});
afterAll(async () => {
  redis.disconnect();
  await t.drop();
});

const newUser = async () => (await t.db.insert(users).values({ onboardingStep: 'done', createdAt: new Date('2026-01-01T00:00:00Z') }).returning({ id: users.id }))[0]!.id;
const add = (userId: string, peerUserId: string) => t.db.insert(contacts).values({ userId, peerUserId, alias: '상대' });
const pair = async (connected = true) => {
  const [a, b] = [await newUser(), await newUser()];
  await add(a, b);
  if (connected) await add(b, a);
  return { a, b };
};
const open = async (a: string, b: string) => {
  const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '저녁 되는 날' });
  if (!r.ok) throw new Error(r.reason);
  return r.errandId;
};
const errand = async (id: string) => (await t.db.select().from(peerErrands).where(eq(peerErrands.id, id)))[0]!;
const say = async (id: string, action: SpeakerAction) => commitTurn(deps, (await beginTurn(deps, id))!, action);
const reply = (text: string, close?: boolean): SpeakerAction => ({ kind: 'reply', text, ...(close ? { close } : {}) });
const proposal = async (id: string) => (await t.db.select().from(peerProposals).where(and(eq(peerProposals.errandId, id), eq(peerProposals.status, 'open'))))[0]!;
const propose = { kind: 'propose', startsAt: '2026-12-26T19:00', place: '강남역' } as const;
const eventsOf = async (userId: string) => (await t.db.select().from(events).where(eq(events.userId, userId))).length;

describe('용건', () => {
  it('차례를 번갈아 말하고, 약속은 둘 다 승인해야 확정된다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    expect((await beginTurn(deps, id))!.allowed).toEqual(['reply', 'ask_owner']);
    // 첫 말의 close 는 무시한다.
    expect(await say(id, reply('저녁 되는 날 있어?', true))).toEqual({ result: 'ok' });
    expect(await errand(id)).toMatchObject({ state: 'active', turnUserId: b, n: 1, modelMessages: 1 });
    expect(await say(id, propose)).toEqual({ result: 'ok' });
    expect(await errand(id)).toMatchObject({ state: 'waiting_owner' });
    expect(await beginTurn(deps, id)).toBeNull();

    const p = await proposal(id);
    expect(await answerProposal(deps, a, p.id, { version: p.version + 1, approve: true })).toEqual({ result: 'conflict' });
    expect(await answerProposal(deps, await newUser(), p.id, { version: p.version, approve: true })).toEqual({ result: 'not_found' });
    expect(await answerProposal(deps, a, p.id, { version: p.version, approve: true })).toEqual({ result: 'ok' });
    expect((await errand(id)).state).toBe('waiting_owner');
    expect(await answerProposal(deps, b, p.id, { version: p.version, approve: true })).toEqual({ result: 'ok' });
    expect(await errand(id)).toMatchObject({ state: 'closed', closedReason: 'agreed' });

    // 혼자 취소한다. 다시 눌러도 같다.
    expect(await cancelAppointment(deps, b, p.id)).toEqual({ result: 'ok' });
    expect(await cancelAppointment(deps, b, p.id)).toEqual({ result: 'ok' });
    expect((await t.db.select().from(peerProposals).where(eq(peerProposals.id, p.id)))[0]).toMatchObject({ status: 'cancelled', cancelledBy: b });
  });

  it('주인에게 묻는 동안 서버 말을 넣고, 답하면 같은 차례로 돌아온다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    await say(id, reply('뭐 좋아해?'));
    expect(await say(id, { kind: 'ask_owner', question: '계좌 번호 알려 줄까요?' })).toEqual({ result: 'rejected', reason: 'secret' });
    expect(await say(id, { kind: 'ask_owner', question: '뭘 좋아한다고 할까요?' })).toEqual({ result: 'ok' });
    const [q] = await t.db.select().from(peerQuestions).where(eq(peerQuestions.errandId, id));
    const msgs = await t.db.select().from(peerMessages).where(eq(peerMessages.errandId, id)).orderBy(asc(peerMessages.n));
    expect(msgs.map((m) => [m.n, m.kind])).toEqual([[1, 'model'], [2, 'fixed']]);
    expect(await answerQuestion(deps, a, q!.id, '산책')).toEqual({ result: 'not_found' });
    const before = delivered.length;
    expect(await answerQuestion(deps, b, q!.id, '산책')).toEqual({ result: 'ok' });
    expect(await errand(id)).toMatchObject({ state: 'active', turnUserId: b, modelMessages: 1 });
    expect(delivered.length).toBe(before + 1);
    expect(await answerQuestion(deps, b, q!.id, '산책')).toEqual({ result: 'conflict' });
  });

  it('약속을 거절하면 거절한 쪽 차례가 되고, 부탁은 승인하면 작업을 만든다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    await say(id, reply('예약해 줘'));
    await say(id, propose);
    let p = await proposal(id);
    await answerProposal(deps, a, p.id, { version: p.version, approve: false, text: '일요일' });
    expect(await errand(id)).toMatchObject({ state: 'active', turnUserId: a });

    await say(id, reply('일요일은?'));
    await say(id, { kind: 'request_owner_action', rows: [{ label: '할 일', value: '식당 예약' }] });
    p = await proposal(id);
    expect(p.version).toBe(2);
    expect(await answerProposal(deps, a, p.id, { version: 2, approve: true })).toEqual({ result: 'not_found' });
    expect(await answerProposal(deps, b, p.id, { version: 2, approve: true })).toEqual({ result: 'ok' });
    expect(tasksMade).toContain(p.id);
    expect((await errand(id)).closedReason).toBe('agreed');
  });

  it('공유 판이나 차례가 바뀌면 만든 말을 버린다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    const turn = (await beginTurn(deps, id))!;
    await bumpShareVersion(t.db, a);
    expect(await commitTurn(deps, turn, reply('옛 말'))).toEqual({ result: 'stale' });
    const again = (await beginTurn(deps, id))!;
    expect(await commitTurn(deps, again, reply('새 말'))).toEqual({ result: 'ok' });
    expect(await commitTurn(deps, again, reply('겹친 말'))).toEqual({ result: 'stale' });
  });

  it('여덟 번째 말에서 끝나고, 세 번 실패하면 실패로 닫는다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    for (let i = 0; i < 8; i++) await say(id, reply(`말 ${i}`));
    expect(await errand(id)).toMatchObject({ state: 'closed', closedReason: 'limit' });

    const failed = await open(a, b);
    for (let i = 0; i < 3; i++) {
      await say(failed, { kind: 'failed' });
      // 5분 안에는 다시 하지 않는다.
      if (i < 2) expect(await beginTurn(deps, failed)).toBeNull();
      now = new Date(now.getTime() + 5 * 60 * 1000);
    }
    expect((await errand(failed)).closedReason).toBe('failed');
  });

  it('동시에 연 용건은 셋까지다', async () => {
    const { a, b } = await pair();
    for (let i = 0; i < 3; i++) await open(a, b);
    expect(await openErrand(deps, { requesterId: a, responderId: b, quote: 'q' })).toEqual({ ok: false, reason: 'concurrent' });
    expect(await openErrand(deps, { requesterId: a, responderId: await newUser(), quote: 'q' })).toEqual({ ok: false, reason: 'not_contact' });
  });
});

describe('연결', () => {
  it('미추가면 첫 말만 만들고 기다리다가, 추가하면 잇는다', async () => {
    const { a, b } = await pair(false);
    const id = await open(a, b);
    expect((await errand(id)).state).toBe('held');
    await say(id, reply('안녕'));
    expect(await errand(id)).toMatchObject({ state: 'held', turnUserId: b });
    expect(await beginTurn(deps, id)).toBeNull();
    await add(b, a);
    await runPeer(deps, (w) => onConnected(w, b, a));
    expect((await errand(id)).state).toBe('active');
    expect(await beginTurn(deps, id)).not.toBeNull();
  });

  it('차단하면 내가 연 것은 그만두고 상대가 연 것은 조용히 기다리며, 약속은 내 쪽에서만 빠진다', async () => {
    const { a, b } = await pair();
    const agreed = await open(a, b);
    await say(agreed, reply('저녁?'));
    await say(agreed, propose);
    const p = await proposal(agreed);
    for (const u of [a, b]) await answerProposal(deps, u, p.id, { version: p.version, approve: true });
    const theirs = await open(a, b);
    const mine = await open(b, a);

    await runPeer(deps, async (w) => {
      await w.tx.delete(contacts).where(and(eq(contacts.userId, b), eq(contacts.peerUserId, a)));
      await w.tx.insert(blocks).values({ userId: b, peerUserId: a });
      await onDisconnected(w, b, a, { blocked: true });
    });
    expect(await errand(mine)).toMatchObject({ state: 'closed', closedReason: 'cancelled' });
    expect(await errand(theirs)).toMatchObject({ state: 'held', noRedeliver: true });
    expect(tasksCancelled).toContainEqual({ userId: b, peerId: a });
    const [row] = await t.db.select().from(peerProposals).where(eq(peerProposals.id, p.id));
    expect([row!.requesterHiddenAt, row!.responderHiddenAt !== null]).toEqual([null, true]);
    // 차단당한 쪽의 용건은 차단한 사람에게 없는 것이고, 새 용건은 보낼 수 없다.
    expect(await cancelErrand(deps, b, theirs)).toEqual({ result: 'not_found' });
    expect(await openErrand(deps, { requesterId: a, responderId: b, quote: '저녁 되는 날' })).toEqual({ ok: false, reason: 'unavailable' });

    // 취소는 성공하지만 나를 차단한 상대에게는 아무것도 내지 않는다.
    const before = await eventsOf(b);
    expect(await cancelAppointment(deps, a, p.id)).toEqual({ result: 'ok' });
    expect(await eventsOf(b)).toBe(before);
    expect(await cancelAppointment(deps, b, p.id)).toEqual({ result: 'conflict' });
  });

  it('주인의 답을 기다리던 용건은 만료하고, 연결을 기다리는 용건은 만료하지 않는다', async () => {
    const { a, b } = await pair(false);
    const held = await open(a, b);
    const asked = await open(a, b);
    await say(asked, { kind: 'ask_owner', question: '언제?' });
    expect((await errand(asked)).state).toBe('waiting_owner');
    now = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    await expireDue(deps);
    expect((await errand(asked)).closedReason).toBe('expired');
    expect((await errand(held)).state).toBe('held');
    now = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    await expireDue(deps);
    expect((await errand(held)).state).toBe('held');
  });
});

describe('용건 카드', () => {
  it('주인마다 하나이고, 남의 것은 보이지 않는다', async () => {
    const { a, b } = await pair();
    const id = await open(a, b);
    const state = { errandId: id, title: '상대', firstLine: '저녁', statusText: '확인해 주세요', status: 'open' as const, peerText: null, peerSource: null, rows: [], proposalId: null, version: 0, approveLabel: '확정', rejectLabel: '안 할래요' };
    const first = await putPeerCardTx(t.db, a, state);
    const second = await putPeerCardTx(t.db, a, { ...state, statusText: '끝', status: 'closed' });
    expect(second.cardId).toBe(first.cardId);
    expect(await t.db.select().from(cards).where(eq(cards.peerErrandId, id))).toHaveLength(1);
    expect((await getCardSnapshot(t.db, a, first.cardId))!.state).toMatchObject({ statusText: '끝', status: 'closed' });
    expect(await getCardSnapshot(t.db, b, first.cardId)).toBeNull();
    await putPeerCardTx(t.db, b, state);
    expect(await getOpenCards(t.db, b)).toHaveLength(1);
    expect(await getOpenCards(t.db, a)).toHaveLength(0);
  });
});
