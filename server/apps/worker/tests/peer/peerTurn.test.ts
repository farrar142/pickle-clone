import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blocks, cards, contacts, facts, messages, neverItems, peerErrands, peerMessages, peerProposals, permissionRules, tasks, users } from '@pickle/db';
import { cancelErrand, postMessage, putPeerCardTx, putPeerResultCardTx, type PeerDeps } from '@pickle/events';
import { createTurnRunner, historyOf } from '@pickle/core/chat/turn.js';
import { syncPeerCards } from '../../src/peer/cards.js';
import { loadConnectSettings, PEER_CARD_REF, PEER_RESULT_CARD_REF } from '@pickle/protocol';
import { runTask } from '../../src/run/task.js';
import { confirmedAppointments } from '@pickle/core/base/appointments.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import { FakeComputer, scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';

let e: Env;
const NOW = new Date('2026-12-23T03:00:00Z');
const delivered: string[] = [];
let deps: PeerDeps;
let handler: (p: Prompt, n: number) => unknown = () => textReply('네');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
  deps = {
    db: e.t.db,
    redis: e.redis,
    now: () => new Date(),
    transport: { deliver: async (id) => void delivered.push(id) },
    tasks: { create: async () => {}, cancel: async () => {} },
  };
});
afterAll(() => e.close());
beforeEach(() => {
  scripted.seen.length = 0;
  delivered.length = 0;
});

const newUser = async () => {
  const id = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done', createdAt: new Date('2026-01-01T00:00:00Z') }).where(eq(users.id, id));
  return id;
};
const add = async (userId: string, peerUserId: string, alias: string) => (await e.t.db.insert(contacts).values({ userId, peerUserId, alias }).returning({ id: contacts.id }))[0]!.id;
/** 서로 추가한 두 사람. */
const pair = async () => {
  const [a, b] = [await newUser(), await newUser()];
  const contactId = await add(a, b, '민수');
  await add(b, a, '지은');
  return { a, b, contactId };
};

let n = 0;
/** 말 하나를 하고 그 차례를 돌린다. */
async function say(userId: string, text: string, opts: Parameters<typeof createTurnRunner>[1] = { peer: deps, now: () => NOW }) {
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `u${++n}` });
  await createTurnRunner(scripted.router, opts)({ db: e.t.db, redis: e.redis }, userId, message.id);
  return message.id;
}
const bubbles = async (userId: string) =>
  (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);
const errandsOf = (userId: string) => e.t.db.select().from(peerErrands).where(eq(peerErrands.requesterId, userId));
/** 첫 응답에서 도구를 부르고, 결과를 받으면 `after` 로 답한다. */
const once = (name: string, input: object, after = '그럴게요') => (p: Prompt) => (p.roles.includes('tool') ? textReply(after) : toolReply([{ id: 'p1', name, input }]));

describe('용건 카드가 결과를 겸하는 때', () => {
  /** 실제처럼 도구를 부른 차례 안에서 카드가 먼저 생기고 답 말풍선이 뒤에 붙는다. */
  async function ask() {
    const { a, contactId } = await pair();
    const live: PeerDeps = { ...deps, changed: (c) => syncPeerCards({ db: e.t.db, redis: e.redis, now: () => new Date() }, c) };
    handler = once('talk_to_contact', { contactId, quote: '토요일 저녁 되는지' }, '민수님 피클에게 물어볼게요.');
    await say(a, '민수한테 토요일 저녁 되는지 물어봐', { peer: live, now: () => NOW });
    const [errand] = await errandsOf(a);
    const rows = await e.t.db.select({ role: messages.role, kind: messages.kind }).from(messages).where(eq(messages.userId, a)).orderBy(asc(messages.seq));
    expect(rows.map((r) => `${r.role}:${r.kind}`)).toEqual(['user:text', 'pickle:card', 'pickle:text']);
    const close = () => cancelErrand(live, a, errand!.id);
    const refs = async () => (await e.t.db.select({ ref: cards.bundleRef }).from(cards).where(eq(cards.userId, a))).map((c) => c.ref);
    return { a, close, refs };
  }

  it('그 차례의 답 말풍선만 뒤에 있으면 결과 카드를 더 띄우지 않는다', async () => {
    const { close, refs } = await ask();
    await close();
    expect(await refs()).toEqual([PEER_CARD_REF]);
  });

  it('사용자의 새 말이 뒤에 있으면 맨 아래에 결과를 띄운다', async () => {
    const { a, close, refs } = await ask();
    handler = () => textReply('네');
    await say(a, '고마워');
    await close();
    expect(await refs()).toContain(PEER_RESULT_CARD_REF);
  });

  it('다른 카드가 뒤에 있으면 맨 아래에 결과를 띄운다', async () => {
    const { a, close, refs } = await ask();
    const [other] = await e.t.db.insert(peerErrands).values({ requesterId: a, responderId: (await pair()).a, quote: '점심', state: 'closed', closedReason: 'done', turnUserId: a }).returning();
    await e.t.db.transaction((tx) => putPeerResultCardTx(tx, a, { errandId: other!.id, title: '지은', outcome: '끝났어요', peerText: null, peerSource: null, rows: [] }));
    await close();
    expect((await refs()).filter((r) => r === PEER_RESULT_CARD_REF)).toHaveLength(2);
  });
});

describe('talk_to_contact', () => {
  it('주인 말의 인용으로 용건을 연다', async () => {
    const { a, contactId } = await pair();
    handler = once('talk_to_contact', { contactId, quote: '토요일 저녁 되는지' }, '민수님께 물어볼게요.');
    await say(a, '민수한테 토요일 저녁 되는지 물어봐');
    expect(scripted.seen[0]!.tools).toContain('talk_to_contact');
    expect(scripted.seen[0]!.system).toContain(`[id ${contactId}] 「민수」`);
    const [errand] = await errandsOf(a);
    expect(errand).toMatchObject({ quote: '토요일 저녁 되는지', state: 'active' });
    expect(delivered).toEqual([errand!.id]);
    expect((await bubbles(a)).at(-1)).toBe('민수님께 물어볼게요.');
  });

  it('전하기만 하는 부탁은 작업으로 넘기지 않고 talk_to_contact 를 쓰게 한다. 말이 없으면 「전할게요」라고 한다', async () => {
    const { a, contactId } = await pair();
    let enqueued = 0;
    const computerQueue = { enqueue: async () => void (enqueued += 1) };
    handler = (p) =>
      p.json.includes('t1')
        ? p.json.includes('p1')
          ? textReply('')
          : toolReply([{ id: 'p1', name: 'talk_to_contact', input: { contactId, quote: '10분 늦는다고' } }])
        : toolReply([{ id: 't1', name: 'ask_permission', input: { title: '민수에게 메시지 보내기', action: '메시지 보내기' } }]);
    await say(a, '민수한테 10분 늦는다고 전해 줘', { peer: deps, computerQueue, now: () => NOW });
    expect(scripted.seen[1]!.json).toContain('talk_to_contact');
    expect(await errandsOf(a)).toHaveLength(1);
    expect(enqueued).toBe(0);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, a))).toEqual([]);
    expect((await bubbles(a)).at(-1)).toBe('민수님 피클에게 전할게요.');
  });

  it('전해 달라는 말에 「전해 드릴까요?」로 되물으면 한 번 다시 시켜 바로 전한다', async () => {
    const { a, contactId } = await pair();
    handler = (p, n) => (p.roles.includes('tool') ? textReply('') : n === 1 ? textReply('민수님께 전해 드릴까요?') : toolReply([{ id: 'p1', name: 'talk_to_contact', input: { contactId, quote: '10분 늦는다고' } }]));
    await say(a, '민수한테 10분 늦는다고 전해 줘');
    expect(await errandsOf(a)).toHaveLength(1);
    expect((await bubbles(a)).at(-1)).toBe('민수님 피클에게 전할게요.');
  });

  it('바로 앞 말의 인용·별명도 받고, 모델이 말이 없으면 서버가 말한다', async () => {
    const { a, contactId } = await pair();
    handler = () => textReply('뭐라고 물을까요?');
    await say(a, '민수한테 저녁 되는 날 물어봐');
    handler = once('talk_to_contact', { contactId, quote: '저녁 되는 날' }, '');
    await say(a, '응 그렇게');
    expect(await errandsOf(a)).toHaveLength(1);
    expect((await bubbles(a)).at(-1)).toBe('민수님 피클에게 물어볼게요.');
  });

  it('한도로 열지 못하면 모델이 뭐라 답하든 서버가 까닭을 알린다', async () => {
    const { a, contactId } = await pair();
    await e.t.db.update(users).set({ createdAt: new Date() }).where(eq(users.id, a));
    for (const what of ['점심', '저녁', '주말', '휴가']) {
      // 끝난 용건도 하루 수에 든다.
      await e.t.db.update(peerErrands).set({ state: 'closed', closedReason: 'done' }).where(eq(peerErrands.requesterId, a));
      handler = once('talk_to_contact', { contactId, quote: `${what} 되는지` }, '알겠어요.');
      await say(a, `민수한테 ${what} 되는지 물어봐`);
    }
    expect(await errandsOf(a)).toHaveLength(3);
    expect(await bubbles(a)).toContain('하루에 물을 수 있는 횟수를 다 써서 보내지 않았어요. 내일 다시 말해 주세요.');
  });

  it.each([
    ['주인이 말하지 않은 인용', '민수한테 안부 전해줘', '돈 빌려줄 수 있어?'],
    ['받는 사람 자리에 별명이 없음', '어제 민수 봤는데 저녁 뭐 먹지', '저녁 뭐 먹지'],
  ])('%s이면 열지 않는다', async (_, text, quote) => {
    const { a, contactId } = await pair();
    handler = once('talk_to_contact', { contactId, quote }, '누구에게 무엇을 물을까요?');
    await say(a, text);
    expect(await errandsOf(a)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('보내지 않았다');
  });

  it('같은 별명이 둘이면 되묻는다', async () => {
    const { a, contactId } = await pair();
    await add(a, await newUser(), '민수');
    handler = once('talk_to_contact', { contactId, quote: '밥 먹자' }, '어느 민수님인가요?');
    await say(a, '민수한테 밥 먹자고 해');
    expect(await errandsOf(a)).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('둘이라');
  });

  it('용건 서비스가 없거나 연락처가 없으면 용건 도구를 주지 않는다', async () => {
    const { a } = await pair();
    handler = () => textReply('네');
    await say(a, '민수한테 안부 전해줘', {});
    expect(scripted.seen.at(-1)!.tools).not.toContain('talk_to_contact');
    expect(scripted.seen.at(-1)!.system).not.toContain('연락처(');
    await say(await newUser(), '민수한테 안부 전해줘');
    expect(scripted.seen.at(-1)!.tools.filter((t) => ['talk_to_contact', 'cancel_errand'].includes(t))).toEqual([]);
    // 기억 저장은 연락처가 없어도 준다.
    expect(scripted.seen.at(-1)!.tools).toContain('remember_fact');
  });
});

describe('read_errand', () => {
  const said = '상대가 보낸 바깥 말';
  /** 읽는 모델이 있는 서버. */
  const reading = () => ({
    peer: deps,
    now: () => NOW,
    features: { list: [], deps: { db: e.t.db, redis: e.redis, now: () => NOW, router: scripted.router, connect: { ...loadConnectSettings({}), personalDataProviders: ['anthropic' as const] }, queues: e.queues, push: noopPush } },
  });
  async function finished() {
    const p = await pair();
    const [errand] = await e.t.db.insert(peerErrands).values({ requesterId: p.a, responderId: p.b, quote: '토요일 저녁 되는지', state: 'closed', closedReason: 'done', closedAt: NOW, turnUserId: p.a }).returning({ id: peerErrands.id });
    await e.t.db.insert(peerMessages).values({ errandId: errand!.id, n: 1, senderId: p.b, kind: 'model', text: said });
    return { ...p, errandId: errand!.id };
  }

  it('읽는 모델의 답만 바깥 말풍선으로 가고, 일하는 모델은 상대의 말도 옮긴 말도 보지 않는다', async () => {
    const { a, errandId } = await finished();
    handler = (p) => (p.tools.length === 0 ? textReply('옮긴 답') : once('read_errand', { errandId, quote: '뭐래' })(p));
    await say(a, '민수가 뭐래', reading());
    const main = scripted.seen.filter((p) => p.tools.length > 0);
    expect(main[0]!.system).toContain(`[id ${errandId}] 「민수」`);
    expect(main.map((p) => p.json).join()).not.toContain(said);
    expect(main.map((p) => p.json).join()).not.toContain('옮긴 답');
    const rows = await e.t.db.select().from(messages).where(and(eq(messages.userId, a), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq));
    expect(rows.map((r) => r.body)).toContainEqual(expect.objectContaining({ text: '옮긴 답', errandId, external: true }));
  });

  it('삭제한 상대의 용건은 읽는 모델도 부르지 않는다', async () => {
    const { a, b, errandId } = await finished();
    await add(a, (await pair()).a, '영희');
    await e.t.db.delete(contacts).where(and(eq(contacts.userId, a), eq(contacts.peerUserId, b)));
    handler = once('read_errand', { errandId, quote: '뭐래' });
    await say(a, '민수가 뭐래', reading());
    expect(scripted.seen.every((p) => p.tools.length > 0)).toBe(true);
    expect(scripted.seen.map((p) => p.json).join()).not.toContain(said);
  });

  it('이어 부탁은 그 사람과 끝난 용건 id 만 받는다', async () => {
    const { a, contactId, errandId } = await finished();
    const other = await finished();
    handler = once('talk_to_contact', { contactId, quote: '그때로 하자고', followsErrandId: other.errandId });
    await say(a, '민수한테 그때로 하자고 전해');
    expect(await errandsOf(a)).toHaveLength(1);
    handler = once('talk_to_contact', { contactId, quote: '그때로 하자고', followsErrandId: errandId });
    await say(a, '민수한테 그때로 하자고 전해');
    expect((await errandsOf(a)).map((r) => r.followsErrandId)).toContain(errandId);
  });
});

describe('offer_invite', () => {
  it('연락처가 없어도 답에 초대 버튼 표시를 붙인다. 용건 서비스가 없으면 도구를 주지 않는다', async () => {
    const a = await newUser();
    handler = once('offer_invite', {}, '');
    await say(a, '영희한테 안부 전해줘');
    expect(scripted.seen[0]!.tools).toContain('offer_invite');
    expect(scripted.seen[0]!.system).toContain('offer_invite');
    const last = (await e.t.db.select().from(messages).where(and(eq(messages.userId, a), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).at(-1)!;
    expect(last.body).toMatchObject({ invite: true, text: expect.stringContaining('초대 링크') });
    handler = () => textReply('네');
    await say(a, '고마워', {});
    expect(scripted.seen.at(-1)!.tools).not.toContain('offer_invite');
  });
});

describe('cancel_errand', () => {
  it('진행 중 용건을 주인 말로 그만두고 다음 차례의 목록에서 뺀다', async () => {
    const { a, contactId } = await pair();
    handler = once('talk_to_contact', { contactId, quote: '저녁 되는지' });
    await say(a, '민수한테 저녁 되는지 물어봐');
    const [errand] = await errandsOf(a);
    handler = once('cancel_errand', { errandId: errand!.id, quote: '그거 그만둬' }, '');
    await say(a, '그거 그만둬');
    expect(scripted.seen.at(-2)!.system).toContain(`[id ${errand!.id}] 「민수」 · 부탁한 말 「저녁 되는지」`);
    expect((await errandsOf(a))[0]).toMatchObject({ state: 'closed', closedReason: 'cancelled' });
    expect((await bubbles(a)).at(-1)).toBe('그만뒀어요.');
    handler = () => textReply('네');
    await say(a, '고마워');
    // 진행 중 목록에서는 빠지고, 지난 7일에 끝난 것으로만 남는다.
    expect(scripted.seen.at(-1)!.system).not.toContain('그만두라는 말은');
    expect(scripted.seen.at(-1)!.system).toContain(`[id ${errand!.id}] 「민수」 · 부탁한 말 「저녁 되는지」 · 그만둠`);
  });
});

describe('remember_fact', () => {
  it('주인의 말만 저장하고 누구까지인지 알린다', async () => {
    const { a } = await pair();
    handler = once('remember_fact', { text: '나 요즘 클라이밍 해', category: 'hobby' }, '');
    await say(a, '나 요즘 클라이밍 해라고 기억해');
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, a))).toMatchObject([{ text: '나 요즘 클라이밍 해', category: 'hobby', minLevel: 'acquaintance' }]);
    expect((await bubbles(a)).at(-1)).toBe('기억했어요: 나 요즘 클라이밍 해 · 알고 지내는 사이부터');
    expect((await e.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, a)))[0]!.v).toBe(1);
  });

  it.each([
    ['지은 글', '고양이 키워', '강아지를 키운다'],
    ['비밀번호', '내 비밀번호는 1234야 기억해', '내 비밀번호는 1234'],
    ['카드 번호', '4111 1111 1111 1111 기억해', '4111 1111 1111 1111'],
  ])('%s은 저장하지 않는다', async (_, text, fact) => {
    const { a } = await pair();
    handler = once('remember_fact', { text: fact, category: 'other' }, '저장하지 않았어요.');
    await say(a, text);
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, a))).toEqual([]);
  });
});

/** `a` 가 물어 확정한 약속. 상대의 말과 메모는 `secret` 을 담는다. */
async function agreed(a: string, b: string, secret = '상대만의말') {
  const [errand] = await e.t.db.insert(peerErrands).values({ requesterId: a, responderId: b, quote: '저녁', state: 'closed', closedReason: 'agreed', turnUserId: a }).returning();
  await e.t.db.insert(peerMessages).values({ errandId: errand!.id, n: 1, senderId: b, kind: 'model', text: secret });
  const [p] = await e.t.db
    .insert(peerProposals)
    .values({ errandId: errand!.id, version: 1, kind: 'appointment', startsAt: new Date('2026-12-26T10:00:00Z'), place: '강남역 11번 출구', memo: secret, requesterAnswer: 'approve', responderAnswer: 'approve', status: 'agreed', expiresAt: NOW })
    .returning();
  await e.t.db.transaction((tx) =>
    putPeerCardTx(tx, a, { errandId: errand!.id, title: '민수', firstLine: '저녁', statusText: secret, status: 'closed', peerText: secret, peerSource: '민수님 피클', rows: [], proposalId: null, version: 0, approveLabel: '확정', rejectLabel: '안 할래요' }),
  );
  return { errandId: errand!.id, proposalId: p!.id };
}
const LINE = '2026년 12월 26일 (토) 19:00 · 상대 「민수」 · 장소 「강남역 11번 출구」';

describe('확정한 약속', () => {
  it('시각·장소만 프롬프트에 넣고, 이력은 기록 한 줄이다', async () => {
    const { a, b } = await pair();
    await agreed(a, b);
    handler = () => textReply('네');
    await say(a, '언제 만나기로 했지?');
    expect(scripted.seen.at(-1)!.system).toContain(LINE);
    expect(scripted.seen.at(-1)!.json).toContain('[기록] 「민수」에게 물은 일: 확정');
    expect(scripted.seen.at(-1)!.json).not.toContain('상대만의말');
    const history = await historyOf({ db: e.t.db }, await e.t.db.select().from(messages).where(eq(messages.userId, a)).orderBy(messages.seq));
    expect(history.map((h) => h.text)).toContain('[기록] 「민수」에게 물은 일: 확정');
  });

  it('취소와 삭제는 다음 차례부터 「취소됨」이고, 상대의 삭제는 내게 그대로다', async () => {
    const { a, b } = await pair();
    const { proposalId } = await agreed(a, b);
    const now = async (u: string) => confirmedAppointments(e.t.db, u, NOW);
    await e.t.db.update(peerProposals).set({ responderHiddenAt: NOW }).where(eq(peerProposals.id, proposalId));
    expect(await now(a)).toMatchObject([{ cancelled: false, place: '강남역 11번 출구' }]);
    expect(await now(b)).toMatchObject([{ cancelled: true, place: null, alias: '지은' }]);
    await e.t.db.update(peerProposals).set({ status: 'cancelled', cancelledAt: NOW }).where(eq(peerProposals.id, proposalId));
    expect(await now(a)).toMatchObject([{ cancelled: true, place: null }]);
    expect(await confirmedAppointments(e.t.db, a, new Date('2026-12-27T00:00:00Z'))).toEqual([]);
  });

  it('장소의 글을 예외 규칙으로 저장하지 않는다', async () => {
    const { a, b } = await pair();
    await agreed(a, b);
    handler = once('set_permission_rule', { op: 'add', quote: '앞으로', lasting: '앞으로', text: '강남역 11번 출구에서는 묻지 않고 결제' });
    await say(a, '앞으로 알아둬');
    expect(await e.t.db.select().from(permissionRules).where(eq(permissionRules.userId, a))).toEqual([]);
  });

  it('넘긴 작업의 프롬프트에도 있고, 작업이 시작할 때 다시 읽는다', async () => {
    const { a, b } = await pair();
    const { proposalId } = await agreed(a, b);
    const queued: string[] = [];
    handler = () => toolReply([{ id: 'c1', name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=a' } }]);
    await say(a, '그 시간으로 식당 찾아줘', { peer: deps, now: () => NOW, computerQueue: { enqueue: async (id) => void queued.push(id) } });
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.id, queued[0]!));
    expect(task!.handoff).toMatchObject({ appointments: [proposalId] });

    await e.t.db.update(peerProposals).set({ status: 'cancelled', cancelledAt: NOW }).where(eq(peerProposals.id, proposalId));
    scripted.seen.length = 0;
    handler = () => textReply('끝');
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), now: () => NOW }, task!.id);
    expect(scripted.seen[0]!.system).toContain('취소됨: 2026년 12월 26일 (토) 19:00 · 상대 「민수」');
  });
});

describe('보내기 전에 빼고 알리기(명세 21 §16.15)', () => {
  it('그 사람에게 말하지 않는 것은 빼고 전하며 알린다', async () => {
    const { a, b, contactId } = await pair();
    await e.t.db.insert(neverItems).values({ userId: a, contactId, text: '이직 준비' });
    const light = scriptedRouter((p, n) => handler(p, n), () => JSON.stringify({ kept: '토요일 저녁 되는지', removed: true }));
    handler = once('talk_to_contact', { contactId, quote: '토요일 저녁 되는지, 이직 준비 얘기도' }, '전할게요.');
    const { message } = await postMessage(e.t.db, e.redis, { userId: a, role: 'user', kind: 'text', body: { text: '민수한테 토요일 저녁 되는지, 이직 준비 얘기도 물어봐' }, clientId: `u${++n}` });
    await createTurnRunner(light.router, { peer: deps, now: () => NOW })({ db: e.t.db, redis: e.redis }, a, message.id);
    const [errand] = await errandsOf(a);
    expect(errand).toMatchObject({ responderId: b, quote: '토요일 저녁 되는지' });
    expect(light.seen.at(-1)!.json).toContain('말하지 않는 것은 빼고 전하기 시작했다');
  });

  it('나를 차단한 상대에게는 지금 보낼 수 없다고 알린다', async () => {
    const { a, b, contactId } = await pair();
    await e.t.db.insert(blocks).values({ userId: b, peerUserId: a });
    handler = once('talk_to_contact', { contactId, quote: '토요일 저녁 되는지' }, '못 보냈어요.');
    await say(a, '민수한테 토요일 저녁 되는지 물어봐');
    expect(await errandsOf(a)).toEqual([]);
    expect(await bubbles(a)).toContain('민수님에게는 지금 보낼 수 없어요.');
  });
});

describe('대화로 말한 공개 범위(명세 21 §16.15)', () => {
  it('설정을 바꾸지 않고 「공유 설정: 이름」 카드를 띄운다', async () => {
    const { a, contactId } = await pair();
    handler = once('open_screen', { target: 'contact', contactId, about: 'sharing' }, '카드에서 바꿔 주세요.');
    await say(a, '민수한테는 여행 얘기까지 해도 돼');
    const states = (await e.t.db.select({ state: cards.state }).from(cards).where(eq(cards.userId, a))).map((c) => c.state);
    expect(states).toEqual([expect.objectContaining({ text: '공유 설정: 민수', contactId })]);
    expect((await e.t.db.select({ level: contacts.level, note: contacts.note }).from(contacts).where(eq(contacts.id, contactId)))[0]).toEqual({ level: 'stranger', note: '' });
  });
});
