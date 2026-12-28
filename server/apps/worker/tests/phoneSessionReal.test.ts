// 실제 전화의 통화(명세 14 §7·§8): 발신, 첫 말, 확정, ARS, 질문. 회선은 시험이 답을 정하고 모델은 목, 시계는 주입한다.
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, cards, pendingActions, phoneBlocks, phoneCalls, phoneLines, phoneQuestions, phoneUsage, users } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import { loadPhoneSettings, type PhoneCallKind, type PhoneTerms } from '@pickle/protocol';
import type { DialRequest, DialResult, PhoneLine, RoomSession } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps } from '../src/voice/agent.js';
import { HELLO_CHECK_TEXT, IDENTITY_TEXT, REAL_CHECK_TEXT, REAL_LATER_TEXT, realGreeting, REFUSED_TEXT } from '../src/voice/realCall.js';
import type { PhoneSessionDeps } from '../src/voice/phoneSession.js';
import { BLOCKED_TEXT } from '../src/voice/text.js';
import { textReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';
import { OPENING, router, tool } from './realPhoneHelpers.js';
import { loudness, ManualClock, quiet, tone } from './voiceHelpers.js';

const NOW = new Date('2026-12-23T03:00:00Z');
const GREETING = realGreeting('민지');
const BOOK: PhoneTerms = { date: '2027-01-02', time: '15:00' };
const READ_BACK = '확인할게요. 1월 2일 토요일 오후 3시 예약 부탁드려요. 맞을까요?';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => e.close());

/** 시험이 `answer` 로 답할 때까지 울린다. 끊으면 끝난다. */
class RingingLine implements PhoneLine {
  readonly dialed: DialRequest[] = [];
  readonly digits: string[] = [];
  hungUp = 0;
  answer!: (result: DialResult) => void;
  private rang!: () => void;
  readonly ringing = new Promise<void>((resolve) => (this.rang = resolve));

  dial(call: DialRequest, signal: AbortSignal): Promise<DialResult> {
    this.dialed.push(call);
    return new Promise((resolve) => {
      this.answer = resolve;
      signal.addEventListener('abort', () => resolve({ kind: 'failed', reason: 'network' }), { once: true });
      this.rang();
    });
  }

  async hangup(): Promise<void> {
    this.hungUp += 1;
  }

  private dtmf!: () => void;
  readonly pressed = new Promise<void>((resolve) => (this.dtmf = resolve));

  async sendDtmf(digit: string): Promise<void> {
    this.digits.push(digit);
    this.dtmf();
  }
}

async function setup(o: { row?: Partial<typeof phoneCalls.$inferInsert>; model?: (last: string) => unknown; kind?: PhoneCallKind; terms?: PhoneTerms; reserved?: number } = {}) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
  const [call] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
  const callId = call!.id;
  const [phone] = await e.t.db
    .insert(phoneCalls)
    .values({ userId, practice: false, kind: o.kind ?? 'book', label: '치과', purpose: '진료 예약', terms: o.terms ?? BOOK, number: '0200000001', status: 'dialing', callId, calledAt: NOW, ...o.row })
    .returning();
  const phoneCallId = phone!.id;
  await e.t.db.insert(phoneUsage).values({ callId, phoneCallId, direction: 'outbound', periodStart: NOW, reservedMinutes: o.reserved ?? 5 });
  const line = new RingingLine();
  const transport = new LoopbackTransport();
  const stt = new StubSpeechToText();
  const tts = new StubTextToSpeech();
  const clock = new ManualClock();
  const mock = router(o.model ?? (() => textReply('네.')));
  const deps: AgentDeps & Pick<PhoneSessionDeps, 'guard'> = {
    db: e.t.db, redis: e.redis, now: () => new Date(NOW.getTime() + clock.now()), router: mock.router, queues: e.queues,
    clock,
    transport,
    speech: () => ({ stt, tts }),
    detector: () => loudness,
    turn: async function* () {},
    subscriber: e.subscriber,
    phrases: new PhraseCache(),
    sipLine: () => line,
    realPhone: { plan: loadPhoneSettings({}, false).phonePlan, numberHashKey: 'k' },
    guard: { check: async ({ text }) => (text.includes('집 주소') ? { ok: false, reason: 'note' } : { ok: true, text }) } as PhoneSessionDeps['guard'],
  };

  const read = async () => (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId)))[0]!;
  const said = async () => (await e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId)).orderBy(asc(phoneLines.seq))).map((l) => `${l.speaker}:${l.text}`);
  /** 그 줄이 적힐 때까지. */
  async function line_(text: string): Promise<void> {
    let found!: () => void;
    const done = new Promise<void>((resolve) => (found = resolve));
    const look = async () => void ((await said()).some((l) => l.endsWith(text)) && found());
    const off = await e.subscriber.subscribe(userId, (env) => void (env.type === 'phone.line' && look()));
    await look();
    await done;
    await off();
  }

  let peer: RoomSession;
  /** 받는다. */
  async function answer(): Promise<{ running: Promise<void> }> {
    const running = runCall(deps, { callId, userId }, new AbortController().signal);
    await line.ringing;
    peer = await transport.join(callId, 'sip-peer');
    // 받은 뒤 첫 말을 기다리기 시작해야 상대의 소리를 듣는다.
    const listening = clock.waitFor(1500);
    line.answer({ kind: 'answered', participantIdentity: 'sip-peer' });
    await listening;
    return { running };
  }
  /** 상대의 말 하나. */
  async function say(text: string): Promise<void> {
    stt.say(text);
    await peer.play((async function* () { yield tone(600); yield quiet(800); })(), new AbortController().signal);
  }
  /** `ms` 타이머가 걸리면 당긴다. 걸게 하는 일보다 먼저 부른다. */
  const elapse = (ms: number) => clock.waitFor(ms).then(() => clock.advance(ms));
  /** 첫 말 → 첫 문장까지. */
  async function greeted(first = '여보세요?'): Promise<{ running: Promise<void> }> {
    const { running } = await answer();
    await say(first);
    await line_(GREETING);
    return { running };
  }

  const leave = () => peer.leave();
  const usage = async () => (await e.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, callId)))[0]!;
  const run = () => runCall(deps, { callId, userId }, new AbortController().signal);
  const cancel = async () => {
    await e.t.db.update(phoneCalls).set({ status: 'cancelled' }).where(eq(phoneCalls.id, phoneCallId));
    await publishEvent(e.t.db, e.redis, userId, 'phone.changed', { phoneCallId, status: 'cancelled' });
  };
  return { userId, callId, phoneCallId, line, clock, tts, seen: mock.seen, read, said, waitLine: line_, answer, say, elapse, greeted, leave, usage, run, cancel };
}

describe('발신', () => {
  it('받기 전에는 말하지 않고, INVITE 를 `dialed_at` 뒤에 한 번만 보낸다', async () => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    expect(c.line.dialed).toEqual([expect.objectContaining({ number: '0200000001', room: c.callId, ringSeconds: 60, maxSeconds: 300 })]);
    expect(await c.read()).toMatchObject({ status: 'dialing', dialedAt: NOW, answeredAt: null });
    expect(await c.said()).toEqual([]);
    c.line.answer({ kind: 'no_answer' });
    await running;
    expect(await c.read()).toMatchObject({ status: 'no_answer', answeredAt: null, connectedSeconds: 0 });
  });

  it.each([
    [{ kind: 'declined' }, { status: 'declined' }],
    [{ kind: 'failed', reason: 'auth' }, { status: 'failed', outcome: null }],
    [{ kind: 'failed', reason: 'unknown_number' }, { status: 'failed', outcome: 'wrong_number' }],
  ] as const)('%o', async (result, expected) => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    c.line.answer(result);
    await running;
    expect(await c.read()).toMatchObject(expected);
    expect(await c.said()).toEqual([]);
  });

  it('참가자가 생기기 전에 끊어도 지운다', async () => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    await c.cancel();
    await running;
    expect(c.line.hungUp).toBeGreaterThan(0);
    expect(await c.read()).toMatchObject({ status: 'cancelled', answeredAt: null });
  });

  it.each([{ dialedAt: NOW }, { status: 'failed' as const }])('늦게 집은 작업은 걸지 않는다 %o', async (row) => {
    const c = await setup({ row });
    await c.run();
    expect(c.line.dialed).toEqual([]);
  });
});

describe('첫 말과 용건', () => {
  it('말이 없으면 용건 없이 끊는다', async () => {
    const c = await setup();
    const silent = c.elapse(8000);
    const checked = c.elapse(5000);
    const { running } = await c.answer();
    await c.clock.advance(1500);
    await Promise.all([silent, checked]);
    await running;
    expect(await c.said()).toEqual([`pickle:${GREETING}`, `pickle:${HELLO_CHECK_TEXT}`]);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'no_speech' });
  });

  it('용건은 첫 문장 뒤의 상대 말이 온 다음에만 나가고, 되읽은 뒤의 긍정으로 확정한다', async () => {
    const c = await setup({
      model: (last) => {
        if (last.includes('됩니다')) return tool('confirm_back', BOOK);
        if (last.includes('맞아요')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
        return textReply(OPENING);
      },
    });
    const { running } = await c.greeted();
    expect((await c.said()).filter((l) => l.startsWith('pickle:'))).toEqual([`pickle:${GREETING}`]);
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그때 됩니다');
    await c.waitLine(READ_BACK);
    await c.say('네 맞아요');
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'done', result: { outcome: 'done', agreed: 'yes', ...BOOK } });
  });

  it('보류의 「네」는 확정이 아니고, 범위 밖 값은 되읽지 않는다', async () => {
    const c = await setup({
      model: (last) => {
        if (last.includes('4시')) return tool('confirm_back', { date: '2027-01-02', time: '16:00' });
        if (last.includes('조건 밖')) return textReply('3시는 어려울까요?');
        if (last.includes('됩니다')) return tool('confirm_back', BOOK);
        if (last.includes('잠시만')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
        return textReply(OPENING);
      },
    });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('4시는 어때요');
    await c.waitLine('3시는 어려울까요?');
    expect((await c.said()).some((l) => l.includes('확인할게요'))).toBe(false);
    await c.say('그럼 됩니다');
    await c.waitLine(READ_BACK);
    await c.say('네, 잠시만요');
    // 「잠시만」은 모델에 보내지 않고 듣기만 한다.
    await c.waitLine('pickle:네');
    await c.say('잠시만 더요 그리고 끊을게요 감사합니다 안녕히 계세요 수고하세요');
    await c.leave();
    await running;
    expect((await c.read()).result).not.toMatchObject({ agreed: 'yes' });
  });

  it('본인 확인을 요구하면 답하지 않고 정해진 말 뒤 끊는다', async () => {
    const c = await setup({ model: (last) => (last.includes('생년월일') ? tool('end_call', { outcome: 'identity_required' }) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('본인 확인이 필요해서 생년월일을 말씀해 주시겠어요');
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${IDENTITY_TEXT}`);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'identity_required' });
  });

  it('검사에 막힌 말은 미리 만들지도 말하지도 않는다', async () => {
    const c = await setup({ model: () => textReply('집 주소 알려 드릴게요.') });
    const { running } = await c.greeted();
    await c.say('무슨 일이시죠 말씀해 보세요 제가 듣고 있습니다');
    await c.waitLine(BLOCKED_TEXT);
    expect(c.tts.spoken.join(' ')).not.toContain('집 주소');
    await c.leave();
    await running;
  });
});

describe('ARS·사서함·거절', () => {
  it('자동 안내는 번호를 누르고, 사람이 받으면 첫 문장부터 말한다', async () => {
    let checks = 0;
    const c = await setup({ model: () => (++checks === 1 ? tool('send_dtmf', { digit: '1' }) : tool('line_kind', { kind: 'human' })) });
    const { running } = await c.answer();
    await c.say('예약은 1번을 눌러 주세요');
    await c.line.pressed;
    await c.say('네 치과입니다');
    await c.waitLine(GREETING);
    expect(c.line.digits).toEqual(['1']);
    await c.leave();
    await running;
  });

  it('음성 사서함이면 아무 말 없이 끊는다', async () => {
    const c = await setup({ model: () => tool('line_kind', { kind: 'voicemail' }) });
    const { running } = await c.answer();
    await c.say('지금은 전화를 받을 수 없어 삐 소리 후 메시지를 남겨 주세요');
    await running;
    expect((await c.said()).filter((l) => l.startsWith('pickle:'))).toEqual([]);
    expect(await c.read()).toMatchObject({ outcome: 'voicemail' });
  });

  it('AI 전화를 원하지 않으면 끊고 번호를 차단한다', async () => {
    const c = await setup({ row: { numberHash: 'refused-hash' }, model: () => tool('end_call', { outcome: 'refused' }) });
    const { running } = await c.greeted();
    await c.say('이런 전화 다시는 하지 마세요');
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REFUSED_TEXT}`);
    expect(await c.read()).toMatchObject({ outcome: 'refused' });
    expect(await e.t.db.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, 'refused-hash'))).toHaveLength(1);
  });
});

describe('조건 밖 제안과 시간', () => {
  it('30초 안에 답이 없으면 다시 전화하겠다고 하고 끊되 질문 카드는 남긴다', async () => {
    const c = await setup({ model: (last) => (last.includes('5시') ? tool('ask_owner', { question: '5시는 어떠세요?', proposed: { time: '17:00' } }) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    const waited = c.elapse(30_000);
    await c.say('5시만 비어요');
    await c.waitLine(REAL_CHECK_TEXT);
    await waited;
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REAL_LATER_TEXT}`);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'needs_owner' });
    const [question] = await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect(question).toMatchObject({ status: 'open' });
    const [card] = await e.t.db.select({ bundle: cards.bundleRef, payload: pendingActions.payload, state: cards.state }).from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(eq(pendingActions.userId, c.userId));
    expect(card).toMatchObject({ bundle: 'phone-question-card@2', payload: { proposed: { date: '2027-01-02', time: '17:00' } } });
    expect(card!.state).toMatchObject({ agree: true, answerBy: new Date(question!.createdAt.getTime() + 30_000).toISOString() });
  });

  it('답을 기다리다 상대가 끊으면 질문 카드가 바로 늦은 답 상태가 된다', async () => {
    const c = await setup({ model: (last) => (last.includes('5시') ? tool('ask_owner', { question: '5시는 어떠세요?' }) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('5시만 비어요');
    await c.waitLine(REAL_CHECK_TEXT);
    c.leave();
    await running;
    const state = async () => (await e.t.db.select({ state: cards.state }).from(cards).innerJoin(pendingActions, eq(cards.actionId, pendingActions.id)).where(eq(pendingActions.userId, c.userId)))[0]!.state as { name: string; status: string; answerBy: string };
    const card = await state();
    expect(card).toMatchObject({ name: '치과', status: 'open' });
    const [question] = await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect(Date.parse(card.answerBy)).toBeLessThan(question!.createdAt.getTime() + 30_000);
    expect(await c.read()).toMatchObject({ status: 'completed' });
  });

  it('잡은 분이 끝나기 전에 끊고 분을 정산한다', async () => {
    const c = await setup({ reserved: 1, model: () => textReply(OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.clock.advance(50_000);
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'cut', connectedSeconds: 50 });
    expect(await c.usage()).toMatchObject({ billedMinutes: 1 });
  });
});
