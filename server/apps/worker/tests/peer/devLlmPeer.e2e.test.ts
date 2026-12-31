import { withUsageCharge } from '@pickle/agent';
/**
 * 피클끼리 대화 e2e(명세 05 §15): 두 사용자, api 의 실제 라우트 + worker 의 대화 차례·말하는 쪽 + 실제 모델 라우터 + dev-llm.
 * 큐는 시험이 그 자리에서 비운다. 두 길만 잇는다.
 */
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { cards, messages, peerErrands, pickles, users } from '@pickle/db';
import { postMessage, type PeerChange, type PeerDeps } from '@pickle/events';
import { PEER_CARD_REF } from '@pickle/protocol';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { bearer, createHarness, newSession, type Harness, type Session } from '../../../api/tests/helpers.js';
import { syncPeerCards } from '../../src/peer/cards.js';
import { runPeerTurn } from '../../src/peer/engine.js';
import { createSpeaker } from '@pickle/core/peer/speaker.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';

const due: string[] = [];
const changes: PeerChange[] = [];
const transport = { deliver: async (id: string) => void due.push(id) };
const tasks = { create: async () => {}, cancel: async () => {} };
const changed = async (c: PeerChange) => void changes.push(c);

let h: Harness;
let llm: Awaited<ReturnType<typeof startDevLlm>>;
let deps: PeerDeps;
let speaker: ReturnType<typeof createSpeaker>;
let turn: ReturnType<typeof createTurnRunner>;

beforeAll(async () => {
  h = await createHarness({}, { peer: { transport, tasks, changed } });
  llm = await startDevLlm({ port: 0, shopUrl: 'http://shop.test', otherShopUrl: 'http://shop.test' });
  const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url }), { log: () => {} });
  deps = { db: h.t.db, redis: h.redis, now: () => new Date(h.clock.now), transport, tasks, changed };
  speaker = createSpeaker({ db: h.t.db, redis: h.redis, router });
  turn = createTurnRunner(router, { peer: deps, now: deps.now });
});
afterAll(async () => {
  await llm.close();
  await h.close();
});

/** 줄에 든 차례를 모두 돌리고 카드를 맞춘다. */
async function drain() {
  while (due.length) {
    const id = due.shift()!;
    const [e] = await h.t.db.select({ turn: peerErrands.turnUserId }).from(peerErrands).where(eq(peerErrands.id, id));
    await withUsageCharge(async () => {}, () => runPeerTurn(deps, speaker, id, e!.turn));
  }
  for (const c of changes.splice(0)) await syncPeerCards({ db: h.t.db, redis: h.redis, now: deps.now }, c);
}

const call = async (s: Session, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object) => {
  const res = await h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.body ? res.json() : null;
};

async function user() {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: '피클' });
  return s;
}

/** `s` 가 ID 로 `peer` 를 추가하고 별명을 정한다. */
async function add(s: Session, peer: Session, alias: string) {
  const { contactId } = await call(peer, 'GET', '/v1/contact-id');
  const contact = await call(s, 'POST', '/v1/contacts', { contactId });
  await call(s, 'PATCH', `/v1/contacts/${contact.id}`, { alias });
}

/** 주 대화의 말 하나. 연 용건의 id 를 돌려준다. */
async function say(s: Session, text: string) {
  const { message } = await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'user', kind: 'text', body: { text } });
  await withUsageCharge(async () => {}, () => turn({ db: h.t.db, redis: h.redis }, s.user.id, message.id));
  const [e] = await h.t.db.select({ id: peerErrands.id }).from(peerErrands).where(eq(peerErrands.requesterId, s.user.id));
  expect(e, JSON.stringify((await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id)).orderBy(asc(messages.seq))).map((m) => m.body))).toBeDefined();
  await drain();
  return e!.id;
}

const detail = (s: Session, id: string) => call(s, 'GET', `/v1/peer/errands/${id}`);

describe('가짜 모델 서버로 도는 피클끼리 대화', { timeout: 20_000 }, () => {
  it('추가 → 묻기 → 약속 → 둘 다 승인 → 확정', async () => {
    const [a, b] = [await user(), await user()];
    await add(a, b, '서연');
    await add(b, a, '지은');
    const id = await say(a, '서연한테 토요일 저녁 되는지 물어봐');

    const asked = await detail(b, id);
    expect(asked.messages.map((m: { text: string }) => m.text)).toEqual(['서연한테 토요일 저녁 되는지 물어봐']);
    const [p] = asked.proposals;
    expect(p).toMatchObject({ status: 'open', rows: [{ label: '시각', value: '2026년 12월 26일 (토) 19:00' }, { label: '장소', value: '약속 장소' }] });

    for (const s of [a, b]) await call(s, 'POST', `/v1/peer/proposals/${p.id}/answer`, { version: p.version, approve: true });
    await drain();
    expect(await detail(a, id)).toMatchObject({ state: 'closed', closedReason: 'agreed', proposals: [{ status: 'agreed' }] });
    const mine = await h.t.db.select().from(cards).where(eq(cards.userId, a.user.id));
    expect(mine.find((c) => c.bundleRef === PEER_CARD_REF)?.state).toMatchObject({ status: 'closed', statusText: '약속이 잡혔어요' });
  });

  it('미추가 → 추가 → 전달', async () => {
    const [a, b] = [await user(), await user()];
    await add(a, b, '서연');
    const id = await say(a, '서연한테 토요일 저녁 되는지 물어봐');
    expect((await detail(a, id)).proposals).toEqual([]);
    expect((await call(b, 'GET', '/v1/peer/inbox')).items).toMatchObject([{ errandId: id, firstLine: '서연한테 토요일 저녁 되는지 물어봐' }]);

    await call(b, 'POST', '/v1/contacts', { errandId: id });
    await drain();
    expect((await detail(b, id)).proposals).toMatchObject([{ kind: 'appointment', status: 'open' }]);
  });
});
