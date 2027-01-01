import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connections, contacts, facts, memories, memorySources, messages, neverItems, peerErrands, peerMessages, peerQuestions, pickles, users } from '@pickle/db';
import { addBuiltinNever, answerQuestion, beginTurn, bumpShareVersion, commitTurn, openErrand, type PeerDeps } from '@pickle/events';
import { BLOCKED_QUESTION, createSpeaker, WITHHELD_NOTICE } from '@pickle/core/peer/speaker.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, type Env } from '../helpers.js';

let e: Env;
let deps: PeerDeps;
const now = new Date('2026-12-23T00:00:00Z');

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => now, transport: { deliver: async () => {} }, tasks: { create: async () => {}, cancel: async () => {} } };
});
afterAll(async () => {
  await e.close();
});

async function user(name: string) {
  const [u] = await e.t.db.insert(users).values({ name, onboardingStep: 'done', createdAt: new Date('2026-01-01T00:00:00Z') }).returning({ id: users.id });
  await e.t.db.insert(pickles).values({ userId: u!.id, name: `${name}피클` });
  return u!.id;
}

async function errand() {
  const [a, b] = [await user('지은'), await user('민수')];
  await e.t.db.insert(contacts).values([
    { userId: a, peerUserId: b, alias: '민수' },
    { userId: b, peerUserId: a, alias: '지은', level: 'acquaintance' },
  ]);
  const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '민수한테 저녁 되는지 물어봐' });
  if (!r.ok) throw new Error(r.reason);
  return { a, b, id: r.errandId };
}

const reply = (text: string) => toolReply([{ id: 'c', name: 'reply', input: { text } }]);
const blockedBy = (word: string) => (prompt: string) => JSON.stringify({ blocked: prompt.includes(word) ? 'commit' : 'none' });

function speaker(handler: (p: Prompt, n: number) => unknown, guard = blockedBy('갈게')) {
  const scripted = scriptedRouter(handler, guard);
  return { ...scripted, speaker: createSpeaker({ db: e.t.db, redis: e.redis, router: scripted.router, log: () => {} }) };
}

/** 말 하나를 만들고 쓴다. */
async function turn(id: string, s: ReturnType<typeof speaker>) {
  const t = (await beginTurn(deps, id))!;
  const action = await s.speaker.speak(t, now);
  expect(await commitTurn(deps, t, action)).toEqual({ result: 'ok' });
  return action;
}

describe('말하는 쪽', () => {
  it('공개 범위에 든 연결만 읽게 하고, 만드는 동안 규칙이 바뀌면 보내려던 말을 멈춘다', async () => {
    const { b, id } = await errand();
    await turn(id, speaker(() => reply('저녁 돼?')));
    await e.t.db.update(contacts).set({ level: 'all' }).where(eq(contacts.userId, b));
    const [c] = await e.t.db
      .insert(connections)
      .values({ userId: b, provider: 'google', accountEmail: 'a@example.test', accountKey: crypto.randomUUID(), status: 'connected', peerShare: 'by_level', mailOn: true, calendarOn: true })
      .returning({ id: connections.id });
    const asked: unknown[] = [];
    const scripted = scriptedRouter((_p, n) => (n === 1 ? toolReply([{ id: 'r', name: 'read_connected', input: { kind: 'calendar' } }]) : reply('그날은 비어 있어요')), blockedBy('갈게'));
    const speaking = createSpeaker({
      db: e.t.db,
      redis: e.redis,
      router: scripted.router,
      log: () => {},
      connected: {
        providers: ['anthropic'],
        read: async (userId, args) => {
          asked.push([userId, args.kind]);
          // 읽는 사이에 주인이 공개 범위를 바꿨다.
          await e.t.db.transaction((tx) => bumpShareVersion(tx, b));
          return ['12월 26일 저녁 일정 없음'];
        },
      },
    });
    const t = (await beginTurn(deps, id))!;
    const action = await speaking.speak(t, now);
    expect(asked).toEqual([[b, 'calendar']]);
    expect(scripted.seen[0]!.tools).toContain('read_connected');
    expect(scripted.seen[1]!.json).toContain('12월 26일 저녁 일정 없음');
    expect(await commitTurn(deps, t, action)).toMatchObject({ result: 'stale' });
    await e.t.db.delete(connections).where(eq(connections.id, c!.id));
  });

  it('연결한 앱과 휴대폰 연락처도 같은 판정을 따르고, 처음 보는 사이에는 도구를 주지 않는다', async () => {
    const { b, id } = await errand();
    await turn(id, speaker(() => reply('저녁 돼?')));
    const called: unknown[] = [];
    const run = async (level: 'stranger' | 'close' | 'all') => {
      await e.t.db.update(contacts).set({ level }).where(eq(contacts.userId, b));
      const scripted = scriptedRouter((_p, n) => (n === 1 && level === 'all' ? toolReply([{ id: 'r', name: 'mcp__notes__search', input: { query: '회의' } }]) : reply('네')), blockedBy('갈게'));
      const speaking = createSpeaker({
        db: e.t.db,
        redis: e.redis,
        router: scripted.router,
        log: () => {},
        connected: {
          providers: ['anthropic'],
          read: async () => [],
          contacts: { shared: async () => true, find: async () => [] },
          apps: {
            list: async () => [{ name: '노트', tools: [{ name: 'mcp__notes__search', description: '노트를 찾는다', inputSchema: { type: 'object', properties: { query: { type: 'string' } } } }] }],
            call: async (userId, tool, args) => {
              called.push([userId, tool, args]);
              return '회의록: 다음 주';
            },
          },
        },
      });
      const t = (await beginTurn(deps, id))!;
      await speaking.speak(t, now);
      return scripted.seen;
    };
    for (const level of ['stranger', 'close'] as const) expect((await run(level))[0]!.tools).toEqual(['reply', 'ask_owner', 'propose', 'request_owner_action']);
    const seen = await run('all');
    expect(seen[0]!.tools).toEqual(expect.arrayContaining(['read_connected', 'mcp__notes__search']));
    expect(called).toEqual([[b, 'mcp__notes__search', { query: '회의' }]]);
    expect(seen[1]!.json).toContain('회의록: 다음 주');
  });

  it('지금 있는 곳은 전부 공유하는 사이에 대략만 말하고, 당부에 허락해야 주소를 읽으며, 말하지 않는 것에 있으면 읽지 않는다', async () => {
    const { b, id } = await errand();
    await turn(id, speaker(() => reply('지금 어디야?')));
    const run = async (level: 'close' | 'all', note: string, permitted: string[] = []) => {
      await e.t.db.update(contacts).set({ level, note }).where(eq(contacts.userId, b));
      const asked: string[] = [];
      // 당부 판정에는 허락한 항목의 번호를 돌려주고, 나머지 light 부름은 검사로 답한다.
      const scripted = scriptedRouter(() => reply('네'), (p) => {
        const i = permitted.length && p.includes('정확한 위치와 주소') ? /"items\\*":\[(.*?)\]/.exec(p) : null;
        return i ? JSON.stringify({ allowed: permitted.map((x) => JSON.parse(`[${i[1]!.replaceAll('\\', '')}]`).indexOf(x)) }) : blockedBy('갈게')(p);
      });
      const speaking = createSpeaker({
        db: e.t.db,
        redis: e.redis,
        router: scripted.router,
        log: () => {},
        connected: { providers: ['anthropic'], read: async () => [], where: async (_userId, precision) => (asked.push(precision), precision === 'area' ? '시험동' : '시험로 1') },
      });
      await speaking.speak((await beginTurn(deps, id))!, now);
      return { asked, said: scripted.seen[0]!.json };
    };
    expect((await run('close', '')).asked).toEqual([]);
    const all = await run('all', '');
    expect(all.asked).toEqual(['area']);
    expect(all.said).toContain('시험동 근처');
    expect(all.said).not.toContain('시험로 1');
    const allowed = await run('close', '지금 있는 주소는 말해도 돼', ['지금 있는 정확한 위치와 주소']);
    expect(allowed.asked).toEqual(['area', 'address']);
    expect(allowed.said).toContain('시험로 1');
    await e.t.db.insert(neverItems).values({ userId: b, text: '지금 위치' });
    expect((await run('all', '')).asked).toEqual([]);
  });

  it('이어 부탁한 용건은 요청자 쪽만 앞 용건에서 나눈 말을 읽는다', async () => {
    const { a, b, id } = await errand();
    await turn(id, speaker(() => reply('토요일 7시 어때?')));
    await e.t.db.update(peerErrands).set({ state: 'closed', closedReason: 'done' }).where(eq(peerErrands.id, id));
    const r = await openErrand(deps, { requesterId: a, responderId: b, quote: '그때로 하자고 해', followsErrandId: id });
    if (!r.ok) throw new Error(r.reason);
    const s = speaker(() => reply('네'));
    await turn(r.errandId, s);
    expect(s.seen[0]!.json).toContain('[내 말] 토요일 7시 어때?');
    await turn(r.errandId, s);
    expect(s.seen[1]!.json).not.toContain('토요일 7시 어때?');
  });

  it('역할과 차례에 따라 도구와 문맥이 다르다', async () => {
    const { b, id } = await errand();
    await e.t.db.insert(facts).values({ userId: b, text: '커피를 좋아해', category: 'hobby', minLevel: 'acquaintance' });
    const s = speaker((_p, n) => reply(n === 1 ? '저녁 되세요?' : '네'));
    await turn(id, s);
    expect(s.seen[0]!.tools).toEqual(['reply', 'ask_owner']);
    expect(s.seen[0]!.json).toContain('[주인의 부탁]');
    await turn(id, s);
    expect(s.seen[1]!.tools).toEqual(['reply', 'ask_owner', 'propose', 'request_owner_action']);
    expect(s.seen[1]!.system).toContain('커피를 좋아해');
    expect(s.seen[1]!.json).toContain('[상대 피클] 저녁 되세요?');
    expect(s.seen[1]!.json).not.toContain('[주인의 부탁]');
    expect((await e.t.db.select().from(peerMessages).where(eq(peerMessages.errandId, id))).length).toBe(2);
  });

  it('단계 밖의 것은 당부가 분명히 허락한 것만 들어간다(명세 21 §16.15)', async () => {
    const { b, id } = await errand();
    await e.t.db.update(contacts).set({ note: '병원 다니는 것은 말해도 돼' }).where(eq(contacts.userId, b));
    await e.t.db.insert(facts).values([
      { userId: b, text: '병원에 다녀', category: 'health', minLevel: 'all' },
      { userId: b, text: '빚이 있어', category: 'money', minLevel: 'all' },
    ]);
    const s = speaker(
      () => reply('네'),
      (prompt) => (prompt.includes('당부를 읽습니다') ? JSON.stringify({ allowed: [0] }) : JSON.stringify({ blocked: 'none' })),
    );
    await turn(id, s);
    s.seen.length = 0;
    await s.speaker.speak((await beginTurn(deps, id))!, now);
    expect(s.seen[0]!.system).toContain('병원에 다녀');
    expect(s.seen[0]!.system).not.toContain('빚이 있어');
  });

  it('연결에서 안 것은 「공개 범위에 따라」인 연결의 확인·분류된 기억만 단계대로 들어간다', async () => {
    const { b, id } = await errand();
    await e.t.db.update(contacts).set({ level: 'all' }).where(eq(contacts.userId, b));
    await e.t.db.insert(neverItems).values({ userId: b, text: '보라색 우산' });
    const connect = async (peerShare?: 'by_level', status: 'connected' | 'disconnecting' = 'connected') => {
      const [c] = await e.t.db
        .insert(connections)
        .values({ userId: b, provider: 'google', accountEmail: 'a@example.test', accountKey: crypto.randomUUID(), status, ...(peerShare ? { peerShare } : {}) })
        .returning({ id: connections.id });
      return c!.id;
    };
    const [never, open, closing] = [await connect(), await connect('by_level'), await connect('by_level', 'disconnecting')];
    let n = 0;
    const remember = async (text: string, over: Partial<typeof memories.$inferInsert> = {}) => {
      const [m] = await e.t.db
        .insert(memories)
        .values({ userId: b, kind: 'interest', source: 'gmail', text, textHash: `${b}-${n++}`, category: 'general', connectionId: open, confirmedAt: now, ...over })
        .returning({ id: memories.id });
      return m!.id;
    };
    await remember('열린 기억');
    await remember('기본 연결 기억', { connectionId: never });
    await remember('끊는 중 기억', { connectionId: closing });
    await remember('확인 전 기억', { confirmedAt: null });
    await remember('분류 없는 기억', { category: null });
    await remember('모르는 분류 기억', { category: 'secret' });
    await remember('연결 없는 기억', { connectionId: null });
    await remember('지운 기억', { deletedAt: now });
    await remember('지난 기억', { expiresAt: new Date(now.getTime() - 1) });
    await remember('보라색 우산 기억');
    const both = await remember('두 곳에서 본 기억');
    await e.t.db.insert(memorySources).values([{ memoryId: both, connectionId: open }, { memoryId: both, connectionId: never }]);

    const s = speaker(() => reply('되세요?'));
    // 첫 차례의 말하는 쪽은 요청자다. 기억의 주인이 말하는 차례로 넘긴다.
    await turn(id, s);
    s.seen.length = 0;
    await s.speaker.speak((await beginTurn(deps, id))!, now);
    const system = s.seen[0]!.system;
    expect(system).toContain('「열린 기억」');
    for (const hidden of ['기본 연결', '끊는 중', '확인 전', '분류 없는', '모르는 분류', '연결 없는', '지운', '지난', '보라색', '두 곳']) expect(system).not.toContain(hidden);

    // 건강·돈·관계처럼 좁은 분류는 가까운 사이에도 가지 않는다.
    await e.t.db.update(memories).set({ category: 'health' }).where(eq(memories.userId, b));
    await e.t.db.update(contacts).set({ level: 'close' }).where(eq(contacts.userId, b));
    s.seen.length = 0;
    await s.speaker.speak((await beginTurn(deps, id))!, now);
    expect(s.seen[0]!.system).not.toContain('열린 기억');
  });

  it('막히면 한 번 다시 만들고, 또 막히면 주인에게 묻는다', async () => {
    const { id } = await errand();
    const once = speaker((_p, n) => reply(n === 1 ? '갈게' : '되세요?'));
    const t = (await beginTurn(deps, id))!;
    expect(await once.speaker.speak(t, now)).toEqual({ kind: 'reply', text: '되세요?' });
    expect(once.seen[1]!.json).toContain('까닭: commit');

    const twice = speaker(() => reply('갈게'));
    expect(await twice.speaker.speak(t, now)).toEqual({ kind: 'ask_owner', question: BLOCKED_QUESTION });
    expect(twice.seen).toHaveLength(2);
  });

  it('도구를 안 쓰거나 호출이 실패하면 보내지 않는다', async () => {
    const { id } = await errand();
    const t = (await beginTurn(deps, id))!;
    expect(await speaker(() => textReply('안녕')).speaker.speak(t, now)).toEqual({ kind: 'failed' });
    expect(await speaker(() => new Error('down')).speaker.speak(t, now)).toEqual({ kind: 'failed' });
    expect(await speaker(() => reply('되세요?'), () => '검사 결과 아님').speaker.speak(t, now)).toEqual({ kind: 'failed' });
  });

  it('기본 줄은 말하는 사람의 화면 언어로 나가는 검사에 들어간다', async () => {
    const { a, id } = await errand();
    await e.t.db.update(users).set({ locale: 'en' }).where(eq(users.id, a));
    await addBuiltinNever(e.t.db, a);
    let checked = '';
    const s = speaker(() => reply('되세요?'), (prompt) => ((checked = prompt), JSON.stringify({ blocked: 'none' })));
    await turn(id, s);
    expect(checked).toContain('Values that must never be shared, such as card numbers, passwords and verification codes');
  });

  it('목록에 걸린 주인의 답은 넣지 않고 한 번 알린다', async () => {
    const { a, id } = await errand();
    await e.t.db.insert(neverItems).values({ userId: a, text: '병원' });
    const s = speaker((_p, n) => (n === 1 ? toolReply([{ id: 'q', name: 'ask_owner', input: { question: '언제 돼?' } }]) : reply('저녁 되세요?')));
    await turn(id, s);
    const [q] = await e.t.db.select().from(peerQuestions).where(eq(peerQuestions.errandId, id));
    expect(await answerQuestion(deps, a, q!.id, '병원 다녀와서')).toEqual({ result: 'ok' });
    const t = (await beginTurn(deps, id))!;
    await s.speaker.speak(t, now);
    await s.speaker.speak(t, now);
    expect(s.seen.at(-1)!.json).not.toContain('병원');
    expect(s.seen.at(-1)!.json).toContain('답하지 않았습니다');
    const notices = await e.t.db.select().from(messages).where(eq(messages.userId, a));
    expect(notices.map((m) => m.body)).toEqual([{ text: WITHHELD_NOTICE }]);
  });

  it('그 연락처에게 말하지 않기로 한 것은 문맥에서 빼고 발화 검사에 싣는다', async () => {
    const { a, b, id } = await errand();
    const [contact] = await e.t.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, a), eq(contacts.peerUserId, b)));
    await e.t.db.insert(neverItems).values({ userId: a, contactId: contact!.id, text: '보라색 우산' });
    await e.t.db.insert(facts).values({ userId: a, text: '보라색 우산을 샀어', category: 'general', minLevel: 'all' });
    let checked = '';
    const s = speaker(() => reply('되세요?'), (prompt) => ((checked = prompt), JSON.stringify({ blocked: 'none' })));
    await turn(id, s);
    expect(s.seen[0]!.system).not.toContain('보라색 우산');
    expect(checked).toContain('보라색 우산');
  });
});

