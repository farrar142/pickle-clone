import { chargeUsage, usageSettings } from '@pickle/events';
/** 통화 차례: 잠금·허용 도구·확정 뒤 실행(명세 07 §6). */
import { eq } from 'drizzle-orm';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHANGE_MISSED_TEXT, type ModelRouter } from '@pickle/agent';
import { calls, permissionRequests, phoneCalls, pickles, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { runTask } from '../../worker/src/run/task.js';
import { UserLock } from '@pickle/core/base/userLock.js';
import { loadCallSettings } from '@pickle/protocol';
import { CALL_CARD_TEXT, phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { createTravelFeature } from '@pickle/core/travel/feature.js';
import { stubWeather } from '@pickle/core/travel/services.js';
import { CALL_ALLOWED_TOOLS } from '../src/tools.js';
import { BUSY_TEXT, BYE_TEXT, createCallTurn, GIVE_UP_TEXT, REFUSED_TEXT, STARTED_TEXT, STOPPED_TEXT, USAGE_BYE_TEXT, USAGE_PERIOD_BYE_TEXT, type CallTurnDeps, type CallTurnInput } from '../src/turn.js';
import { deferred, FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply } from '../../worker/tests/computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(() => e.close());

interface Seen {
  system: string;
  json: string;
  tools: string[];
}

/** 흘려 주는 목 모델: 답 하나를 조각으로 바꿔 낸다. */
function streaming(handler: (s: Seen) => unknown) {
  const seen: Seen[] = [];
  const main = new MockLanguageModelV4({
    doStream: async (o) => {
      const prompt = o.prompt as Array<{ content: unknown }>;
      const s: Seen = { system: String(prompt[0]!.content), json: JSON.stringify(prompt), tools: (o.tools ?? []).map((t) => t.name) };
      seen.push(s);
      const r = (await handler(s)) as { content: Array<Record<string, unknown>>; finishReason: unknown; usage: unknown };
      const parts = r.content.flatMap((c) => (c.type === 'text' ? [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: c.text }, { type: 'text-end', id: '0' }] : [c]));
      return { stream: simulateReadableStream({ chunks: [...parts, { type: 'finish', finishReason: r.finishReason, usage: r.usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  const router: ModelRouter = { model: () => main };
  return { router, seen };
}

async function caller(autonomy?: string) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  if (autonomy) await e.t.db.update(pickles).set({ autonomy }).where(eq(pickles.userId, userId));
  const [c] = await e.t.db.insert(calls).values({ userId, kind: 'user', status: 'active' }).returning({ id: calls.id });
  const callId = c!.id;
  const bubble = async (text: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text, voice: { callId } }, clientId: `call:${callId}:1` })).message.id;
  return { userId, callId, bubble };
}

const turnWith = (router: ModelRouter, over: Partial<CallTurnDeps> = {}) =>
  createCallTurn({ db: e.t.db, redis: e.redis, now: () => new Date(), router, queues: e.queues, prefix: e.prefix, computer: true, vault: false, ...over });

const input = (who: { userId: string; callId: string }, text: string, confirmed: Promise<string>, over: Partial<CallTurnInput> = {}): CallTurnInput => ({ userId: who.userId, callId: who.callId, text, confirmed, signal: new AbortController().signal, ...over });

const collect = async (chunks: AsyncIterable<string>) => {
  let said = '';
  for await (const c of chunks) said += c;
  return said;
};

const tasksOf = (userId: string) => e.t.db.select().from(tasks).where(eq(tasks.userId, userId));

describe('허용 도구', () => {
  it('모델에는 허용 목록 안의 도구만 주고, 통화라는 것을 알린다', async () => {
    const u = await caller();
    const m = streaming(() => textReply('네, 말씀하세요.'));
    expect(await collect(turnWith(m.router, { vault: true })(input(u, '네이버에서 맛집 찾아 줘', u.bubble('네이버에서 맛집 찾아 줘'))))).toBe('네, 말씀하세요.');
    expect(m.seen[0]!.tools).toContain('browser_open');
    expect(m.seen[0]!.tools.filter((t) => !CALL_ALLOWED_TOOLS.includes(t))).toEqual([]);
    expect(m.seen[0]!.system).toContain('지금은 통화다');
  });

  it('전화를 걸 수 없는 통화에서 전화 부탁이 작업 도구로 가면 작업 없이 못 한다고 말한다', async () => {
    const u = await caller();
    const m = streaming(() => ({ content: [{ type: 'tool-call', toolCallId: 'b', toolName: 'browser_open', input: JSON.stringify({ url: 'https://example.com' }) }], finishReason: { unified: 'tool-calls', raw: 'x' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }));
    const features = { list: [], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: m.router, queues: e.queues, push: {} as never, connect: undefined as never } };
    const said = await collect(turnWith(m.router, { features })(input(u, '치과에 전화해 줘', u.bubble('치과에 전화해 줘'))));
    expect(said).toBe('전화는 걸 수 없어요.');
    expect(await tasksOf(u.userId)).toEqual([]);
  });

  it('전화를 부탁하면 카드를 띄우고 고정 문구를 말하며, 말풍선에는 그것만 남기게 한다', async () => {
    const u = await caller();
    const settings = loadCallSettings({ CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://a.test', LIVEKIT_URL: 'ws://a.test', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's', VOICE_API_URL: 'http://a.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice' });
    const m = streaming(() => ({ content: [{ type: 'text', text: '알겠어요.' }, { type: 'tool-call', toolCallId: 'p', toolName: 'phone_call', input: JSON.stringify({ contact: '치과', purpose: '시간 묻기', quote: '전화해' }) }], finishReason: { unified: 'tool-calls', raw: 'x' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }));
    const features = { list: [phoneFeature({ settings, queues: e.queues })], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: m.router, queues: e.queues, push: {} as never, connect: undefined as never } };
    const kept: string[] = [];
    const said = await collect(turnWith(m.router, { features })(input(u, '치과에 전화해 줘', u.bubble('치과에 전화해 줘'), { keepOnly: (t) => void kept.push(t) })));
    expect({ said, kept }).toEqual({ said: `알겠어요.\n${CALL_CARD_TEXT}`, kept: [CALL_CARD_TEXT] });
    const [phone] = await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, u.userId));
    expect(phone).toMatchObject({ status: 'awaiting_approval', fromCallId: u.callId });
  });

  it('통화에서 날씨를 물으면 도구의 결과를 읽고 이어서 말한다', async () => {
    const u = await caller();
    const m = streaming((s) =>
      s.json.includes('출처: 시험용')
        ? textReply('지금 부산은 맑고 21도예요.')
        : { content: [{ type: 'tool-call', toolCallId: 'w', toolName: 'get_weather', input: JSON.stringify({ place: '부산' }) }], finishReason: { unified: 'tool-calls', raw: 'x' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
    );
    const features = { list: [createTravelFeature({ weather: stubWeather(), route: null, map: null })], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: m.router, queues: e.queues, push: {} as never, connect: undefined as never } };
    expect(await collect(turnWith(m.router, { features })(input(u, '부산 날씨 알려 줘', u.bubble('부산 날씨 알려 줘'))))).toBe('지금 부산은 맑고 21도예요.');
    expect(await tasksOf(u.userId)).toEqual([]);
  });

  it('통화에서 날씨와 컴퓨터 도구를 함께 부르면 날씨 결과도 작업에 넘긴다', async () => {
    const u = await caller();
    const use = (toolCallId: string, toolName: string, input: object) => ({ type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) });
    const m = streaming(() => ({ content: [use('w', 'get_weather', { place: '부산' }), use('b', 'browser_open', { url: 'https://example.com' })], finishReason: { unified: 'tool-calls', raw: 'x' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } }));
    const features = { list: [createTravelFeature({ weather: stubWeather(), route: null, map: null })], deps: { db: e.t.db, redis: e.redis, now: () => new Date(), router: m.router, queues: e.queues, push: {} as never, connect: undefined as never } };
    expect(await collect(turnWith(m.router, { features })(input(u, '부산 날씨 보고 기차표 알아봐 줘', u.bubble('부산 날씨 보고 기차표 알아봐 줘'))))).toBe(STARTED_TEXT);
    const [task] = await tasksOf(u.userId);
    const computer = new FakeComputer();
    const worker = scriptedRouter(() => textReply('알아봤어요.'));
    await runTask({ db: e.t.db, redis: e.redis, router: worker.router, computer }, task!.id);
    expect(JSON.stringify(worker.seen[0])).toContain('출처: 시험용');
  });

  it('도구 없이 카드를 올렸다는 말은 읽지 않고 한 번 다시 시키며, 그래도면 못 올렸다고 말한다', async () => {
    const u = await caller();
    const m = streaming(() => textReply('전화 카드를 올렸어요.'));
    expect(await collect(turnWith(m.router)(input(u, '치과에 전화해 줘', u.bubble('치과에 전화해 줘'))))).toBe('카드를 새로 올리지 못했어요. 필요하면 부탁을 다시 말해 주세요.');
    expect(m.seen).toHaveLength(2);
  });

  it('도구 없이 바꿨다는 말은 다시 시키지 않고 못 바꿨다는 말을 덧붙인다', async () => {
    const u = await caller();
    const m = streaming(() => textReply('알람을 껐어요.'));
    expect(await collect(turnWith(m.router)(input(u, '알람 꺼 줘', u.bubble('알람 꺼 줘'))))).toBe(`알람을 껐어요.\n${CHANGE_MISSED_TEXT}`);
    expect(m.seen).toHaveLength(1);
  });

  it('말한 「응」은 열린 허락 카드를 승인하지 않고, 목록 밖 도구를 불러도 실행하지 않는다', async () => {
    const u = await caller();
    const { taskId } = await seedTask(e, u.userId);
    const [asked] = await e.t.db
      .insert(permissionRequests)
      .values({ userId: u.userId, taskId, callId: 'p1', emoji: '🛒', title: '차 주문', rows: [], options: [{ id: 'a', label: '주문하기' }], holdUntil: new Date(Date.now() + 60_000) })
      .returning({ id: permissionRequests.id });
    const m = streaming(() => toolReply([{ id: 'x', name: 'approve_card', input: { requestId: asked!.id } }]));
    expect(await collect(turnWith(m.router)(input(u, '응 해 줘', u.bubble('응 해 줘'))))).toBe(REFUSED_TEXT);
    const [after] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, asked!.id));
    expect(after!.status).toBe('open');
  });

  it('긴 숫자는 모델에 넣기 전에 가린다', async () => {
    const u = await caller();
    const m = streaming(() => textReply('카드 번호는 화면에 적어 주세요.'));
    await collect(turnWith(m.router)(input(u, '카드는 4111 1111 1111 1111 이야', new Promise(() => {}))));
    expect(m.seen[0]!.json).not.toContain('4111 1111 1111 1111');
  });
});

describe('도구는 말이 확정된 뒤에', () => {
  it('확정되기 전에는 작업이 없고, 확정되면 통화를 적은 작업이 생긴다', async () => {
    const u = await caller();
    const asked = deferred();
    const m = streaming(() => {
      asked.resolve();
      return toolReply([SEARCH]);
    });
    const confirmed = deferred<string>();
    const said = collect(turnWith(m.router)(input(u, '서울 맛집 찾아 줘', confirmed.promise)));
    await asked.promise;
    expect(await tasksOf(u.userId)).toHaveLength(0);
    confirmed.resolve(await u.bubble('서울 맛집 찾아 줘'));
    expect(await said).toBe(STARTED_TEXT);
    expect((await tasksOf(u.userId)).map((t) => t.fromCallId)).toEqual([u.callId]);
  });

  it('버려진 말의 도구는 실행하지 않는다', async () => {
    const u = await caller();
    const m = streaming(() => toolReply([SEARCH]));
    expect(await collect(turnWith(m.router)(input(u, '서울 맛집 찾아 줘', Promise.reject(new Error('discarded')))))).toBe('');
    expect(await tasksOf(u.userId)).toHaveLength(0);
  });

  it('그만두라고 하면 이 통화의 작업과 아직 걸지 않은 전화를 거둔다', async () => {
    const u = await caller();
    const { taskId } = await seedTask(e, u.userId);
    await e.t.db.update(tasks).set({ fromCallId: u.callId }).where(eq(tasks.id, taskId));
    const [p] = await e.t.db.insert(phoneCalls).values({ userId: u.userId, fromCallId: u.callId, label: '미용실', purpose: '예약', status: 'awaiting_approval' }).returning({ id: phoneCalls.id });
    const m = streaming(() => toolReply([{ id: 's', name: 'stop_call_task', input: {} }]));
    expect(await collect(turnWith(m.router)(input(u, '그거 그만둬', u.bubble('그거 그만둬'))))).toBe(STOPPED_TEXT);
    // 시작 전에 거둔 작업은 거절된 카드로 닫힌다.
    expect((await tasksOf(u.userId))[0]!.status).toBe('succeeded');
    expect((await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, p!.id)))[0]!.status).toBe('cancelled');
  });
});

describe('사용자 잠금', () => {
  /** 기다림이 곧 시계를 당긴다. */
  function clock(onSleep: (waited: number) => Promise<void> = async () => {}) {
    let at = 0;
    return { now: () => new Date(at), sleep: async (ms: number) => onSleep((at += ms)) };
  }
  const holding = async (userId: string) => {
    const release = deferred();
    const held = deferred();
    const done = new UserLock(e.redis, { prefix: e.prefix }).run(userId, async () => {
      held.resolve();
      await release.promise;
    });
    await held.promise;
    return { release: () => (release.resolve(), done) };
  };

  it('채팅이 잠금을 쥐면 2초에 알리고, 풀리면 답한다', async () => {
    const u = await caller();
    const lock = await holding(u.userId);
    const waits: number[] = [];
    const time = clock(async (waited) => {
      waits.push(waited);
      if (waited === 3_000) await lock.release();
    });
    const m = streaming(() => textReply('네.'));
    expect(await collect(turnWith(m.router, time)(input(u, '여보세요', u.bubble('여보세요'))))).toBe(`${BUSY_TEXT}\n네.`);
    expect(waits[0]).toBe(500);
  });

  it('20초가 지나면 답을 접는다', async () => {
    const u = await caller();
    const lock = await holding(u.userId);
    const m = streaming(() => textReply('네.'));
    expect(await collect(turnWith(m.router, clock())(input(u, '여보세요', u.bubble('여보세요'))))).toBe(`${BUSY_TEXT}\n\n${GIVE_UP_TEXT}`);
    expect(m.seen).toHaveLength(0);
    await lock.release();
  });
});

describe('끊기', () => {
  it('끊자고 하면 답한 뒤에 끊으라고 알린다', async () => {
    const u = await caller();
    const m = streaming(() => toolReply([{ id: 'h', name: 'hang_up', input: {} }]));
    let hung = 0;
    expect(await collect(turnWith(m.router)(input(u, '끊어', u.bubble('끊어'), { hangUp: () => (hung += 1) })))).toBe(BYE_TEXT);
    expect(hung).toBe(1);
  });
});

describe('통화에서 시작한 작업', () => {
  it('자율 수준과 ask_irreversible 중 엄한 쪽을 프롬프트와 카드에 쓴다', async () => {
    const u = await caller('ask_when_needed');
    const { taskId } = await seedTask(e, u.userId);
    await e.t.db.update(tasks).set({ fromCallId: u.callId }).where(eq(tasks.id, taskId));
    const ask = { id: 'p', name: 'ask_permission', input: { emoji: '🛒', title: '차 주문', rows: [{ label: '상품', value: '차' }], options: [{ label: '주문하기' }, { label: '그만두기' }] } };
    const scripted = scriptedRouter(() => toolReply([ask]));
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer() }, taskId);
    expect(scripted.seen[0]!.system).toContain('(ask_irreversible)');
    expect(scripted.seen[0]!.system).not.toContain('(ask_when_needed)');
    const [row] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
    expect(row!.autonomy).toBe('ask_irreversible');
  });
});

describe('사용량 소진', () => {
  const limit = async (userId: string) => chargeUsage(e.t.db, e.redis, userId, usageSettings().dailyUnits);

  it('지금 답은 마치고 말한 뒤 끊는다. 이미 다 썼으면 모델을 부르지 않는다', async () => {
    const u = await caller();
    // 답하는 사이에 다 쓴다.
    const m = streaming(async () => {
      await limit(u.userId);
      return textReply('네, 말씀하세요.');
    });
    let hung = 0;
    const over = { hangUp: () => (hung += 1) };
    expect(await collect(turnWith(m.router)(input(u, '여보세요', u.bubble('여보세요'), over)))).toBe(`네, 말씀하세요.\n${USAGE_BYE_TEXT}`);
    expect(await collect(turnWith(m.router)(input(u, '또', u.bubble('또'), over)))).toBe(USAGE_BYE_TEXT);
    expect([hung, m.seen.length]).toEqual([2, 1]);
  });

  it('주 한도에 닿으면 기간 문구를 말한다', async () => {
    const u = await caller();
    const before = process.env.USAGE_WEEKLY_UNITS;
    process.env.USAGE_WEEKLY_UNITS = String(usageSettings().dailyUnits / 2);
    try {
      await chargeUsage(e.t.db, e.redis, u.userId, usageSettings().dailyUnits / 2);
      const m = streaming(async () => textReply('네'));
      expect(await collect(turnWith(m.router)(input(u, '여보세요', u.bubble('여보세요'), { hangUp: () => {} })))).toBe(USAGE_PERIOD_BYE_TEXT);
    } finally {
      if (before === undefined) delete process.env.USAGE_WEEKLY_UNITS;
      else process.env.USAGE_WEEKLY_UNITS = before;
    }
  });
});
