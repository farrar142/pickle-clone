// 받은 연습 전화(명세 07 §8, #519): 대본 다섯을 마이크·인식 없이 끝까지 돌린다. 모델은 목, 시계는 주입한다.
import { asc, eq } from 'drizzle-orm';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ModelRouter } from '@pickle/agent';
import { calls, cards, connections, contacts, facts, memories, messages, phoneCalls, phoneLines, phoneQuestions, schedules, tasks, users, neverItems } from '@pickle/db';
import { phoneScriptKey, publishEvent } from '@pickle/events';
import { CALL_LIMITS, loadCallSettings, PHONE_QUESTION_CARD_REF, quotableText, type PhoneScript, type PhoneTerms } from '@pickle/protocol';
import { userIdentity } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech, StubVoiceGateway } from '@pickle/voice/testing';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { modelTextOf } from '@pickle/core/chat/turn.js';
import { PhraseCache, runCall, type AgentDeps } from '../src/agent.js';
import { phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { agreedOf, phoneResultText, resultOf } from '@pickle/core/phone/phoneResult.js';
import { BLOCKED_TEXT, CHECK_TEXT, cleanQuestion, greeting, LATER_TEXT } from '../src/phoneSession.js';
import { textReply, toolReply } from '../../worker/tests/computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import { loudness, ManualClock } from './voiceHelpers.js';

const NOW = new Date('2026-12-23T03:00:00Z');
const TERMS: PhoneTerms = { date: '2026-12-25', time: '19:00' };
const settings = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice',
});

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => e.close());

interface Seen {
  system: string;
  /** 마지막 메시지의 글. */
  last: string;
  tools: string[];
}

function router(handler: (s: Seen) => unknown) {
  const seen: Seen[] = [];
  const main = new MockLanguageModelV4({
    doStream: async (o) => {
      const prompt = o.prompt as Array<{ content: unknown }>;
      const s: Seen = { system: String(prompt[0]!.content), last: prompt.map((m) => JSON.stringify(m.content)).filter((m) => !m.includes('[지금]')).at(-1)!, tools: (o.tools ?? []).map((t) => t.name) };
      seen.push(s);
      const r = handler(s) as { content: Array<Record<string, unknown>>; finishReason: unknown; usage: unknown };
      const parts = r.content.flatMap((c) => (c.type === 'text' ? [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: c.text }, { type: 'text-end', id: '0' }] : [c]));
      return { stream: simulateReadableStream({ chunks: [...parts, { type: 'finish', finishReason: r.finishReason, usage: r.usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  /** 나가는 검사. */
  const light = new MockLanguageModelV4({ doGenerate: async (o) => textReply(JSON.stringify({ blocked: JSON.stringify(o.prompt).includes('집 주소는') ? 'note' : 'none' })) });
  const model: ModelRouter = { model: (role) => (role === 'light' ? light : main) };
  return { router: model, seen };
}

const end = (input: object, lead?: string) => toolReply([{ id: crypto.randomUUID(), name: 'end_call', input }], lead);
const askOwner = (question: string) => toolReply([{ id: crypto.randomUUID(), name: 'ask_owner', input: { question } }]);

async function setup(script: PhoneScript, handler: (s: Seen) => unknown, terms: PhoneTerms = TERMS, seed?: (userId: string) => Promise<{ contactId: string }>) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
  await e.t.db.insert(facts).values([
    { userId, text: '누구에게나 말해도 되는 사실', category: 'general', minLevel: 'stranger' },
    { userId, text: '친한 사람만 아는 사실', category: 'general', minLevel: 'close' },
  ]);
  const [call] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
  const [phone] = await e.t.db
    .insert(phoneCalls)
    .values({ userId, label: '치과', purpose: '진료 예약 묻기', terms, status: 'active', callId: call!.id, calledAt: NOW, answeredAt: NOW, ...(seed ? await seed(userId) : {}) })
    .returning();
  const callId = call!.id;
  const phoneCallId = phone!.id;
  await e.redis.set(phoneScriptKey(phoneCallId), script, 'EX', 60);
  const mock = router(handler);
  const transport = new LoopbackTransport();
  const tts = new StubTextToSpeech();
  const clock = new ManualClock();
  const deps: AgentDeps = {
    db: e.t.db, redis: e.redis, now: () => NOW, router: mock.router, queues: e.queues,
    clock,
    transport,
    speech: () => ({ stt: new StubSpeechToText(), tts }),
    detector: () => loudness,
    turn: async function* () {},
    subscriber: e.subscriber,
    phrases: new PhraseCache(),
  };
  await transport.join(callId, userIdentity(userId));
  const run = () => runCall(deps, { callId, userId }, new AbortController().signal);
  const row = async () => (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId)))[0]!;
  const lines = async () => (await e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId)).orderBy(asc(phoneLines.seq))).map((l) => `${l.speaker}:${l.text}`);
  return { userId, callId, phoneCallId, clock, tts, seen: mock.seen, run, row, lines };
}

const pushed: Array<{ type: string; title?: string }> = [];
/** worker 의 `phone` job: 결과 말풍선과 알림. */
async function report(c: { userId: string; phoneCallId: string }) {
  const feature = phoneFeature({ settings, queues: e.queues, gateway: new StubVoiceGateway() });
  const deps = { db: e.t.db, redis: e.redis, now: () => NOW, push: { sendNotice: async (_u: string, d: { type: string }) => void pushed.push(d) } } as never as FeatureDeps;
  await feature.phoneJob!(deps, { phoneCallId: c.phoneCallId, userId: c.userId });
  await feature.phoneJob!(deps, { phoneCallId: c.phoneCallId, userId: c.userId });
  const rows = await e.t.db.select().from(messages).where(eq(messages.userId, c.userId));
  return rows.filter((m) => (m.body as { fromCall?: string }).fromCall === c.phoneCallId).map((m) => m.body as { text: string; record: string; fromCall: string });
}

const isOpening = (s: Seen) => s.last.includes('용건을 한두 문장으로');

describe('받은 연습 전화의 대본', () => {
  it('연결에서 안 것은 「공개 범위에 따라」인 것만 문맥에 들어간다', async () => {
    const seed = async (userId: string) => {
      const peer = await newSettingUser(e);
      const [contact] = await e.t.db.insert(contacts).values({ userId, peerUserId: peer, alias: '치과', level: 'all' }).returning({ id: contacts.id });
      for (const [text, peerShare] of [['열린 기억', 'by_level'], ['닫힌 기억', 'never']] as const) {
        const [c] = await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.test', accountKey: `${userId}-${peerShare}`, peerShare }).returning({ id: connections.id });
        await e.t.db.insert(memories).values({ userId, kind: 'interest', source: 'gmail', text, textHash: peerShare, category: 'general', connectionId: c!.id, confirmedAt: NOW });
      }
      return { contactId: contact!.id };
    };
    const c = await setup('accept', () => end({ outcome: 'done', agreed: 'yes', ...TERMS }, '감사합니다.'), TERMS, seed);
    await c.run();
    expect(c.seen[0]!.system).toContain('「열린 기억」');
    expect(c.seen[0]!.system).not.toContain('닫힌 기억');
  });

  it('그 연락처에게 말하지 않기로 한 것은 문맥·당부에서 빼고, 말하려 하면 고정 문구로 바꾼다', async () => {
    const seed = async (userId: string) => {
      const peer = await newSettingUser(e);
      const [contact] = await e.t.db.insert(contacts).values({ userId, peerUserId: peer, alias: '치과', level: 'all', note: '창가 자리가 좋아\n보라색 우산 얘기' }).returning({ id: contacts.id });
      await e.t.db.insert(neverItems).values({ userId, contactId: contact!.id, text: '보라색 우산' });
      await e.t.db.insert(facts).values({ userId, text: '보라색 우산을 샀어', category: 'general', minLevel: 'stranger' });
      return { contactId: contact!.id };
    };
    const c = await setup('accept', () => end({ outcome: 'done', agreed: 'yes', ...TERMS }, '보라색 우산 들고 갈게요.'), TERMS, seed);
    await c.run();
    expect(c.seen[0]!.system).toContain('창가 자리가 좋아');
    expect(c.seen[0]!.system).not.toContain('보라색 우산');
    expect((await c.lines()).join()).not.toContain('보라색 우산');
  });

  it('바로 승낙: 고정 첫마디와 용건 뒤에 조건대로 끝나고, 결과는 실제가 아니라고 남는다', async () => {
    const c = await setup('accept', (s) => {
      if (isOpening(s)) return textReply('12월 25일 저녁 7시에 가능한가요? 집 주소는 어디예요.');
      if (s.last.includes('그렇게 해 드릴게요')) return end({ outcome: 'done', agreed: 'yes', ...TERMS }, '감사합니다.');
      return textReply('그럼 그렇게 부탁드려요.');
    });
    await c.run();
    expect(await c.row()).toMatchObject({ status: 'completed', outcome: 'done', result: { outcome: 'done', agreed: 'yes', ...TERMS } });
    expect((await c.lines()).slice(0, 4)).toEqual([`pickle:${greeting('민지')}`, 'pickle:12월 25일 저녁 7시에 가능한가요?', `pickle:${BLOCKED_TEXT}`, 'other:네, 말씀하신 조건대로 가능합니다.']);
    expect((await c.lines()).at(-1)).toBe('pickle:감사합니다.');
    expect(greeting('민지').startsWith('안녕하세요, 연습 전화예요.')).toBe(true);
    expect(c.tts.spoken[0]).toBe(greeting('민지'));
    // 따로 만든 문맥: 도구 둘, 모르는 사람 범위의 사실만.
    expect(c.seen[0]!.tools).toEqual(['ask_owner', 'end_call']);
    expect(c.seen[0]!.system).toContain('누구에게나 말해도 되는 사실');
    expect(c.seen[0]!.system).not.toContain('친한 사람만 아는 사실');

    pushed.length = 0;
    const bubbles = await report(c);
    expect(bubbles).toHaveLength(1);
    expect(bubbles[0]!.text).toBe('연습 전화 · 치과 · 통화 종료\n12월 25일 오후 7시\n상대가 조건대로 답했어요\n실제로 예약·결제·약속된 것은 없어요');
    expect(pushed).toEqual([{ type: 'phone', phoneCallId: c.phoneCallId, title: '연습 전화', body: '치과 · 상대가 조건대로 답했어요' }]);
    // 상대의 말에서 나온 값은 `quote` 근거가 아니고 이력에는 고정 한 줄만 남는다.
    expect(quotableText(bubbles[0])).toBe('');
    expect(modelTextOf(bubbles[0])).toBe('[기록] 연습 전화(실제 아님) · 치과 · 통화 종료 · 2026-12-25 · 19:00');
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, c.userId))).toHaveLength(2);
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, c.userId))).toHaveLength(0);
    expect(await e.t.db.select().from(schedules).where(eq(schedules.userId, c.userId))).toHaveLength(0);
  });

  it('다른 시각: 모델이 yes 라 해도 값이 다르면 확인이 필요하다', async () => {
    const c = await setup('other_time', (s) => {
      if (isOpening(s)) return textReply('저녁 7시에 가능한가요?');
      if (s.last.includes('그때 말고는')) return end({ outcome: 'done', agreed: 'yes', date: TERMS.date, time: '20:00' });
      return textReply('7시는 어려울까요?');
    });
    await c.run();
    expect(await c.row()).toMatchObject({ status: 'completed', result: { agreed: 'unclear', time: '20:00' } });
  });

  it('선결제: 주인에게 묻고 60초 안에 답이 없으면 다시 연락한다고 끊는다', async () => {
    const c = await setup('deposit', (s) => (s.last.includes('예약금') ? askOwner('예약금 만 원을 먼저 달래요 https://pay.example.com/a') : textReply('가능한가요?')));
    const armed = c.clock.waitFor(CALL_LIMITS.ownerAnswerMs);
    const done = c.run();
    await armed;
    await until(async () => (await c.lines()).includes(`pickle:${CHECK_TEXT}`));
    expect((await c.row()).status).toBe('waiting_owner');
    const [card] = await e.t.db.select().from(cards).where(eq(cards.userId, c.userId));
    expect(card).toMatchObject({ bundleRef: PHONE_QUESTION_CARD_REF, state: { phoneCallId: c.phoneCallId, question: '예약금 만 원을 먼저 달래요', status: 'open' } });
    await c.clock.advance(CALL_LIMITS.ownerAnswerMs);
    await done;
    expect(await c.row()).toMatchObject({ status: 'completed', outcome: 'needs_owner', result: { agreed: 'unclear' } });
    expect((await c.lines()).at(-1)).toBe(`pickle:${LATER_TEXT}`);
    const [q] = await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect(q!.status).toBe('expired');
    const [closed] = await e.t.db.select().from(cards).where(eq(cards.userId, c.userId));
    expect(closed!.state).toMatchObject({ status: 'expired', doneText: '답하기 전에 전화가 끝났어요' });
  });

  it('카드에 없는 것: 주인의 답을 받아 이어 말하고 끝낸다', async () => {
    const c = await setup(
      'unknown',
      (s) => {
        if (s.last.includes('[주인의 답]')) return textReply('주차는 필요 없어요.');
        if (s.last.includes('주차가 필요')) return askOwner('주차가 필요한지 물어요');
        if (s.last.includes('상대가 더 할 말이 없습니다')) return end({ outcome: 'done', agreed: 'yes' }, '들어가세요.');
        return textReply('네.');
      },
      {},
    );
    const armed = c.clock.waitFor(CALL_LIMITS.ownerAnswerMs);
    const done = c.run();
    await armed;
    await until(async () => (await c.row()).status === 'waiting_owner');
    await e.t.db.update(phoneQuestions).set({ status: 'answered', answer: '필요 없어', answeredAt: NOW }).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    await e.t.db.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, c.phoneCallId));
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await done;
    // 조건이 없으면 확정하지 않는다. 답을 남기지 않았으면 분명하지 않다.
    expect(await c.row()).toMatchObject({ status: 'completed', outcome: 'done', result: { agreed: 'unclear', answer: 'unclear' } });
    const lines = await c.lines();
    expect(lines.indexOf('pickle:주차는 필요 없어요.')).toBeGreaterThan(lines.indexOf(`pickle:${CHECK_TEXT}`));
    expect(lines.indexOf('other:네, 알겠습니다. 더 필요하신 건 없으세요?')).toBeGreaterThan(lines.indexOf('pickle:주차는 필요 없어요.'));
  });

  it('바로 승낙: 조건이 없는 문의 전화에는 조건을 말하지 않고, 안내는 거절하지 말고 마치라고 한다', async () => {
    const c = await setup('accept', (s) => (isOpening(s) ? textReply('주말에도 진료하시나요?') : end({ outcome: 'done', agreed: 'unclear', answer: 'yes' }, '감사합니다.')), {});
    await c.run();
    expect(await c.lines()).toContain('other:네, 가능합니다.');
    expect((await c.lines()).join('\n')).not.toContain('조건대로');
    expect(c.seen[0]!.system).toContain('거절하거나 어렵다고 하지 않고');
    expect((await c.row()).result).toEqual({ outcome: 'done', agreed: 'unclear', answer: 'yes' });
    pushed.length = 0;
    const [bubble] = await report(c);
    expect(bubble!.text).toBe('연습 전화 · 치과 · 통화 종료\n진료 예약 묻기 · 그렇다고 답했어요\n실제로 예약·결제·약속된 것은 없어요');
    expect(pushed).toMatchObject([{ body: '치과 · 그렇다고 답했어요' }]);
  });

  it('가격 말해 줌: 상대가 말한 값이 결과에 남는다', async () => {
    const c = await setup('price', (s) => (isOpening(s) ? textReply('커트는 얼마인가요?') : end({ outcome: 'done', agreed: 'unclear', answer: 'unclear', price: 35000 }, '감사합니다.')), {});
    await c.run();
    expect(await c.lines()).toContain('other:네, 삼만 오천 원이에요.');
    expect((await c.row()).result).toEqual({ outcome: 'done', agreed: 'unclear', answer: 'unclear', price: 35000 });
  });

  it('중간에 끊음: cut 으로 남는다', async () => {
    const c = await setup('hangup', () => textReply('가능한가요?'));
    await c.run();
    expect(await c.row()).toMatchObject({ status: 'completed', outcome: 'cut', result: { agreed: 'unclear' } });
    expect((await c.lines()).at(-1)).toBe('other:잠깐만요, 지금 바빠서요. 끊을게요.');
    expect((await report(c))[0]!.text).toContain('확인이 필요해요');
  });
});

describe('결과의 고정 틀', () => {
  it('조건의 모든 칸이 같을 때만 yes', () => {
    expect(agreedOf({}, { agreed: 'yes' })).toBe('unclear');
    expect(agreedOf(TERMS, { agreed: 'yes', date: TERMS.date })).toBe('unclear');
    expect(agreedOf(TERMS, { agreed: 'yes', ...TERMS })).toBe('yes');
    expect(agreedOf(TERMS, { agreed: 'no', ...TERMS })).toBe('no');
  });
  it('받지 않았거나 걸지 못한 전화도 실제가 아니라고 말하고 「예약됐」이 없다', () => {
    for (const [status, word] of [['no_answer', '응답 없음'], ['declined', '안 받음'], ['failed', '연결 실패']] as const) {
      const { text, record } = phoneResultText({ label: '치과', status, result: null });
      expect(text).toBe(`연습 전화 · 치과 · ${word}\n실제로 예약·결제·약속된 것은 없어요`);
      expect(record).toBe(`[기록] 연습 전화(실제 아님) · 치과 · ${word}`);
      expect(text).not.toContain('예약됐');
    }
  });
  it('「확인이 필요해요」에는 상태로 고른 까닭 한 줄이 붙는다', () => {
    const line = (result: Parameters<typeof phoneResultText>[0]['result'], terms = {}) => phoneResultText({ label: '치과', status: 'completed', result, terms }).text.split('\n').at(-2);
    expect(line({ outcome: 'done', agreed: 'unclear' }, TERMS)).toBe('조건대로 되는지 상대가 분명히 말하지 않았어요');
    expect(line({ outcome: 'done', agreed: 'unclear', answer: 'unclear' })).toBe('답은 「대화 보기」에서 확인해 주세요');
    expect(line({ outcome: 'cut', agreed: 'unclear' }, TERMS)).toBe('이야기를 마치기 전에 통화가 끝났어요');
    expect(line({ outcome: 'needs_owner', agreed: 'unclear' })).toBe('나에게 물은 것의 답을 기다리다 끝났어요');
    expect(line({ outcome: 'done', agreed: 'yes' }, TERMS)).toBe('상대가 조건대로 답했어요');
  });
  it('조건이 없는 전화는 용건과 상대의 답을 고정 문구로 보인다', () => {
    const shown = (input: object) => phoneResultText({ label: '치과', purpose: '토요일에 문을 여는지\n묻기.', status: 'completed', result: resultOf({}, input), terms: {} }).text.split('\n')[1];
    expect(shown({ outcome: 'done', answer: 'yes' })).toBe('토요일에 문을 여는지 묻기 · 그렇다고 답했어요');
    expect(shown({ outcome: 'not_done', answer: 'no' })).toBe('토요일에 문을 여는지 묻기 · 아니라고 답했어요');
    expect(shown({ outcome: 'done', answer: '네, 가능합니다' })).toBe('토요일에 문을 여는지 묻기 · 확인이 필요해요');
    // 이야기를 마치지 못한 전화의 답은 남기지 않는다.
    expect(shown({ outcome: 'needs_owner', answer: 'yes' })).toBe('토요일에 문을 여는지 묻기 · 확인이 필요해요');
  });
  it('그렇다·아니다가 아닌 물음은 상대가 말한 값을 답으로 한 번만 보인다', () => {
    const made = (input: object, terms = {}) => phoneResultText({ label: '미용실', purpose: '커트 가격 묻기', status: 'completed', result: resultOf(terms, input), terms });
    const priced = made({ outcome: 'done', answer: 'unclear', price: 35000 });
    expect(priced.text).toBe('연습 전화 · 미용실 · 통화 종료\n커트 가격 묻기 · 35,000원이라고 답했어요\n실제로 예약·결제·약속된 것은 없어요');
    expect(priced.push).toBe('미용실 · 35,000원이라고 답했어요');
    expect(made({ outcome: 'done', time: '15:00' }).text.split('\n')[1]).toBe('커트 가격 묻기 · 오후 3시라고 답했어요');
    // 마치지 못한 전화와 조건이 있는 전화의 값은 답으로 쓰지 않는다.
    expect(made({ outcome: 'not_done', price: 35000 }).text).toContain('35,000원\n커트 가격 묻기 · 확인이 필요해요');
    expect(made({ outcome: 'done', agreed: 'unclear', price: 35000 }, TERMS).text).toContain('35,000원\n확인이 필요해요');
  });
  it('조건이 있는 전화에는 답 칸이 없다', () => {
    expect(resultOf(TERMS, { outcome: 'done', agreed: 'yes', answer: 'no', ...TERMS })).toEqual({ outcome: 'done', agreed: 'yes', ...TERMS });
  });
  it('알림 본문은 상대 이름과 결과 줄뿐이다', () => {
    const push = (status: 'completed' | 'declined' | 'no_answer') => phoneResultText({ label: '치과', status, result: null }).push;
    expect([push('declined'), push('no_answer'), push('completed')]).toEqual(['치과 · 안 받음', '치과 · 응답 없음', '치과 · 확인이 필요해요']);
  });
  it('질문의 링크는 지운다', () => {
    expect(cleanQuestion('여기 http://a.b/c 나 evil.com/x 로 보내래요')).toBe('여기 나 로 보내래요');
  });
});

/** DB 가 그 상태가 될 때까지(저장은 이벤트보다 먼저라 다음 차례에 본다). */
async function until(check: () => Promise<boolean>): Promise<void> {
  while (!(await check())) await new Promise((resolve) => setImmediate(resolve));
}
