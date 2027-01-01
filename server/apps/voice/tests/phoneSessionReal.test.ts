// 실제 전화의 통화(명세 14 §7·§8): 발신, 첫 말, 확정, ARS, 질문. 회선은 시험이 답을 정하고 모델은 목, 시계는 주입한다.
import { UNSPOKEN } from '../src/spokenLanguage.js';
import { FakeSecretVault } from '@pickle/vault/testing';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { calls, cards, messages, neverItems, pendingActions, phoneBlocks, phoneCalls, phoneLines, phoneQuestions, phoneUsage, users, vaultItems, vaultKeys, vaultOneTime, contacts } from '@pickle/db';
import { phoneAnsweringKey, phoneNumberHash, publishEvent, saveMyPhoneNumber } from '@pickle/events';
import { createModelRouter, loadLlmConfig, type ModelRouter, withoutUsage } from '@pickle/agent';
import { DEV_LLM_API_KEY, startDevLlm } from '../../api/src/dev/devLlm.js';
import { loadPhoneSettings, realPhoneResultText, type PhoneCallKind, type PhoneResult, type PhoneTerms } from '@pickle/protocol';
import type { DialRequest, DialResult, PhoneLine, RoomSession } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps } from '../src/agent.js';
import { GO_ON_TEXT, HELLO_CHECK_TEXT, HOLD_TEXT, IDENTITY_TEXT, QUESTION_LIMIT_TEXT, REAL_BYE_TEXT, REAL_CHECK_TEXT, REAL_LATER_TEXT, REAL_WAIT_TEXT, realGreeting, NO_BOOKING_YET_TEXT, REFUSED_TEXT, SAY_AGAIN_TEXT, SORRY_TEXT, TIME_UP_TEXT } from '../src/realCall.js';
import type { PhoneSessionDeps } from '../src/phoneSession.js';
import { realResultMessage } from '@pickle/core/phone/realPhoneResult.js';
import { BLOCKED_TEXT } from '../src/text.js';
import { FallbackTextToSpeech } from '../src/tts.js';
import { textReply, toolReply } from '../../worker/tests/computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import type { Locale } from '@pickle/protocol';
import { aside, OPENING, router, streamedSay, tool } from '../../worker/tests/realPhoneHelpers.js';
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

/** 모델에게 지금 들리는 것이 무엇인지 묻는 차례. */
const isCheck = (last: string) => last.includes('line_kind 를 부릅니다');
const human = () => tool('line_kind', { kind: 'human' });
const ars = (digit: string) => toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'ars' } }, { id: 'd', name: 'send_dtmf', input: { digit } }]);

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

async function setup(o: { row?: Partial<typeof phoneCalls.$inferInsert>; model?: (last: string) => unknown; kind?: PhoneCallKind; terms?: PhoneTerms; reserved?: number; opening?: string; prepared?: boolean; tts?: StubTextToSpeech; router?: ModelRouter; delay?: () => Promise<void>; check?: (text: string) => Promise<void>; blocks?: (text: string) => boolean; never?: string; contact?: { note: string; never: string }; checked?: Array<{ never: string[]; note?: string }>; secrets?: FakeSecretVault; locale?: Locale } = {}) {
  const userId = await newSettingUser(e);
  if (o.never) await e.t.db.insert(neverItems).values({ userId, text: o.never });
  await e.t.db.update(users).set({ name: '민지', ...(o.locale ? { locale: o.locale } : {}) }).where(eq(users.id, userId));
  const [call] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
  const callId = call!.id;
  let contactId: string | undefined;
  if (o.contact) {
    const peerUserId = await newSettingUser(e);
    const [c] = await e.t.db.insert(contacts).values({ userId, peerUserId, alias: '치과', note: o.contact.note }).returning({ id: contacts.id });
    await e.t.db.insert(neverItems).values({ userId, contactId: (contactId = c!.id), text: o.contact.never });
  }
  const [phone] = await e.t.db
    .insert(phoneCalls)
    .values({ userId, practice: false, kind: o.kind ?? 'book', label: '치과', purpose: '진료 잡기', terms: o.terms ?? BOOK, number: '0200000001', status: 'dialing', callId, calledAt: NOW, ...(contactId ? { contactId } : {}), ...o.row })
    .returning();
  const phoneCallId = phone!.id;
  await e.t.db.insert(phoneUsage).values({ callId, phoneCallId, direction: 'outbound', periodStart: NOW, reservedMinutes: o.reserved ?? 5 });
  const line = new RingingLine();
  const transport = new LoopbackTransport();
  const stt = new StubSpeechToText();
  const tts = o.tts ?? new StubTextToSpeech();
  const clock = new ManualClock();
  const mock = router(o.model ?? (() => textReply('네.')), o.opening, { delay: o.delay });
  const deps: AgentDeps & Pick<PhoneSessionDeps, 'guard'> = {
    db: e.t.db, redis: e.redis, now: () => new Date(NOW.getTime() + clock.now()), router: o.router ?? mock.router, queues: e.queues,
    clock,
    transport,
    speech: () => ({ stt, tts }),
    detector: () => loudness,
    turn: async function* () {},
    subscriber: e.subscriber,
    phrases: new PhraseCache(),
    sipLine: () => line,
    ...(o.secrets ? { secrets: o.secrets } : {}),
    realPhone: { plan: loadPhoneSettings({}, false).phonePlan, numberHashKey: 'k' },
    guard: {
      check: async ({ text, never, note }) => {
        o.checked?.push({ never, note });
        await o.check?.(text);
        return text.includes('집 주소') || o.blocks?.(text) ? { ok: false, reason: 'note' } : { ok: true, text };
      },
    } as PhoneSessionDeps['guard'],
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
    // 미리 만들기의 마지막 말까지 끝난 뒤에 받는다.
    if (o.prepared) while (!tts.spoken.includes(TIME_UP_TEXT)) await new Promise((resolve) => setImmediate(resolve));
    peer = await transport.join(callId, 'sip-peer');
    // 받은 뒤 첫 말을 기다리기 시작해야 상대의 소리를 듣는다.
    const listening = clock.waitFor(1500);
    line.answer({ kind: 'answered', participantIdentity: 'sip-peer' });
    await listening;
    return { running };
  }
  /** 상대의 말 하나. */
  async function say(text: string, ms = 600): Promise<void> {
    stt.say(text);
    await peer.play((async function* () { yield tone(ms); yield quiet(800); })(), new AbortController().signal);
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
  const join = async () => (peer = await transport.join(callId, 'sip-peer'));
  return { deps, join, userId, callId, phoneCallId, line, clock, stt, tts, seen: mock.seen, read, said, waitLine: line_, answer, say, elapse, greeted, leave, usage, run, cancel };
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
    [{ kind: 'declined' }, { status: 'declined', outcome: null }],
    [{ kind: 'declined', busy: true }, { status: 'declined', outcome: 'busy' }],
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
    await c.waitLine(`pickle:${HOLD_TEXT}`);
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
    const c = await setup({ opening: '집 주소 알려 드릴게요.', model: (last) => (isCheck(last) ? tool('line_kind', { kind: 'human' }) : textReply('집 주소 알려 드릴게요.')) });
    const { running } = await c.greeted();
    // 미리 만들 때는 검사를 지난 글만 합성한다. 답하는 차례에는 검사와 합성이 겹쳐 합성될 수 있지만 틀지 않는다.
    expect(c.tts.spoken.join(' ')).not.toContain('집 주소');
    await c.say('무슨 일이시죠 말씀해 보세요 제가 듣고 있습니다');
    await c.waitLine(BLOCKED_TEXT);
    expect((await c.said()).join(' ')).not.toContain('집 주소');
    await c.leave();
    await running;
  });
});

describe('모델이 답하는 차례', () => {
  it('답이 다 나오기 전에 첫 문장이 나간다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const c = await setup({ model: (last) => (isCheck(last) ? human() : last.includes('주차') ? streamedSay(['{"text": "차는 안 가져가요. ', '걸어서 갈게요."}'], gate) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('주차는 하시나요');
    await c.waitLine('차는 안 가져가요.');
    expect(c.tts.spoken).not.toContain('걸어서 갈게요.');
    release();
    await c.waitLine('걸어서 갈게요.');
    await c.leave();
    await running;
  });

  const address = '집 주소는 역삼동이에요.';
  it.each([
    ['다른 문장이 남으면 막힌 문장만 뺀다', '그날은 안 돼요', `알겠습니다. ${address} 감사합니다.`, ['알겠습니다.', '감사합니다.']],
    ['물음에 답이 남지 않으면 고정 문구를 말한다', '주소가 어디세요?', `네. ${address}`, ['네.', BLOCKED_TEXT]],
    ['물음이어도 답하는 문장이 남으면 고정 문구가 없다', '몇 분이세요?', `두 명이에요. ${address}`, ['두 명이에요.']],
    ['남는 문장이 없으면 고정 문구를 말한다', '그날은 안 돼요', address, [BLOCKED_TEXT]],
  ])('%s', async (_name, heard, reply, expected) => {
    const c = await setup({ model: (last) => (isCheck(last) ? human() : last.includes(heard) ? textReply(reply) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say(heard);
    await c.waitLine(expected.at(-1)!);
    const after = (await c.said()).join('\n').split(`other:${heard}\n`)[1]!;
    expect(after.split('\n')).toEqual(expected.map((t) => `pickle:${t}`));
    await c.leave();
    await running;
  });
});

describe('서버 문장의 검사', () => {
  it.each([
    ['값이 날짜·시각뿐', BOOK, []],
    ['이름이 섞임', { ...BOOK, name: '김민지' }, ['1월 2일 토요일 오후 3시, 김민지 이름으로 가능할까요?', '확인할게요. 1월 2일 토요일 오후 3시, 김민지 이름으로 예약 부탁드려요. 맞을까요?']],
    ['품목이 섞임', { ...BOOK, items: '커트만' }, ['1월 2일 토요일 오후 3시, 커트만 가능할까요?', '확인할게요. 1월 2일 토요일 오후 3시, 커트만 예약 부탁드려요. 맞을까요?']],
  ])('%s: 자유 글이 섞인 문장만 모델 검사를 부른다', async (_name, terms, named) => {
    const checked: string[] = [];
    const c = await setup({ prepared: true, terms, row: { purpose: '진료 예약' }, check: async (text) => void checked.push(text) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine('가능할까요?');
    await c.leave();
    await running;
    expect(checked.sort()).toEqual(['진료 예약 부탁드려요.', ...named].sort());
    expect(c.tts.spoken).toEqual(expect.arrayContaining([REAL_CHECK_TEXT, HOLD_TEXT]));
  });

  it('서버 문장도 말하지 않기로 한 것은 규칙 검사에 걸린다', async () => {
    const c = await setup({ prepared: true, never: '잠시만 더' });
    const { running } = await c.greeted();
    await c.leave();
    await running;
    expect(c.tts.spoken).not.toContain(REAL_WAIT_TEXT);
  });
});

describe('연락처에게 말하지 않는 것', () => {
  it('그 연락처의 줄과 당부를 발화 검사에 싣는다', async () => {
    const checked: Array<{ never: string[]; note?: string }> = [];
    const c = await setup({ prepared: true, terms: BOOK, row: { purpose: '진료 예약' }, contact: { note: '이사 얘기는 말하지 마', never: '보라색 우산' }, checked });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine('가능할까요?');
    await c.leave();
    await running;
    expect(checked[0]).toMatchObject({ note: '이사 얘기는 말하지 마' });
    expect(checked[0]!.never).toContain('보라색 우산');
  });
});

describe('ARS·사서함·거절', () => {
  it('자동 안내는 번호를 누르고, 사람이 받으면 첫 문장부터 말한다', async () => {
    let checks = 0;
    const c = await setup({ model: () => (++checks === 1 ? ars('1') : human()) });
    const { running } = await c.answer();
    await c.say('예약은 1번을 눌러 주세요');
    await c.line.pressed;
    await c.say('네 치과입니다');
    await c.waitLine(GREETING);
    expect(c.line.digits).toEqual(['1']);
    await c.leave();
    await running;
    // 누른 번호는 대화 기록에 한 줄로 남는다.
    expect(await c.said()).toContain('pickle:(1번 누름)');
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

  it('정해 둔 본인 전화에서 그만 걸라고 하면 번호를 차단하지 않고 예약을 끌지 대화에서 묻는다', async () => {
    const c = await setup({ row: { numberHash: 'wake-hash', kind: 'tell', terms: { wake: true } }, terms: { wake: true } });
    const { running } = await c.answer();
    await c.say('이런 전화 다시는 하지 마세요');
    await running;
    expect(await c.said()).not.toContain(`pickle:${REFUSED_TEXT}`);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'done' });
    expect(await e.t.db.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, 'wake-hash'))).toHaveLength(0);
    const chat = await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, c.userId));
    expect(chat.map((m) => (m.body as { text?: string }).text)).toContain('전화를 그만 걸라고 하셔서 끊었어요. 예약해 둔 전화를 끌까요?');
  });
});

describe('통화 언어', () => {
  it('영어 사용자의 국내 전화는 한국어로 듣고 말하고, 기록은 영어로 보인다', async () => {
    const c = await setup({ locale: 'en', prepared: true });
    const { running } = await c.greeted();
    await c.leave();
    await running;
    expect(c.stt.opened).toEqual(['ko']);
    expect(c.tts.spoken).toContain(GREETING);
    const lines = await e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, c.phoneCallId)).orderBy(asc(phoneLines.seq));
    expect(lines.find((l) => l.text === GREETING)?.shown).toBe(`[English] ${GREETING}`);
  });

  it('영어로 말해 달라고 한 전화는 영어로 듣고 말하고, 기록은 한국어 사용자의 말로 보인다', async () => {
    const terms: PhoneTerms = { ...BOOK, language: 'en' };
    const c = await setup({ terms });
    const { running } = await c.answer();
    await c.say('Hello?');
    await c.waitLine(GREETING);
    await c.leave();
    await running;
    expect(c.stt.opened).toEqual(['en']);
    expect(c.tts.spoken).toContain(`[English] ${GREETING}`);
    const heard = (await e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, c.phoneCallId))).find((l) => l.speaker === 'other');
    expect(heard).toMatchObject({ text: 'Hello?', shown: '[한국어] Hello?' });
  });
});

describe('정해 둔 본인 전화', () => {
  it('아무 말도 듣지 못하면 받은 것으로 적지 않는다', async () => {
    const c = await setup({ row: { kind: 'tell', terms: { wake: true } }, terms: { wake: true } });
    // 다음 기다림은 시계를 당기기 전에 걸어 둔다.
    const twice = c.clock.waitFor(5000).then(() => {
      const again = c.elapse(5000);
      return Promise.all([c.clock.advance(5000), again]);
    });
    const { running } = await c.answer();
    await c.clock.advance(1500);
    await twice;
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'voicemail' });
  });
});

describe('가게가 흔히 묻는 것', () => {
  it.each([
    ['성함은요?', '민지 이름으로 부탁드려요.'],
    ['예약자분 성함이요?', '민지 이름으로 부탁드려요.'],
    ['어느 분 이름으로 할까요?', '민지 이름으로 부탁드려요.'],
    ['몇 분이세요?', '2명이에요.'],
    ['며칠이요?', '1월 2일 토요일이에요.'],
    ['몇 시에 오세요?', '오후 3시예요.'],
  ])('「%s」 는 모델도 주인도 기다리지 않고 카드의 값으로 답한다', async (heard, answer) => {
    const c = await setup({ prepared: true, terms: { ...BOOK, people: 2 }, model: () => tool('ask_owner', { question: '뭐라고 할까요?' }) });
    const { running } = await c.greeted();
    await c.say('여보세요');
    await c.waitLine(OPENING);
    await c.say(heard);
    await c.waitLine(answer);
    expect(c.seen).toHaveLength(0);
    await c.leave();
    await running;
  });

  // 이름이 빈 옛 카드에 모델이 계정 이름을 붙여 확정하려 하거나, 조건 밖 값을 되풀이해도 조용히 있지 않는다.
  it.each([
    ['계정 이름을 붙인', { date: '2027-01-02', time: '15:00', name: '민지' }],
    ['조건 밖의', { date: '2027-01-02', time: '18:00' }],
  ])('%s 확정 뒤에도 카드의 값을 되읽는다', async (_, values) => {
    const c = await setup({ prepared: true, model: () => tool('confirm_back', values) });
    const { running } = await c.greeted();
    await c.say('여보세요');
    await c.waitLine(OPENING);
    await c.say('그렇게 잡아 드리면 되겠네요');
    await c.waitLine(READ_BACK);
    await c.leave();
    await running;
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
    expect((await c.said()).slice(-2)).toEqual([`pickle:${REAL_LATER_TEXT}`, `pickle:${NO_BOOKING_YET_TEXT}`]);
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
    const c = await setup({ reserved: 1, opening: '예약하려고 전화드렸어요.' });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine('예약하려고 전화드렸어요.');
    // 기다려 달라고 한 상대에게는 재촉하지 않아 통화가 시한까지 간다.
    await c.say('잠시만요');
    await c.waitLine(HOLD_TEXT);
    await c.clock.advance(50_000);
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${TIME_UP_TEXT}`);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'cut', connectedSeconds: 50 });
    expect(await c.usage()).toMatchObject({ billedMinutes: 1 });
  });
});

/** 첫 문장이 두 번째로 나갈 때까지 기다린다. */
async function greetedTwice(c: { said: () => Promise<string[]> }): Promise<void> {
  while ((await c.said()).filter((l) => l === `pickle:${GREETING}`).length < 2) await new Promise((resolve) => setImmediate(resolve));
}

describe('짧은 인사와 그 밖의 말', () => {
  it.each(['네, 바른치과입니다', '감사합니다 치과입니다. 말씀하세요'])('「%s」 에는 모델을 부르지 않고 미리 만든 용건을 튼다', async (first) => {
    const c = await setup({ prepared: true });
    const { running } = await c.greeted();
    await c.say(first);
    await c.waitLine(OPENING);
    expect(c.seen).toEqual([]);
    await c.leave();
    await running;
  });

  // 받아쓰기가 「말씀하세요」를 엉뚱하게 받아 적은 실제 순서. 스테이징과 같은 가짜 모델 서버가 line_kind 를 답한다.
  it('가짜 모델 서버는 상대의 말 뒤에 붙은 차례 지시를 읽고, 통화를 확정까지 잇는다', () => withoutUsage('phone_call', async () => {
    const llm = await startDevLlm({ port: 0, shopUrl: 'http://shop.invalid', otherShopUrl: 'http://shop.invalid' });
    const c = await setup({ router: createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url, DEV_LLM_ALLOW: '1' })) });
    const { running } = await c.greeted('네, 가시아 시크가 있습니다.');
    await c.say('네, 마오슴 하세요.');
    const outcome = await Promise.race([c.waitLine('가능할까요?').then(() => 'purpose'), c.clock.waitFor(5000).then(() => 'waiting for silence')]);
    expect(outcome).toBe('purpose');
    await c.say('네, 예약 가능합니다.');
    await c.waitLine('맞을까요?');
    await c.say('네, 맞아요.');
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', result: expect.objectContaining({ agreed: 'yes' }) });
    await llm.close();
  }));

  it.each(['저희는 그런 전화 안 받는 곳입니다', '지금은 곤란한 상황입니다', '오늘은 쉬는 날이에요'])('「%s」 는 사람인지 정하지 못하면 되묻고, 그래도 말이 없으면 용건 없이 끊는다', async (heard) => {
    const c = await setup({ prepared: true });
    const { running } = await c.greeted();
    const waited = c.elapse(5000);
    const log = vi.spyOn(console, 'warn');
    await c.say(heard);
    await waited;
    await running;
    expect(await c.said()).toContain(`pickle:${SAY_AGAIN_TEXT}`);
    expect((await c.said()).some((l) => l.endsWith(OPENING))).toBe(false);
    expect(c.seen).toHaveLength(1);
    expect(await c.read()).toMatchObject({ outcome: 'cut' });
    // 끊은 이유 한 줄. 오간 말·번호·이름은 없다.
    expect(log.mock.calls).toContainEqual([JSON.stringify({ event: 'voice_phone_hangup', phoneCallId: c.phoneCallId, reason: 'line_unknown' })]);
    log.mockRestore();
  });

  it.each(['몇 분이세요?', '네 가능합니다', '그럼요'])('「%s」 처럼 또렷한 물음·대답은 모델이 종류를 못 정해도 되묻지 않고 용건을 잇는다', async (heard) => {
    const c = await setup({ prepared: true, model: (last) => (isCheck(last) ? tool('say', { text: '2명이에요.' }) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say(heard);
    await Promise.race([c.waitLine(OPENING), c.waitLine(SAY_AGAIN_TEXT)]);
    expect(await c.said()).not.toContain(`pickle:${SAY_AGAIN_TEXT}`);
    await c.leave();
    await running;
  });

  it.each([
    ['네 일요일에도 열어요 오전 11시부터예요', GO_ON_TEXT],
    ['네 주차장은 건물 뒤에 있어요', GO_ON_TEXT],
  ])('「%s」 부터 모델이 말을 못 만들면 정해진 말 뒤에 용건을 다시 묻고, 그래도 그러면 다시 연락하겠다고 하고 끊는다', async (heard, first) => {
    const c = await setup({ prepared: true, terms: { date: '2027-01-02', timeTo: '17:00', items: '장미 20송이' }, model: () => textReply('') });
    const { running } = await c.greeted();
    await c.say('여보세요');
    await c.waitLine(OPENING);
    await c.say(heard);
    await c.waitLine(first);
    await c.say('네 맞아요');
    await c.waitLine('장미 20송이 가능할까요?');
    await c.say('네 맞아요');
    await running;
    const said = (await c.said()).filter((l) => l.startsWith('pickle:')).map((l) => l.slice('pickle:'.length));
    const after = said.slice(said.indexOf(first));
    expect(after.slice(0, 4)).toEqual([first, expect.stringMatching(/^다시 여쭐게요\. .*장미 20송이 가능할까요\?$/), REAL_LATER_TEXT, NO_BOOKING_YET_TEXT]);
    expect(said).not.toContain(SAY_AGAIN_TEXT);
  });

  it('되물은 뒤 사람의 말로 정해지면 용건을 잇는다', async () => {
    let checks = 0;
    const c = await setup({ prepared: true, model: (last) => (isCheck(last) ? (++checks === 2 ? human() : textReply('')) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네 마오슴 하세요');
    await c.waitLine(SAY_AGAIN_TEXT);
    await c.say('말씀하시라고요 손님');
    await c.waitLine(OPENING);
    await c.leave();
    await running;
  });

  it('음성 사서함 안내에는 첫 문장도 말하지 않는다', async () => {
    const c = await setup({ model: () => tool('line_kind', { kind: 'voicemail' }) });
    const { running } = await c.answer();
    await c.say('연결이 되지 않아 소리샘입니다');
    await running;
    expect((await c.said()).filter((l) => l.startsWith('pickle:'))).toEqual([]);
  });

  it.each(['4시로 바꿔 드릴까요?', '4시는 괜찮으시죠? 잠시만요'])('「%s」 는 모델이 답하고 같은 통화를 잇는다', async (heard) => {
    const c = await setup({ model: (last) => textReply(last.includes('4시') ? '3시는 어려울까요?' : OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say(heard);
    await c.waitLine('3시는 어려울까요?');
    expect((await c.said()).slice(-1)).toEqual(['pickle:3시는 어려울까요?']);
    await c.leave();
    await running;
  });

  it('다른 분을 바꿔 주면 첫 문장부터 다시 말한다', async () => {
    const c = await setup({ model: () => textReply(OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('잠시만요 사장님 바꿔 드릴게요');
    await c.waitLine(HOLD_TEXT);
    await c.say('네 여보세요');
    await greetedTwice(c);
    await c.leave();
    await running;
  });

  it('통화 중 자동 안내로 넘어갔다가 사람이 받으면 첫 문장부터 다시 말한다', async () => {
    let checks = 0;
    const c = await setup({ model: (last) => (isCheck(last) ? (++checks === 1 ? ars('2') : human()) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('예약 변경은 2번을 눌러 주세요');
    await c.line.pressed;
    await c.say('네 치과입니다');
    await greetedTwice(c);
    await c.leave();
    await running;
  });

  it('사람의 말에 안내 낱말이 있어도 답한다', async () => {
    const c = await setup({ model: (last) => (isCheck(last) ? human() : textReply(last.includes('녹음') ? '두 분이에요.' : OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('녹음되는 건가요 몇 분이세요');
    await c.waitLine('두 분이에요.');
    await c.leave();
    await running;
  });

  it('사람으로 정한 회선에서는 번호를 누르지 않는다', async () => {
    const c = await setup({ model: (last) => (isCheck(last) ? toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'human' } }, { id: 'd', name: 'send_dtmf', input: { digit: '1' } }]) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('고객센터로 잘못 거신 것 같은데요');
    await c.waitLine(OPENING);
    expect(c.line.digits).toEqual([]);
    await c.leave();
    await running;
  });
});

describe('미리 만들기', () => {
  it('검사에 막힌 용건은 미리 만들지 않는다', async () => {
    const c = await setup({ prepared: true, opening: '집 주소 알려 드릴게요.', model: () => textReply(OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    expect(c.tts.spoken.join(' ')).not.toContain('집 주소');
    expect(c.seen).toHaveLength(1);
    await c.leave();
    await running;
  });

  it('합성이 멈춰 있어도 걸고, 받은 뒤에는 그때 만든다', async () => {
    const c = await setup();
    const synth = c.tts.synth.bind(c.tts);
    let held = true;
    c.tts.synth = (text, voice, signal) =>
      held
        ? // eslint-disable-next-line require-yield -- 소리를 내지 않고 멈춘 합성
          (async function* (): AsyncGenerator<Int16Array> {
            await new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
          })()
        : synth(text, voice, signal);
    const running = c.run();
    await c.line.ringing;
    expect(c.line.dialed).toHaveLength(1);
    held = false;
    await c.cancel();
    await running;
  });
});

describe('거절과 차단', () => {
  const blocks = (hash: string) => e.t.db.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, hash));

  it('첫 문장 앞의 거절도 차단한다', async () => {
    const c = await setup({ row: { numberHash: 'first-hash' }, model: () => toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'human' } }, { id: 'e', name: 'end_call', input: { outcome: 'refused' } }]) });
    const { running } = await c.answer();
    await c.say('녹음하는 전화는 다시 하지 마세요');
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REFUSED_TEXT}`);
    expect(await blocks('first-hash')).toHaveLength(1);
  });

  it('첫 문장을 말하는 중에 거절하고 끊어도 차단한다', async () => {
    const c = await setup({ row: { numberHash: 'hung-hash' } });
    const synth = c.tts.synth.bind(c.tts);
    let started!: () => void;
    const speaking = new Promise<void>((resolve) => (started = resolve));
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    c.tts.synth = (text, voice, signal) =>
      text === GREETING
        ? (async function* () {
            started();
            await released;
            yield* synth(text, voice, signal);
          })()
        : synth(text, voice, signal);
    const { running } = await c.answer();
    await c.say('이런 전화 하지 마세요');
    await speaking;
    await c.leave();
    release();
    await running;
    expect(await c.read()).toMatchObject({ outcome: 'refused' });
    expect(await blocks('hung-hash')).toHaveLength(1);
  });

  it('자동 안내의 말로는 차단하지 않는다', async () => {
    const c = await setup({ row: { numberHash: 'machine-hash' }, model: () => toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'ars' } }, { id: 'e', name: 'end_call', input: { outcome: 'refused' } }]) });
    const { running } = await c.answer();
    await c.say('거절하시려면 1번을 눌러 주세요');
    await running;
    expect((await c.said()).filter((l) => l.startsWith('pickle:'))).toEqual([]);
    expect(await c.read()).toMatchObject({ outcome: 'ars_failed' });
    expect(await blocks('machine-hash')).toEqual([]);
  });
});

describe('전하기와 주인의 답', () => {
  it('용건의 문장이 검사에 막히면 전했다고 적지 않는다', async () => {
    const c = await setup({ kind: 'tell', terms: {}, opening: '집 주소 관련 용건이에요.', model: (last) => (last.includes('알겠') ? tool('end_call', { outcome: 'done', agreed: 'yes' }) : textReply('집 주소 관련 용건이에요.')) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(BLOCKED_TEXT);
    await c.say('네 알겠어요');
    await running;
    expect((await c.read()).result).toMatchObject({ outcome: 'done', agreed: 'unclear' });
  });

  it('통화 중에 온 답의 번호는 가리고 모델에 준다', async () => {
    const c = await setup({ model: (last) => (last.includes('5시') ? tool('ask_owner', { question: '연락처를 물어요' }) : textReply(last.includes('주인의 답') ? '전할게요.' : OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('5시만 비는데 연락처 있어요');
    await c.waitLine(REAL_CHECK_TEXT);
    await e.t.db.update(phoneQuestions).set({ status: 'answered', answer: '010-1234-5678 로 주세요', answeredAt: NOW }).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    await e.t.db.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, c.phoneCallId));
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine('전할게요.');
    expect(c.seen.at(-1)).toContain('[가림] 로 주세요');
    expect(c.seen.at(-1)).not.toContain('5678');
    await c.leave();
    await running;
  });
});

describe('상대 이름', () => {
  it.each(['GS25 역삼-강남점', '카페 A&B', "Kim's 🍜"])('이름이 「%s」 이어도 용건까지 간다', async (label) => {
    const c = await setup({ row: { label }, model: () => textReply(OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.leave();
    await running;
  });
});

describe('안내 낱말이 든 거절', () => {
  const blocks = (hash: string) => e.t.db.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, hash));

  it('모델이 종류를 말하지 않아도 거절 분류로 차단한다', async () => {
    const c = await setup({ row: { numberHash: 'nokind-hash' }, model: () => tool('end_call', { outcome: 'refused' }) });
    const { running } = await c.answer();
    await c.say('녹음하는 AI 전화는 다시 하지 마세요');
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REFUSED_TEXT}`);
    expect(await blocks('nokind-hash')).toHaveLength(1);
  });

  it('거절 분류가 아니라고 하면 차단하지 않는다', async () => {
    const c = await setup({ row: { numberHash: 'menu-hash' }, model: () => tool('end_call', { outcome: 'refused' }) });
    const { running } = await c.answer();
    await c.say('녹음을 원하지 않으면 1번을 눌러 주세요');
    await running;
    expect(await c.read()).toMatchObject({ outcome: 'ars_failed' });
    expect(await blocks('menu-hash')).toEqual([]);
  });
});

/** 「4시」에 주인에게 묻는 통화. [askAfterMs] 는 용건 뒤 상대가 4시를 묻기까지다. */
async function asking(o: Parameters<typeof setup>[0] = {}, askAfterMs = 0) {
  const c = await setup({ model: (last) => (last.includes('주인의 답') ? textReply('전할게요.') : last.includes('4시') ? tool('ask_owner', { question: '4시도 될까요?', proposed: { time: '16:00' } }) : textReply(OPENING)), ...o });
  const { running } = await c.greeted();
  await c.say('네');
  await c.waitLine(o.opening ?? OPENING);
  await c.clock.advance(askAfterMs);
  await c.say('4시는 어떠세요');
  await c.waitLine(REAL_CHECK_TEXT);
  return { c, running };
}
/** `arm(n)` 뒤 n 번째로 트는 우리 말을 첫 조각에서 붙잡는다. 통화를 받기 전에 건다. */
function holdPlay(c: Awaited<ReturnType<typeof setup>>) {
  let left = 0;
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const held = new Promise<void>((resolve) => (reached = resolve));
  const join = c.deps.transport.join.bind(c.deps.transport);
  c.deps.transport.join = async (room, identity) => {
    const session = await join(room, identity);
    if (identity === 'sip-peer') return session;
    const play = session.play.bind(session);
    session.play = (source, signal) => {
      let holding = left > 0 && --left === 0;
      return play(
        (async function* () {
          for await (const frame of source) {
            yield frame;
            if (!holding) continue;
            holding = false;
            reached();
            await released;
          }
        })(),
        signal,
      );
    };
    return session;
  };
  return { arm: (n: number) => void (left = n), held, release };
}
/** API 가 제때 받은 답. */
async function answerInTime(c: Awaited<ReturnType<typeof setup>>, answer: string): Promise<void> {
  await e.t.db.transaction(async (tx) => {
    await tx.update(phoneQuestions).set({ status: 'answered', answer, answeredAt: NOW }).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, c.phoneCallId));
  });
}
const redials = async (c: { userId: string; phoneCallId: string }) =>
  (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, c.userId))).filter((p) => p.id !== c.phoneCallId);

describe('받은 답', () => {
  it('제때 답을 받고 전하기 전에 상대가 끊으면 새 확인 카드가 된다', async () => {
    const { c, running } = await asking();
    await answerInTime(c, '그렇게 해요');
    await c.leave();
    await running;
    expect(await redials(c)).toEqual([expect.objectContaining({ status: 'awaiting_approval', terms: { date: '2027-01-02', time: '16:00' } })]);
    expect(await notices(c.userId)).toContain('「그렇게 해요」 답은 통화에서 전하지 못했어요.');
  });

  it('상대에게 전한 답은 카드를 만들지 않는다', async () => {
    const { c, running } = await asking();
    await answerInTime(c, '5시도 괜찮아요');
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine('전할게요.');
    await c.leave();
    await running;
    expect(await redials(c)).toEqual([]);
  });

  it('마무리 말을 내기 전에 답 창을 닫는다', async () => {
    let atTimeUp = '';
    let read: (() => Promise<{ status: string }>) | null = null;
    const tts = new StubTextToSpeech();
    const synth = tts.synth.bind(tts);
    tts.synth = (text, voice, signal) =>
      (async function* () {
        if (text === TIME_UP_TEXT) {
          // 미리 만든 소리가 있으면 마무리 때 `synth` 를 부르지 않으므로, 그 전의 만들기는 실패시킨다.
          if (!read) throw new Error('아직 만들지 않는다');
          atTimeUp = (await read()).status;
        }
        yield* synth(text, voice, signal);
      })();
    // 통화 시한(50초)이 답 시한(묻고 30초)보다 먼저 오게 늦게 묻는다. 둘이 함께 돌면 어느 쪽이 끊을지 정해지지 않는다.
    const { c, running } = await asking({ reserved: 1, tts, opening: '예약하려고 전화드렸어요.' }, 25_000);
    read = c.read;
    await c.clock.advance(25_000);
    await running;
    expect(atTimeUp).toBe('active');
  });

  it('시한에 답을 검사하는 중이면 기다렸다가 반영한다', async () => {
    const { c, running } = await asking();
    await e.redis.set(phoneAnsweringKey(c.phoneCallId), '1', 'EX', 30);
    const grace = c.clock.waitFor(10_000);
    await c.clock.advance(30_000);
    await grace;
    await answerInTime(c, '5시도 괜찮아요');
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine('전할게요.');
    await c.leave();
    await running;
  });

  const notices = async (userId: string) =>
    (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const questions = (phoneCallId: string) => e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, phoneCallId));
  /** 카드에 없는 「아기 의자」를 묻고 답을 받은 통화. [replies] 는 답을 받은 차례의 모델이다. */
  async function chair(replies: () => unknown, ask: () => unknown = () => tool('ask_owner', { question: '아기 의자 필요하세요?' }), before?: (c: Awaited<ReturnType<typeof setup>>) => void) {
    const c = await setup({ model: (last) => (last.includes('주인의 답') ? replies() : /의자|\[차례\]/.test(last) ? ask() : textReply(OPENING)) });
    before?.(c);
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('아기 의자 필요하세요?');
    await c.waitLine(REAL_CHECK_TEXT);
    const reply = async (answer: string, line: string) => {
      await answerInTime(c, answer);
      await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
      await c.waitLine(line);
      await c.leave();
      await running;
    };
    return { c, running, reply };
  }

  it('모델이 답을 말하지 않으면 받은 답을 말하고, 말한 뒤에 전했다고 적는다', async () => {
    const { c, reply } = await chair(() => textReply(''));
    await reply('네, 아기 의자가 필요합니다.', '네, 아기 의자가 필요합니다.');
    expect(await c.said()).not.toContain(`pickle:${QUESTION_LIMIT_TEXT}`);
    expect(await notices(c.userId)).toContain('통화에서 「네, 아기 의자가 필요합니다.」라고 말했어요.');
    expect(await redials(c)).toEqual([]);
  });

  it('답을 받은 물음은 말을 바꿔 물어도 다시 올리지 않는다', async () => {
    const { c, reply } = await chair(() => tool('ask_owner', { question: '아기 의자를 요청하면 괜찮을까요?' }, '네, 아기 의자 부탁드려요.'));
    await reply('네, 필요해요.', '네, 아기 의자 부탁드려요.');
    expect(await questions(c.phoneCallId)).toHaveLength(1);
  });

  it('답을 말한 뒤의 문장에서 끼어들어도, 끝까지 나간 답 문장으로 전했다고 적는다', async () => {
    const answered = '네, 아기 의자가 필요해요.';
    const dateCheck = '1월 2일 토요일 오후 3시 확인 부탁드려요.';
    let gate!: ReturnType<typeof holdPlay>;
    const { c, running } = await chair(() => textReply(`${answered} ${dateCheck}`), undefined, (c) => (gate = holdPlay(c)));
    // 답 문장은 끝까지 나가고 날짜 확인을 내는 중에 상대가 말한다.
    gate.arm(2);
    await answerInTime(c, answered);
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await gate.held;
    await c.say('잠깐만 그런데 말이에요', 1400);
    gate.release();
    await c.waitLine('잠깐만 그런데 말이에요');
    await c.leave();
    await running;
    expect(await notices(c.userId)).toEqual([`통화에서 「${answered}」라고 말했어요.`]);
  });

  it('답을 말하지 않고 되읽기만 하면 되읽은 말을 답이라고 인용하지 않는다', async () => {
    const { c, running } = await chair(() => tool('confirm_back', BOOK));
    await answerInTime(c, '네, 아기 의자가 필요해요.');
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine(READ_BACK);
    await c.leave();
    await running;
    expect((await notices(c.userId)).filter((t) => t.includes('확인할게요'))).toEqual([]);
    expect(await notices(c.userId)).toContain('「네, 아기 의자가 필요해요.」 답은 통화에서 전하지 못했어요.');
  });

  it.each(['', QUESTION_LIMIT_TEXT, '확인해 볼게요.'])('카드에 없는 물음에 「%s」로 넘기려 하면 사용자에게 묻는다', async (deferral) => {
    const { c, reply } = await chair(() => textReply('네, 필요합니다.'), () => textReply(deferral));
    expect((await questions(c.phoneCallId)).map((q) => q.question)).toEqual(['아기 의자 필요하세요?']);
    await reply('네, 필요해요.', '네, 필요합니다.');
    expect(await c.said()).not.toContain(`pickle:${QUESTION_LIMIT_TEXT}`);
    // 가게가 번호를 말하지 않았으면 분류가 그렇다고 해도 번호를 물은 것이 아니다.
    expect((await c.read()).result).not.toHaveProperty('numberAsked');
  });
});

describe('모델이 해를 틀린 날짜', () => {
  it('물음의 단추와 되읽기, 확정 값은 다음에 오는 그 날짜의 요일이다', async () => {
    // 2026년 1월 3일은 토요일, 다음에 오는 1월 3일(2027년)은 일요일이다.
    const proposed = { date: '2026-01-03', time: '20:00' };
    const c = await setup({
      terms: { date: '2027-01-02', time: '18:00', people: 4, name: '점검' },
      model: (last) => {
        if (last.includes('주인의 답')) return tool('confirm_back', { ...proposed, people: 4, name: '점검' });
        if (last.includes('맞아요')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
        return last.includes('가득') ? tool('ask_owner', { question: '8시는 어떠세요?', proposed }) : textReply(OPENING);
      },
    });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('6시는 가득 찼어요');
    await c.waitLine(REAL_CHECK_TEXT);
    const [question] = await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect(question!.question).toBe('8시는 어떠세요?\n그렇게 해요: 1월 3일 일요일 오후 8시, 4명, 점검 이름으로');
    await answerInTime(c, '그렇게 해요');
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine('확인할게요. 1월 3일 일요일 오후 8시, 4명, 점검 이름으로 예약 부탁드려요. 맞을까요?');
    await c.say('맞아요');
    await running;
    expect((await c.read()).result).toMatchObject({ agreed: 'yes', date: '2027-01-03' });
    // 모델은 해를 알아야 날짜를 만들 수 있다.
    const main = c.deps.router.model('main' as never) as unknown as { doStreamCalls: Array<{ prompt: unknown }> };
    expect(JSON.stringify(main.doStreamCalls.at(-1)!.prompt)).toContain('오늘은 2026년 12월 23일 수요일');
  });
});

describe('확정 뒤 끝', () => {
  it('끝인사 중에 시간이 다 돼도 확정 결과가 남는다', async () => {
    const c = await setup({ reserved: 1, model: (last) => (last.includes('됩니다') ? tool('confirm_back', BOOK) : last.includes('맞아요') ? tool('end_call', { outcome: 'done', agreed: 'yes' }) : textReply(OPENING)) });
    // 끝인사는 미리 만들어 두므로 틀 때 시계를 당긴다.
    let bye = false;
    const join = c.deps.transport.join.bind(c.deps.transport);
    c.deps.transport.join = async (room, identity) => {
      const session = await join(room, identity);
      if (identity === 'sip-peer') return session;
      const play = session.play.bind(session);
      session.play = (source, signal) =>
        play(
          (async function* () {
            if (bye) {
              bye = false;
              await c.clock.advance(50_000);
            }
            yield* source;
          })(),
          signal,
        );
      return session;
    };
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그럼 됩니다');
    await c.waitLine(READ_BACK);
    bye = true;
    await c.say('네 맞아요');
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${TIME_UP_TEXT}`);
    expect((await c.read()).result).toMatchObject({ outcome: 'done', agreed: 'yes' });
  });
});

describe('주인에게 묻는 차례의 말', () => {
  it('확인해 보겠다는 말은 한 번만 하고, 예약금 질문에는 「그렇게 해요」가 없다', async () => {
    const c = await setup({ model: (last) => (last.includes('4시') ? tool('ask_owner', { question: '4시는 예약금이 필요하대요', proposed: { time: '16:00' } }, '확인해 볼게요.') : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('4시는 예약금이 있어야 해요');
    await c.waitLine(REAL_CHECK_TEXT);
    expect(await c.said()).not.toContain('pickle:확인해 볼게요.');
    const [q] = await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect(q!.question).toBe('4시는 예약금이 필요하대요');
    await c.leave();
    await running;
  });
});

const PARKING = ['차는 안 가져가요.', '걸어서 갈게요.'];

/** 검사 2초·모델 3초·합성 1초. 시간은 시험의 시계다. */
async function slow(o: Parameters<typeof setup>[0] = {}) {
  // `c` 는 아래에서 만든다. 부를 때는 이미 있다.
  const wait = (ms: number): Promise<void> => new Promise<void>((resolve) => c.clock.after(ms, resolve));
  const checked: string[] = [];
  const tts = new StubTextToSpeech();
  const synth = tts.synth.bind(tts);
  tts.synth = (text, voice, signal) =>
    (async function* () {
      await wait(1000);
      // 답의 두 문장만 표를 해 둔다. 그 사이에 끼는 다른 말(「여보세요?」)과 가른다.
      for await (const frame of synth(text, voice, signal)) yield PARKING.includes(text) ? frame.fill(7) : frame;
    })();
  const c: Awaited<ReturnType<typeof setup>> = await setup({
    ...o,
    tts,
    delay: () => wait(3000),
    check: async (text) => {
      checked.push(text);
      await wait(2000);
    },
  });
  /** 주차를 물은 답이 상대에게 닿은 시각. */
  const heardAt: number[] = [];
  const turns: Array<{ ms: number; kind: string }> = [];
  const log = vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
    if (typeof line === 'string' && line.includes('voice_phone_turn')) turns.push(JSON.parse(line) as { ms: number; kind: string });
  });
  /** `done` 이 참이 될 때까지 시계를 당긴다. */
  async function pump(done: () => boolean | Promise<boolean>): Promise<void> {
    while (!(await done())) await c.clock.advance(100);
  }
  const said = async (text: string) => (await c.said()).some((l) => l.endsWith(text));
  /** 미리 만들기가 끝난 뒤에 받는다. */
  async function answered() {
    const running = runCall(c.deps, { callId: c.callId, userId: c.userId }, new AbortController().signal);
    await c.line.ringing;
    await pump(() => tts.spoken.includes(TIME_UP_TEXT));
    const peer = await c.join();
    peer.onAudio((pcm) => void (pcm[0] === 7 && heardAt.push(c.clock.now())));
    const listening = c.clock.waitFor(1500);
    c.line.answer({ kind: 'answered', participantIdentity: 'sip-peer' });
    await listening;
    return { running };
  }
  return { c, checked, turns, heardAt, pump, said, answered, restore: () => log.mockRestore() };
}

describe('늦은 검사·모델·합성', () => {
  it('미리 만든 말은 1.5초 안에 나가고, 모델이 드는 답은 문장 사이가 비지 않는다', async () => {
    const s = await slow({
      row: { purpose: '진료 예약' },
      model: (last) => (isCheck(last) ? human() : last.includes('주차') ? textReply(PARKING.join(' ')) : last.includes('됩니다') ? tool('confirm_back', BOOK) : tool('end_call', { outcome: 'done', agreed: 'yes' })),
    });
    const { running } = await s.answered();
    const before = () => s.checked.length;
    await s.c.say('여보세요?');
    await s.pump(() => s.said(GREETING));
    // 짧은 인사가 아닌 첫 대답: 사람인지 모델이 본 뒤 미리 만든 용건을 튼다.
    await s.c.say('네 감사합니다 무엇을 도와드릴까요 손님');
    await s.pump(() => s.said('가능할까요?'));
    expect(await s.c.said()).toContain('pickle:진료 예약 부탁드려요.');
    expect(s.c.seen).toHaveLength(1);

    const checkedBefore = before();
    await s.c.say('주차는 하시나요');
    await s.pump(() => s.said('걸어서 갈게요.'));
    // 답의 두 문장은 나란히 만들어 빈틈없이 튼다.
    expect(new Set(s.heardAt).size).toBe(1);
    expect(before()).toBe(checkedBefore + 2);

    await s.c.say('그럼 됩니다');
    await s.pump(() => s.said(READ_BACK));
    // 값이 날짜·시각뿐인 되읽기는 모델 검사를 부르지 않는다.
    expect(s.checked.filter((t) => t === READ_BACK)).toHaveLength(0);
    expect(s.checked.filter((t) => t === GREETING)).toHaveLength(0);

    // 첫 차례는 미리 만든 용건이다. 뒤의 되읽기는 모델이 정한 뒤에 나간다.
    expect(s.turns[0]).toMatchObject({ kind: 'prepared' });
    expect(s.turns[0]!.ms).toBeLessThanOrEqual(1500);
    expect(s.turns.map((t) => t.kind)).toEqual(expect.arrayContaining(['prepared', 'model']));
    // 「주차」 의 답: 검사(2초)와 합성(1초)은 겹친다. 구간은 숫자만 남는다.
    expect(s.turns.find((t) => t.kind === 'model')).toEqual({
      event: 'voice_phone_turn', phoneCallId: s.c.phoneCallId, kind: 'model', ms: 5600,
      silenceMs: 600, sttMs: 0, waitMs: 0, firstChunkMs: 3000, sentenceMs: 3000, checkMs: 2000, ttsMs: 1000,
    });
    await s.c.say('네 맞아요');
    await s.pump(async () => (await s.c.read()).status === 'completed');
    await running;
    expect((await s.c.read()).result).toMatchObject({ agreed: 'yes' });
    s.restore();
  });
});

describe('검사와 합성', () => {
  const HELD = '차는 안 가져가요.';
  const parking = (last: string) => (last.includes('주차') ? textReply(HELD) : textReply(OPENING));

  it('검사하는 동안 합성을 시작하고, 검사가 끝나기 전에는 소리를 내지 않는다', async () => {
    let pass!: () => void;
    const gate = new Promise<void>((resolve) => (pass = resolve));
    const c = await setup({ model: parking, check: async (text) => void (text === HELD && (await gate)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('주차는 하시나요');
    while (!c.tts.spoken.includes(HELD)) await new Promise((resolve) => setImmediate(resolve));
    expect(await c.said()).not.toContain(`pickle:${HELD}`);
    pass();
    await c.waitLine(HELD);
    await c.leave();
    await running;
  });

  it('규칙 검사에 걸리는 글은 합성에도 보내지 않는다', async () => {
    const c = await setup({ model: parking, never: '차는 안 가져가요', blocks: (text) => text === HELD });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('주차는 하시나요');
    await c.waitLine(BLOCKED_TEXT);
    expect(c.tts.spoken).not.toContain(HELD);
    await c.leave();
    await running;
  });

  it('통화 중에 mac 으로 갈아타면 바깥 목소리로 만들어 둔 말도 mac 으로 다시 만든다', async () => {
    const outside = new StubTextToSpeech();
    const mac = new StubTextToSpeech();
    const synth = outside.synth.bind(outside);
    outside.synth = (text, voice, signal) =>
      (async function* () {
        if (text === HELD) throw new Error('blocked');
        yield* synth(text, voice, signal);
      })();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tts = new FallbackTextToSpeech(outside, mac);
    const c = await setup({ model: parking, tts: Object.assign(tts, { spoken: outside.spoken }) as unknown as StubTextToSpeech, prepared: true });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('주차는 하시나요');
    await c.waitLine(HELD);
    await c.say('잠시만요');
    await c.waitLine(HOLD_TEXT);
    expect(mac.spoken).toEqual(expect.arrayContaining([HELD, HOLD_TEXT]));
    await c.leave();
    await running;
    warn.mockRestore();
  });
});

describe('주인의 답', () => {
  const proposing = () =>
    setup({
      model: (last) => (last.includes('5시') ? tool('ask_owner', { question: '1월 2일 금요일 오후 5시로 할까요?', proposed: { time: '17:00' } }) : textReply(OPENING)),
    });

  it('요일은 서버가 값에서 만들고, 답을 받으면 모델 없이 되읽고, 같은 값은 다시 묻지 않는다', async () => {
    const c = await proposing();
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('5시만 비어요');
    await c.waitLine(REAL_CHECK_TEXT);
    const questions = () => e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId));
    expect((await questions())[0]!.question).toContain('1월 2일 토요일 오후 5시로 할까요?');
    const calls = c.seen.length;
    await answerInTime(c, '그렇게 해요');
    await publishEvent(e.t.db, e.redis, c.userId, 'phone.changed', { phoneCallId: c.phoneCallId, status: 'active' });
    await c.waitLine('확인할게요. 1월 2일 토요일 오후 5시 예약 부탁드려요. 맞을까요?');
    expect(c.seen).toHaveLength(calls);
    await c.say('5시 맞는데 잠깐 다시 확인해 주실래요');
    await c.leave();
    await running;
    expect(await questions()).toHaveLength(1);
  });
});

describe('속 판단과 말', () => {
  const judgment = '[상대]가 "네 가능합니다"라고 했지만, 일요일 영업인지 확실하지 않아서 한 번 더 여쭤볼게요.';

  it.each([
    ['say 에 넣은 판단', () => textReply(judgment)],
    ['도구 밖의 글', () => aside(judgment)],
  ])('%s 은 소리가 되지 않고 한 번 다시 만든다', async (_name, bad) => {
    let turns = 0;
    const c = await setup({ model: (last) => (last.includes('일요일') || last.includes('들려줄 수 없') ? (++turns === 1 ? bad() : textReply('일요일도 하시는 거 맞을까요?')) : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('네 일요일도 가능합니다');
    await c.waitLine('일요일도 하시는 거 맞을까요?');
    expect(c.tts.spoken.join(' ')).not.toContain('상대');
    expect(turns).toBe(2);
    await c.leave();
    await running;
  });
});

describe('상대가 끊은 통화의 결과', () => {
  it('안 된다고 하고 끊으면 그 말을 남기고, 채팅과 기록의 글이 같다', async () => {
    const c = await setup({ model: (last) => (isCheck(last) ? human() : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('죄송하지만 그날은 예약이 어렵습니다');
    await c.leave();
    await running;
    const row = await c.read();
    expect(row.result).toMatchObject({ outcome: 'not_done', agreed: 'no', endedBy: 'other', heard: '죄송하지만 그날은 예약이 어렵습니다' });
    const chat = realResultMessage({ label: '치과', kind: 'book', status: 'completed', outcome: row.outcome, result: row.result as PhoneResult, answered: true, connectedSeconds: 20, reservedMinutes: 5, greeted: true, openQuestion: false });
    expect(chat.text).toBe(`치과 · ${realPhoneResultText('book', row.result as PhoneResult)}\n상대: 「죄송하지만 그날은 예약이 어렵습니다」`);
    expect(chat.record).not.toContain('어렵습니다');
  });

  it('첫 문장 중에 끊으면 채팅과 기록 모두 「바로 끊었어요」다', async () => {
    const c = await setup();
    const synth = c.tts.synth.bind(c.tts);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const speaking = new Promise<void>((resolve) => (started = resolve));
    c.tts.synth = (text, voice, signal) =>
      (async function* () {
        if (text === GREETING) {
          started();
          await released;
        }
        yield* synth(text, voice, signal);
      })();
    const { running } = await c.answer();
    await c.say('여보세요');
    await speaking;
    await c.leave();
    release();
    await running;
    const row = await c.read();
    expect(realPhoneResultText('book', row.result as PhoneResult)).toBe('상대가 바로 끊었어요 · 확정 안 됨');
    const chat = realResultMessage({ label: '치과', kind: 'book', status: 'completed', outcome: row.outcome, result: row.result as PhoneResult, answered: true, connectedSeconds: 3, reservedMinutes: 5, greeted: false, openQuestion: false });
    expect(chat.text.split('\n')[0]).toBe('치과 · 상대가 바로 끊었어요 · 확정 안 됨');
  });
});

describe('자동 안내의 번호', () => {
  const MENU = '예약은 1번, 위치 안내는 2번, 직원 연결은 0번을 눌러주세요';
  const only = (name: string, input: object) => () => tool(name, input);

  it.each([
    ['종류만 정하고 누르지 않으면 한 번 더 시킨다', only('line_kind', { kind: 'ars' })],
    ['말만 하면 한 번 더 시킨다', () => textReply('1번이요.')],
    ['종류 없이 누르면 그대로 누른다', only('send_dtmf', { digit: '1' })],
  ])('%s', async (_name, first) => {
    let turns = 0;
    const c = await setup({ model: () => (++turns === 1 ? first() : tool('send_dtmf', { digit: '1' })) });
    const { running } = await c.answer();
    const waiting = c.clock.waitFor(120_000);
    await c.say(MENU);
    await c.line.pressed;
    await waiting;
    expect(c.line.digits).toEqual(['1']);
    expect((await c.said()).filter((l) => l.startsWith('pickle:'))).toEqual([]);
    await c.leave();
    await running;
  });
});

describe('키패드로 누르는 맡긴 값', () => {
  const ASK = '공동현관 비밀번호를 눌러주세요';
  const press = () => toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'ars' } }, { id: 'p', name: 'press_secret', input: { name: '공동현관' } }]);

  it('값은 키패드로만 나가고, 기록·모델 글에는 이름만 남으며, 항목마다 통화에 한 번이다', async () => {
    const secrets = new FakeSecretVault();
    let checks = 0;
    let again!: () => void;
    const rechecked = new Promise<void>((resolve) => (again = resolve));
    const model = (last: string) => {
      if (!isCheck(last)) return textReply('네.');
      if (++checks === 2) again();
      return press();
    };
    const c = await setup({ secrets, model, row: { secrets: [{ id: 'held-door', label: '공동현관' }] } });
    await e.t.db.insert(vaultKeys).values({ userId: c.userId, keyId: 'key-1', signPk: 'pk', logPk: 'pk' });
    await e.t.db.insert(vaultOneTime).values({ id: 'held-door', userId: c.userId, keyId: 'key-1', label: '공동현관', expiresAt: new Date(NOW.getTime() + 3_600_000) });
    secrets.put(c.userId, 'held-door', 'value', '4812#');
    const { running } = await c.answer();
    await c.say(ASK);
    await c.waitLine('(「공동현관」 값을 누름)');
    expect(c.line.digits.join('')).toBe('4812#');
    expect(secrets.calls.find((x) => x.method === 'release')!.args).toMatchObject({ origin: 'tel:+82200000001', field: 'value' });
    // 안내가 되읽고 다시 달라고 해도 한 번만 누른다.
    await c.say('입력하신 사 팔 일 이 번이 맞지 않습니다. 비밀번호를 눌러주세요');
    await rechecked;
    expect(c.line.digits.join('')).toBe('4812#');
    await c.leave();
    await running;
    const kept = JSON.stringify([await c.said(), c.seen, await c.read()]);
    expect(kept).not.toContain('4812');
    expect(kept).not.toContain('사 팔 일 이');
    expect((await c.said()).join()).toContain('[가림]');
  });

  it('모델이 자동 안내라고 정하지 않았으면 누르지 않고, 함께 낸 번호는 낸 순서대로 누른다', async () => {
    const secrets = new FakeSecretVault();
    let checks = 0;
    let asked!: () => void;
    const first = new Promise<void>((resolve) => (asked = resolve));
    const model = (last: string) => {
      if (!isCheck(last) && !last.includes('자동 안내입니다')) return textReply('네.');
      const keys = [{ id: 'p', name: 'press_secret', input: { name: '공동현관' } }, { id: 'd', name: 'send_dtmf', input: { digit: '#' } }];
      if (++checks === 1) asked();
      return toolReply(checks === 1 ? [keys[0]!] : [{ id: 'k', name: 'line_kind', input: { kind: 'ars' } }, ...keys]);
    };
    const c = await setup({ secrets, model, row: { secrets: [{ id: 'held-door', label: '공동현관' }] } });
    await e.t.db.insert(vaultKeys).values({ userId: c.userId, keyId: 'key-2', signPk: 'pk', logPk: 'pk' });
    await e.t.db.insert(vaultOneTime).values({ id: 'held-door', userId: c.userId, keyId: 'key-2', label: '공동현관', expiresAt: new Date(NOW.getTime() + 3_600_000) });
    secrets.put(c.userId, 'held-door', 'value', '4812');
    const { running } = await c.answer();
    await c.say('녹음됩니다. 비밀번호를 눌러주세요');
    await first;
    expect(c.line.digits).toEqual([]);
    await c.say('비밀번호를 눌러주세요');
    await c.waitLine('(#번 누름)');
    expect(c.line.digits.join('')).toBe('4812#');
    await c.leave();
    await running;
  });

  it('특정 사이트에서만 쓰는 비밀은 열지 않는다', async () => {
    const secrets = new FakeSecretVault();
    const c = await setup({ secrets, model: () => press(), row: { secrets: [{ id: '00000000-0000-4000-8000-000000000001', label: '공동현관' }] } });
    await e.t.db.insert(vaultKeys).values({ userId: c.userId, keyId: 'key-1', signPk: 'pk', logPk: 'pk' });
    await e.t.db.insert(vaultItems).values({ id: '00000000-0000-4000-8000-000000000001', userId: c.userId, keyId: 'key-1', kind: 'secret', label: '공동현관', sites: ['shop.example'], record: {}, bind: 'x' });
    const { running } = await c.answer();
    await c.say(ASK);
    await c.waitLine('(「공동현관」 값을 누르지 못함)');
    expect(c.line.digits).toEqual([]);
    expect(secrets.calls).toEqual([]);
    await c.leave();
    await running;
  });
});

/** 되읽기 소리에 표시를 하고, 합성이 조각 사이에서 쉬었다 이어지는 합성. */
class ReadBackTts extends StubTextToSpeech {
  /** 되읽기 합성이 끝났는가. */
  made = false;
  override async *synth(text: string, voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    if (!text.startsWith('확인할게요.')) return yield* super.synth(text, voice, signal);
    this.made = false;
    let first = true;
    for await (const frame of super.synth(text, voice, signal)) {
      yield frame.fill(7);
      if (first) await new Promise((resolve) => setImmediate(resolve));
      first = false;
    }
    this.made = true;
  }
}

/** 되읽기가 나가는 것을 지켜본다. `cuts` 번은 앞부분만 낸 뒤 멈춰 상대가 끼어들기를 기다린다. */
function watchReadBack(c: Awaited<ReturnType<typeof setup>>, tts: ReadBackTts, cuts: number) {
  /** 되읽기마다, 첫 조각이 나갈 때 소리가 다 만들어져 있었는가. */
  const whole: boolean[] = [];
  const started: Array<() => void> = [];
  const playing = Array.from({ length: cuts }, () => new Promise<void>((resolve) => started.push(resolve)));
  let held = 0;
  const join = c.deps.transport.join.bind(c.deps.transport);
  c.deps.transport.join = async (room, identity) => {
    const session = await join(room, identity);
    if (identity === 'sip-peer') return session;
    const play = session.play.bind(session);
    session.play = (source, signal) =>
      play(
        (async function* () {
          let sent = 0;
          for await (const frame of source) {
            if (frame[0] === 7 && sent++ === 0) whole.push(tts.made);
            yield frame;
            // 「확인할게요. 1월 …」까지 낸 자리.
            if (sent !== 20 || held >= cuts) continue;
            const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            started[held++]!();
            await aborted;
          }
        })(),
        signal,
      );
    return session;
  };
  return { whole, playing };
}

describe('되읽기', () => {
  const booking = (cuts: number, terms: PhoneTerms = BOOK) => {
    const tts = new ReadBackTts();
    const model = (last: string) =>
      last.includes('됩니다') ? tool('confirm_back', BOOK) : last.includes('네') || last.includes('아니') ? tool('end_call', { outcome: 'done', agreed: 'yes' }, '감사합니다.') : textReply(OPENING);
    return setup({ tts, terms, model }).then(async (c) => {
      const watch = watchReadBack(c, tts, cuts);
      const { running } = await c.greeted();
      await c.say('네');
      await c.waitLine(OPENING);
      await c.say('그때 됩니다');
      return { c, running, ...watch };
    });
  };
  /** 우리 말을 멈출 만큼 긴 상대의 말. */
  const bargeIn = (c: Awaited<ReturnType<typeof setup>>, text: string) => c.say(text, 1400);
  const readBacks = async (c: Awaited<ReturnType<typeof setup>>) => (await c.said()).filter((l) => l.startsWith('pickle:확인할게요.'));

  it('되읽는 중에 끼어들면 조건 전체를 한 번 더 읽고, 그 뒤의 「네」로 예약한다', async () => {
    const { c, running, playing } = await booking(1);
    await playing[0];
    await bargeIn(c, '주차 자리는 없어요');
    // 다시 읽지 않으면 통화가 여기서 끝난다.
    await Promise.race([c.waitLine(READ_BACK), running]);
    await c.say('네');
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'done', result: { outcome: 'done', agreed: 'yes', ...BOOK } });
    expect(await readBacks(c)).toHaveLength(2);
  });

  it('두 번 다 끊기면 확정으로 적지 않고 끝낸다', async () => {
    const { c, running, playing } = await booking(2);
    await playing[0];
    await bargeIn(c, '주차 자리는 없어요');
    await Promise.race([playing[1], running]);
    await bargeIn(c, '주차 자리는 없어요');
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', result: { outcome: 'done', agreed: 'unclear' } });
    expect(await readBacks(c)).toHaveLength(2);
    expect(await c.said()).not.toContain(`pickle:${READ_BACK}`);
  });

  it('끼어든 말이 아니라는 말이면 다시 읽지 않고 모델이 답한다', async () => {
    const { c, running, playing } = await booking(1);
    await playing[0];
    await bargeIn(c, '아니요 안 돼요');
    await running;
    expect((await c.read()).result).toMatchObject({ agreed: 'unclear' });
    expect(await readBacks(c)).toHaveLength(1);
  });

  it.each([
    ['날짜가 둘인 카드', { dates: ['2027-01-02', '2027-01-03'], time: '15:00' }],
    ['시각이 범위인 카드', { date: '2027-01-02', timeFrom: '14:00' }],
  ] as Array<[string, PhoneTerms]>)('%s 의 되읽기도 다 만든 소리를 한 덩어리로 튼다', async (_name, terms) => {
    const { c, running, whole } = await booking(0, terms);
    await c.waitLine(READ_BACK);
    expect(whole).toEqual([true]);
    await c.leave();
    await running;
  });
});

/** 되읽기를 트는 중간에 멈춰 두고, 그 사이에 상대가 말하게 한다. 끊기면 남은 소리는 나가지 않는다. */
function holdReadBack(c: Awaited<ReturnType<typeof setup>>, at = { mark: 7 as number | null, frames: 20 }) {
  let started!: () => void;
  const playing = new Promise<void>((resolve) => (started = resolve));
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  const join = c.deps.transport.join.bind(c.deps.transport);
  c.deps.transport.join = async (room, identity) => {
    const session = await join(room, identity);
    if (identity === 'sip-peer') return session;
    const play = session.play.bind(session);
    session.play = (source, signal) =>
      play(
        (async function* () {
          let sent = 0;
          for await (const frame of source) {
            yield frame;
            if ((at.mark !== null && frame[0] !== at.mark) || ++sent !== at.frames || held) continue;
            held = true;
            const aborted = new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
            started();
            await Promise.race([released, aborted]);
          }
        })(),
        signal,
      );
    return session;
  };
  return { playing, release };
}

describe('통화 중 빈틈', () => {
  /** 카드의 값으로 용건을 미리 만드는 예약 전화. 모델의 답은 3초 걸린다. */
  async function booking(model: (last: string) => unknown) {
    const thinking = () => new Promise<void>((resolve) => void c.clock.after(3000, () => resolve()));
    const c: Awaited<ReturnType<typeof setup>> = await setup({ row: { purpose: '진료 예약' }, tts: new ReadBackTts(), model, delay: thinking });
    const hold = holdReadBack(c);
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine('가능할까요?');
    return { c, running, ...hold };
  }
  const pickleSaid = async (c: Awaited<ReturnType<typeof setup>>) => (await c.said()).filter((l) => l.startsWith('pickle:')).map((l) => l.slice('pickle:'.length));
  const end = () => tool('end_call', { outcome: 'done', agreed: 'yes' });

  it('가능하다는 분명한 답에는 모델 없이 바로 되읽고, 되읽는 중의 맞장구에는 멈추지 않는다', async () => {
    const { c, running, playing, release } = await booking(end);
    await c.say('네, 가능합니다');
    await Promise.race([playing, running]);
    expect(c.seen).toEqual([]);
    await c.say('네 맞아요', 1400);
    release();
    await c.waitLine(READ_BACK);
    await c.say('네');
    await running;
    expect(c.seen).toEqual([]);
    expect((await pickleSaid(c)).filter((t) => t.startsWith('확인할게요'))).toEqual([READ_BACK]);
    expect((await c.read()).result).toMatchObject({ agreed: 'yes', ...BOOK });
  });

  it('모델이 3초 걸려도 짧은 말을 따로 내지 않고, 기다리는 동안의 맞장구는 되읽기의 답으로 치지 않는다', async () => {
    let turns = 0;
    const { c, running, release } = await booking(() => (++turns === 1 ? tool('confirm_back', BOOK) : end()));
    release();
    const slowTurn = c.clock.waitFor(3000);
    await c.say('그럼 그 시간에 오시면 돼요');
    await slowTurn;
    await c.say('네 맞아요');
    const before = await pickleSaid(c);
    await c.clock.advance(3000);
    await c.waitLine(READ_BACK);
    expect((await pickleSaid(c)).slice(before.length)).toEqual([READ_BACK]);
    expect(turns).toBe(1);
    await c.leave();
    await running;
  });

  it('되읽는 중의 「아니요」에는 멈춘다', async () => {
    const { c, running, playing } = await booking(end);
    await c.say('네, 가능합니다');
    await Promise.race([playing, running]);
    const last = c.elapse(3000);
    await c.say('아니요');
    await last;
    await running;
    expect(await pickleSaid(c)).not.toContain(READ_BACK);
    expect((await c.read()).result).toMatchObject({ agreed: 'unclear' });
  });

  it('되읽은 뒤 8초 조용하면 「여보세요?」와 되읽기를 한 번 더 하고, 그래도 조용하면 끝낸다', async () => {
    const { c, running, release } = await booking(end);
    release();
    await c.say('네, 가능합니다');
    await c.waitLine(READ_BACK);
    let ended = false;
    void running.then(() => (ended = true));
    // DB 왕복을 끼워, 시계가 저장을 앞질러 하트비트가 연결 풀에 쌓이지 않게 한다.
    while (!ended) {
      await c.clock.advance(500);
      await c.read();
    }
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', result: { agreed: 'unclear' } });
    expect((await pickleSaid(c)).slice(-5)).toEqual([READ_BACK, HELLO_CHECK_TEXT, READ_BACK, HELLO_CHECK_TEXT, REAL_BYE_TEXT]);
  });

  it.each([
    ['전화한 곳의 이름을 대면 모델 없이', '네 치과입니다', () => ars('1'), 1],
    ['그 밖의 말은 모델이 사람이라고 하면', '무엇을 도와드릴까요 손님 말씀하세요', human, 2],
  ])('번호를 누른 뒤 %s 첫 문장과 용건을 바로 잇는다', async (_name, heard, second, checks) => {
    let asked = 0;
    const c = await setup({ row: { purpose: '진료 예약' }, model: () => (++asked === 1 ? ars('1') : second()) });
    const { running } = await c.answer();
    await c.say('예약은 1번을 눌러 주세요');
    await c.line.pressed;
    await c.say(heard);
    // 상대의 대답을 기다리지 않는다.
    await c.waitLine('가능할까요?');
    expect((await pickleSaid(c)).slice(0, 3)).toEqual(['(1번 누름)', GREETING, '진료 예약 부탁드려요.']);
    expect(asked).toBe(checks);
    await c.leave();
    await running;
  });

  it('말머리만 온 문장은 이어 말할 소리가 준비된 뒤에 함께 튼다', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const c = await setup({ model: (last) => (last.includes('몇 분') ? streamedSay(['{"text":"네, 다름이 아니라…', ' 두 분 예약이에요."}'], gate) : textReply(OPENING)) });
    let plays = 0;
    const join = c.deps.transport.join.bind(c.deps.transport);
    c.deps.transport.join = async (room, identity) => {
      const session = await join(room, identity);
      if (identity === 'sip-peer') return session;
      const play = session.play.bind(session);
      session.play = (source, signal) => ((plays += 1), play(source, signal));
      return session;
    };
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    const before = plays;
    await c.say('몇 분이세요');
    while (!c.tts.spoken.includes('네, 다름이 아니라…')) await new Promise((resolve) => setImmediate(resolve));
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(plays).toBe(before);
    release();
    await c.waitLine('두 분 예약이에요.');
    expect(await pickleSaid(c)).toContain('네, 다름이 아니라…');
    await c.leave();
    await running;
  });
});

describe('양쪽이 조용할 때', () => {
  const pickleSaid = async (c: Awaited<ReturnType<typeof setup>>) => (await c.said()).filter((l) => l.startsWith('pickle:')).map((l) => l.slice('pickle:'.length));
  /** 용건 뒤 [heard] 를 듣고, 말한 뒤 `ms` 의 기다림이 걸린 통화. */
  async function after(heard: string, reply: string, ms: number) {
    const c = await setup({ model: (last) => textReply(last.includes(heard) ? reply : OPENING) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    const waiting = c.clock.waitFor(ms);
    await c.say(heard);
    await waiting;
    return { c, running };
  }

  it('우리 말 뒤에 10초 조용하면 마지막 말을 다시 하고, 한 번 더 부른 뒤 인사하고 끊는다', async () => {
    const reply = '네, 아기 의자가 필요해요.';
    const { c, running } = await after('의자요', reply, 10_000);
    for (const ms of [10_000, 8000]) {
      const next = c.clock.waitFor(8000);
      await c.clock.advance(ms);
      await next;
    }
    await c.clock.advance(8000);
    await running;
    expect((await pickleSaid(c)).slice(-5)).toEqual([reply, HELLO_CHECK_TEXT, reply, HELLO_CHECK_TEXT, REAL_BYE_TEXT]);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'not_done' });
  });

  it('마치는 인사를 하는 동안 상대가 끊어도 확정 못 함이다', async () => {
    const reply = '네, 아기 의자가 필요해요.';
    const c = await setup({ model: (last) => textReply(last.includes('의자요') ? reply : OPENING) });
    const hold = holdPlay(c);
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    let waiting = c.clock.waitFor(10_000);
    await c.say('의자요');
    await waiting;
    for (const ms of [10_000, 8000]) {
      waiting = c.clock.waitFor(8000);
      await c.clock.advance(ms);
      await waiting;
    }
    hold.arm(1);
    await c.clock.advance(8000);
    await hold.held;
    c.leave();
    hold.release();
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'not_done' });
  });

  it('상대가 기다리게 한 때에는 재촉하지 않는다', async () => {
    const { c, running } = await after('잠시만요', '네.', 2 * 60_000);
    await c.clock.advance(60_000);
    expect(await pickleSaid(c)).not.toContain(HELLO_CHECK_TEXT);
    expect((await c.read()).status).toBe('active');
    await c.leave();
    await running;
  });
});

describe('맞장구', () => {
  it('「네네」 에는 우리 말을 멈추지 않고 따로 답하지도 않는다', async () => {
    const c = await setup({ model: (last) => textReply(last.includes('몇 분') ? '두 분이에요.' : OPENING) });
    let hold = false;
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let started!: () => void;
    const speaking = new Promise<void>((resolve) => (started = resolve));
    const join = c.deps.transport.join.bind(c.deps.transport);
    c.deps.transport.join = async (room, identity) => {
      const session = await join(room, identity);
      if (identity === 'sip-peer') return session;
      const play = session.play.bind(session);
      session.play = (source, signal) =>
        play(
          (async function* () {
            for await (const frame of source) {
              yield frame;
              if (!hold) continue;
              hold = false;
              started();
              await released;
            }
          })(),
          signal,
        );
      return session;
    };
    const { running } = await c.greeted();
    hold = true;
    await c.say('네');
    await speaking;
    await c.say('네네');
    await c.clock.advance(0);
    release();
    await c.waitLine(OPENING);
    await c.say('몇 분이세요');
    await c.waitLine('두 분이에요.');
    expect(c.seen.join(' ')).not.toContain('네네"');
    expect(c.seen).toHaveLength(1);
    await c.leave();
    await running;
  });
});

describe('되풀이와 인사', () => {
  /** 무슨 말에도 되읽기 도구를 부르는 모델. */
  async function stubborn() {
    const c = await setup({ model: () => tool('confirm_back', BOOK) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그때 됩니다');
    return { c, running };
  }
  const count = async (c: Awaited<ReturnType<typeof setup>>, text: string) => (await c.said()).filter((l) => l === `pickle:${text}`).length;
  /** 통화가 끝났거나 `n` 번째 말이 적혔다. */
  const saidTimes = async (c: Awaited<ReturnType<typeof setup>>, running: Promise<void>, text: string, n: number) => {
    let ended = false;
    void running.then(() => (ended = true));
    while (!ended && (await count(c, text)) < n) await new Promise((resolve) => setImmediate(resolve));
  };

  it('되읽은 값에 조건이 붙은 답 뒤의 「네」로는 확정하지 않는다', async () => {
    const model = (last: string) =>
      last.includes('됩니다') ? tool('confirm_back', BOOK) : last.includes('룸은') ? textReply('그건 전해 드릴게요.') : last.includes('네') ? tool('end_call', { outcome: 'done', agreed: 'yes' }, '감사합니다.') : textReply('네.');
    const c = await setup({ model });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그때 됩니다');
    await c.waitLine(READ_BACK);
    // 분류 가짜는 「잠시만」이 든 말을 보류로 본다.
    await c.say('잠시만요 그런데 룸은 따로 잡아야 해요');
    await c.waitLine('그건 전해 드릴게요.');
    await c.say('네');
    await running;
    expect((await c.read()).result).toMatchObject({ agreed: 'unclear' });
  });

  it('되읽은 뒤의 「네」는 모델에게 묻지 않고 확정하고 인사한 뒤 끊는다', async () => {
    const { c, running } = await stubborn();
    await saidTimes(c, running, READ_BACK, 1);
    await c.say('네 맞아요');
    await saidTimes(c, running, READ_BACK, 2);
    expect(await count(c, READ_BACK)).toBe(1);
    await running;
    expect(c.seen).toHaveLength(0);
    expect((await c.said()).at(-1)).toBe(`pickle:${REAL_BYE_TEXT}`);
    expect((await c.read()).result).toMatchObject({ outcome: 'done', agreed: 'yes', ...BOOK });
  });

  it('같은 조건은 두 번까지만 되읽고, 모델이 또 부르면 확정 없이 끝낸다', async () => {
    const { c, running } = await stubborn();
    for (const n of [1, 2]) {
      await saidTimes(c, running, READ_BACK, n);
      await c.say('아니 그게 아니고요');
    }
    await saidTimes(c, running, READ_BACK, 3);
    expect(await count(c, READ_BACK)).toBe(2);
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REAL_BYE_TEXT}`);
    expect((await c.read()).result).toMatchObject({ agreed: 'unclear' });
  });

  it('같은 문장은 세 번까지만 말하고 통화를 끝낸다', async () => {
    const answer = '차는 안 가져가요.';
    const c = await setup({ model: (last) => (isCheck(last) ? human() : textReply(answer)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    for (const n of [1, 2, 3, 4]) {
      await c.say('주차하세요?');
      await saidTimes(c, running, answer, n);
    }
    expect(await count(c, answer)).toBe(3);
    await running;
    expect((await c.said()).at(-1)).toBe(`pickle:${REAL_BYE_TEXT}`);
  });

  it('첫 문장은 모델 검사가 막지 않는다', async () => {
    const c = await setup({ blocks: (text) => text === GREETING });
    const { running } = await c.answer();
    await c.say('네 가짜 식당입니다');
    await Promise.race([c.waitLine(GREETING), running]);
    expect(await c.said()).toContain(`pickle:${GREETING}`);
    await c.leave();
    await running;
  });

  it('첫 문장이 끊겨 다 못 했고 말이 이어지지 않으면 한 번 더 인사한다', async () => {
    const c = await setup();
    const hold = holdReadBack(c, { mark: null, frames: 1 });
    const { running } = await c.answer();
    await c.say('네');
    await hold.playing;
    const silent = c.elapse(5000);
    // 받아 적을 것이 없는 긴 소리.
    await c.say('', 3500);
    await Promise.race([silent.then(() => c.waitLine(GREETING)), running]);
    expect(await c.said()).toContain(`pickle:${GREETING}`);
    await c.leave();
    await running;
  });
});

describe('고를 것이 없는 물음', () => {
  const asksOther = () => tool('ask_owner', { question: '다른 날짜나 시간으로 다시 잡을까요?' });
  const OTHER = '혹시 가능한 다른 날짜나 시간이 있을까요?';

  it.each(['진료 잡기', '진료 잡기. 안 되면 다른 시간을 물어봐 주세요'])('제안이 없으면 주인에게 묻지 않고 가게에 한 번 묻고, 없다고 하면 끝낸다(%s)', async (purpose) => {
    const c = await setup({ row: { purpose }, model: (last) => (/마감|없어요/.test(last) ? asksOther() : textReply(OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그날은 자리가 마감됐어요');
    await c.waitLine(OTHER);
    await c.say('다른 때도 없어요');
    await running;
    expect(await e.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.phoneCallId, c.phoneCallId))).toEqual([]);
    expect((await c.said()).filter((l) => l === `pickle:${OTHER}`)).toHaveLength(1);
    expect(await c.read()).toMatchObject({ status: 'completed', result: { outcome: 'not_done', agreed: 'no' } });
  });

  it('모델이 가게에 직접 다른 때를 물은 뒤에도 또 안 된다고 하면 모델을 기다리지 않고 끝낸다', async () => {
    const ASK = '다른 시간이나 날짜가 있을까요?';
    const c = await setup({ model: (last) => (/다른 시간도|들려줄 수 없/.test(last) ? aside('가게가 두 번 거절했다.') : textReply(last.includes('그날은') ? ASK : OPENING)) });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('죄송하지만 그날은 예약이 어렵습니다');
    await c.waitLine(ASK);
    await c.say('죄송해요. 다른 시간도 예약이 어려워요.');
    await Promise.race([running, c.waitLine(SAY_AGAIN_TEXT)]);
    expect(await c.said()).not.toContain(`pickle:${SAY_AGAIN_TEXT}`);
    await running;
    expect(await c.read()).toMatchObject({ status: 'completed', result: { outcome: 'not_done', agreed: 'no' } });
  });
});

describe('물은 것의 답', () => {
  it('모델이 만든 용건에서 카드의 때를 물었어도 된다는 답에는 모델 없이 되읽는다', async () => {
    const opening = '혹시 오후 3시에 자리가 있을까요?';
    const c = await setup({ opening });
    const { running } = await c.greeted();
    await c.say('네, 말씀하세요');
    await c.waitLine(opening);
    await c.say('네, 가능합니다');
    await c.waitLine(READ_BACK);
    expect(c.seen).toHaveLength(0);
    await c.leave();
    await running;
  });

  it('보류한 뒤의 승낙에도 모델 없이 되읽는다', async () => {
    const opening = '혹시 오후 3시에 자리가 있을까요?';
    const c = await setup({ opening });
    const { running } = await c.greeted();
    await c.say('네, 말씀하세요');
    await c.waitLine(opening);
    await c.say('아 잠시만요');
    await c.waitLine(HOLD_TEXT);
    await c.say('네, 가능합니다');
    await c.waitLine(READ_BACK);
    expect(c.seen).toHaveLength(0);
    await c.leave();
    await running;
  });

  it('보류 사이에 다른 말이 있었으면 승낙은 모델이 본다', async () => {
    const opening = '혹시 오후 3시에 자리가 있을까요?';
    const c = await setup({ opening });
    const { running } = await c.greeted();
    await c.say('네, 말씀하세요');
    await c.waitLine(opening);
    await c.say('창가는 안 돼요');
    await c.waitLine('네.');
    await c.say('잠시만요');
    await c.waitLine(HOLD_TEXT);
    const before = c.seen.length;
    await c.say('네, 가능합니다');
    while (c.seen.length === before) await new Promise((resolve) => setImmediate(resolve));
    await c.leave();
    await running;
  });

  it.each([
    ['네, 근데 창가는 안 돼요', BOOK, OPENING],
    ['4시는 가능합니다', BOOK, OPENING],
    ['네?', BOOK, OPENING],
    ['네, 가능하세요?', BOOK, OPENING],
    ['네, 가능합니다', { date: BOOK.date, times: ['15:00', '16:00'] }, OPENING],
    ['네, 가능합니다', BOOK, '1월 2일 오후 3시나 4시에 예약할 수 있을까요?'],
    ['네, 가능합니다', BOOK, '1월 2일에 예약할 수 있을까요?'],
  ])('「%s」, 카드 %j, 물은 말 「%s」 이면 모델이 본다', async (heard, terms, opening) => {
    const c = await setup({ terms, opening });
    const { running } = await c.greeted();
    await c.say('네, 말씀하세요');
    await c.waitLine(opening);
    await c.say(heard);
    await c.waitLine('네.');
    expect(c.seen).toHaveLength(1);
    await c.leave();
    await running;
  });

  it('묻지 않은 것에 답한 듯한 「가능합니다」에는 한 번만 더 묻는다', async () => {
    const c = await setup({ kind: 'ask', terms: {}, row: { purpose: '그 책 재고 확인' }, opening: '그 책이 지금 매장에 있나요?', model: () => tool('end_call', { outcome: 'done', agreed: 'unclear', answer: 'yes' }) });
    const { running } = await c.greeted('네, 서점입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:그 책이 지금 매장에 있나요?');
    await c.say('네, 가능합니다');
    await c.waitLine('pickle:다시 한번 여쭐게요. 그 책이 지금 매장에 있나요?');
    await c.say('네, 가능합니다');
    await running;
    expect((await c.said()).filter((l) => l.includes('여쭐게요'))).toHaveLength(1);
    expect((await c.read()).result).toMatchObject({ heard: expect.stringContaining('가능합니다') });
  });
});

describe('취소', () => {
  it('해 주겠다는 답에는 용건을 되풀이하지 않고 한 번 확인하고 끝낸다', async () => {
    const existing = { date: '2027-01-02', time: '15:00' };
    const c = await setup({ kind: 'cancel', terms: {}, row: { purpose: '1월 2일 진료 예약 취소 요청', existing }, model: () => textReply('1월 2일 오후 3시 예약 취소 부탁드려요.') });
    const { running } = await c.greeted('네, 바른치과입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:가능할까요?');
    await c.say('네 취소해 드릴게요');
    await c.waitLine('pickle:확인할게요. 1월 2일 토요일 오후 3시 예약을 취소해 주시는 것, 맞을까요?');
    await c.say('네 맞아요');
    await running;
    expect((await c.read()).result).toMatchObject({ outcome: 'done', agreed: 'yes' });
    expect((await c.said()).filter((l) => l.startsWith('pickle:')).join()).not.toContain('취소 부탁드려요');
  });
});

describe('남겨 달라는 내 번호', () => {
  const MINE = '01012345678';
  async function booked(shareNumber: boolean, sharedNumberHash?: string) {
    const c = await setup({ row: { shareNumber, leaveNumber: true, sharedNumberHash }, model: () => tool('confirm_back', BOOK) });
    await saveMyPhoneNumber(e.t.db, { userId: c.userId, number: MINE, secret: 'k', now: NOW });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그때 됩니다');
    await c.waitLine(READ_BACK);
    await c.say('네 맞아요');
    await running;
    return c;
  }

  it('켜고 걸면 묻지 않아도 확정 뒤 끝인사 전에 이 번호가 아닌 연락처를 한 번 말한다', async () => {
    const c = await booked(true);
    const said = await c.said();
    const redirect = 'pickle:연락은 이 번호가 아니라 010-1234-5678번으로 주세요.';
    expect(said.filter((l) => l.includes('5678'))).toEqual([redirect]);
    expect(said.indexOf(redirect)).toBeLessThan(said.indexOf(`pickle:${REAL_BYE_TEXT}`));
    expect((await c.read()).result).toMatchObject({ agreed: 'yes', numberLeft: true });
  });

  it('거는 사이에 내 번호가 바뀌었으면 승인 때 보지 못한 번호는 말하지 않는다', async () => {
    const c = await booked(true, phoneNumberHash('01099998888', 'k'));
    expect((await c.said()).join()).not.toContain('5678');
    expect((await c.read()).result).toMatchObject({ numberLeft: false });
  });

  it('끄고 걸면 번호 없이 이 번호로는 연락이 안 된다고 하고 남기지 않았다고 남긴다', async () => {
    const c = await booked(false);
    const said = await c.said();
    expect(said.join()).not.toContain('1234');
    expect(said.indexOf('pickle:지금 전화드린 이 번호는 전화와 문자를 받지 못해요.')).toBeGreaterThan(-1);
    expect(said.indexOf('pickle:지금 전화드린 이 번호는 전화와 문자를 받지 못해요.')).toBeLessThan(said.indexOf(`pickle:${REAL_BYE_TEXT}`));
    expect((await c.read()).result).toMatchObject({ agreed: 'yes', numberLeft: false });
  });
});

describe('애매한 답', () => {
  const mine = async (c: Awaited<ReturnType<typeof setup>>) => (await c.said()).filter((l) => l.startsWith('pickle:'));

  it('묻는 전화에서 맞장구만 돌아오면 말을 바꿔 한 번만 더 묻고, 답을 못 들었다고 끝낸다', async () => {
    const questions = ['재고가 있다는 말씀이 맞나요?', '그 책을 지금 살 수 있을까요?', '재고가 있다는 말씀이 맞나요?'];
    let n = 0;
    const c = await setup({ kind: 'ask', terms: {}, row: { purpose: '그 책 재고 확인' }, opening: '그 책이 지금 매장에 있나요?', model: () => textReply(questions[n++ % 3]!) });
    const { running } = await c.greeted('네, 서점입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:그 책이 지금 매장에 있나요?');
    await c.say('네 맞아요');
    await c.waitLine(`pickle:${questions[0]}`);
    await c.say('네 맞아요');
    await running;
    expect((await mine(c)).filter((l) => l.endsWith('?'))).toEqual(['pickle:그 책이 지금 매장에 있나요?', `pickle:${questions[0]}`]);
    expect((await c.read()).result).toMatchObject({ outcome: 'not_done', agreed: 'unclear', unanswered: true });
  });

  it('취소에서 같은 문장으로 다시 묻지 않는다', async () => {
    const existing = { date: '2027-01-02', time: '15:00' };
    const AGAIN = '취소해 주실 수 있을까요?';
    const c = await setup({ kind: 'cancel', terms: {}, row: { purpose: '1월 2일 진료 예약 취소 요청', existing }, model: () => textReply(AGAIN) });
    const { running } = await c.greeted('네, 바른치과입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:가능할까요?');
    await c.say('네 맞아요');
    await c.waitLine(`pickle:${AGAIN}`);
    await c.say('네 맞아요');
    await running;
    expect((await mine(c)).filter((l) => l === `pickle:${AGAIN}`)).toHaveLength(1);
    expect((await c.read()).result).toMatchObject({ unanswered: true });
  });

  it('취소에서 두 번 다 애매한데 모델이 됐다고 끝내면 답을 못 들은 것으로 남긴다', async () => {
    const existing = { date: '2027-01-02', time: '15:00' };
    let n = 0;
    const c = await setup({ kind: 'cancel', terms: {}, row: { purpose: '1월 2일 진료 예약 취소 요청', existing }, model: () => (n++ ? tool('end_call', { outcome: 'done', agreed: 'yes' }, '감사합니다.') : textReply('취소해 주실 수 있을까요?')) });
    const { running } = await c.greeted('네, 바른치과입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:가능할까요?');
    await c.say('네 맞아요');
    await c.waitLine('pickle:취소해 주실 수 있을까요?');
    await c.say('네 맞아요');
    await running;
    expect((await c.read()).result).toMatchObject({ outcome: 'not_done', agreed: 'unclear', unanswered: true });
  });

  it('「잠시만요」는 횟수에 넣지 않는다', async () => {
    let n = 0;
    const c = await setup({ kind: 'ask', terms: {}, row: { purpose: '그 책 재고 확인' }, opening: '그 책이 지금 매장에 있나요?', model: () => (n++ ? tool('end_call', { outcome: 'done', agreed: 'unclear', answer: 'yes' }, '감사합니다.') : textReply('지금 살 수 있다는 뜻일까요?')) });
    const { running } = await c.greeted('네, 서점입니다');
    await c.say('네, 말씀하세요');
    await c.waitLine('pickle:그 책이 지금 매장에 있나요?');
    await c.say('네 맞아요');
    await c.waitLine('pickle:지금 살 수 있다는 뜻일까요?');
    await c.say('아 잠시만요');
    await c.say('네 있어요');
    await running;
    expect((await c.read()).result).toMatchObject({ outcome: 'done', answer: 'yes' });
    expect((await c.read()).result).not.toHaveProperty('unanswered');
  });
});

describe('두 통을 함께', () => {
  it('말·용건·결과가 서로 섞이지 않는다', async () => {
    const one = { date: '2027-01-02', time: '15:00' };
    const two = { date: '2027-01-05', time: '11:00' };
    const model = (terms: PhoneTerms) => (last: string) => {
      if (last.includes('됩니다')) return tool('confirm_back', terms);
      if (last.includes('맞아요')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
      return textReply('네.');
    };
    const a = await setup({ terms: one, row: { purpose: '스케일링' }, model: model(one), opening: '1월 2일 오후 3시에 스케일링 될까요?' });
    const b = await setup({ terms: two, row: { purpose: '염색', label: '미용실', number: '0200000002' }, model: model(two), opening: '1월 5일 오전 11시에 염색 될까요?' });
    // 음성 에이전트 한 프로세스처럼 안내 말 묶음을 나눠 쓴다(VAD·구독기는 이미 같다).
    b.deps.phrases = a.deps.phrases;
    const calls2 = [a, b];
    const running = await Promise.all(calls2.map((c) => c.greeted()));
    await Promise.all(calls2.map((c) => c.say('네')));
    await Promise.all([a.waitLine('스케일링 될까요?'), b.waitLine('염색 될까요?')]);
    await a.say('세 시 됩니다');
    await b.say('열한 시 됩니다');
    await Promise.all([a.waitLine(READ_BACK), b.waitLine('확인할게요. 1월 5일 화요일 오전 11시 예약 부탁드려요. 맞을까요?')]);
    await Promise.all(calls2.map((c) => c.say('네 맞아요')));
    await Promise.all(running.map((r) => r.running));

    expect((await a.read()).result).toMatchObject({ outcome: 'done', ...one });
    expect((await b.read()).result).toMatchObject({ outcome: 'done', ...two });
    const [linesA, linesB] = [(await a.said()).join(), (await b.said()).join()];
    expect(linesA).not.toMatch(/11:00|1월 5일|열한 시/);
    expect(linesB).not.toMatch(/15:00|1월 2일|세 시/);
    expect(a.seen.join()).not.toMatch(/염색|열한 시|11:00/);
    expect(b.seen.join()).not.toMatch(/스케일링|세 시|15:00/);
  });
});

describe('이 번호로 연락할 수 없는 통화', () => {
  /** 상대의 말 하나에 모델이 [reply] 를 하고, 다음 말에 끝낸다. */
  async function talk(heard: string, reply: string, o: Parameters<typeof setup>[0] = {}) {
    const c = await setup({ model: (last) => (last.includes(heard) ? textReply(reply) : last.includes('그만요') ? tool('end_call', { outcome: 'not_done', agreed: 'unclear' }) : textReply(OPENING)), ...o });
    const { running } = await c.greeted();
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say(heard);
    await c.waitLine(reply.split(/(?<=[.?]) /).at(-1)!);
    return { c, running };
  }
  const end = async (t: Awaited<ReturnType<typeof talk>>, last = '네 그만요') => {
    await t.c.say(last);
    await t.running;
    return { card: await redials(t.c), result: (await t.c.read()).result as PhoneResult };
  };

  it('연락·문자를 하겠다면 받지 못한다고 바로잡고, 알아보고 연락 준다면 언제 다시 걸지 묻는다', async () => {
    const t = await talk('알아보고 연락 줄게요', '이 번호로는 받지 못해요. 언제쯤 다시 전화드리면 될까요?');
    await t.c.say('내일 오후 두 시쯤이요');
    await t.c.waitLine(OPENING);
    const { result, card } = await end(t);
    expect(result.callback).toContain('내일 오후 두 시쯤이요');
    expect(card).toEqual([expect.objectContaining({ status: 'awaiting_approval' })]);
  });

  // 둘째 말은 낱말로는 걸러지지 않아 분류 모델이 판정한다.
  it.each(['연락처 좀 남겨 주세요', '어디로 연락드리면 돼요?'])('번호를 끈 예약에서 번호를 물어 못 정하면 까닭을 남기고 다시 걸 카드를 올린다: %s', async (asked) => {
    const t = await talk(asked, '번호는 알려 드릴 수 없어요. 이 번호로는 연락을 받지 못해요.');
    const { result, card } = await end(t);
    expect(result).toMatchObject({ outcome: 'not_done', numberAsked: true });
    expect(card).toEqual([expect.objectContaining({ status: 'awaiting_approval', disclose: [] })]);
  });

  it.each(['세 시 이후에 다시 전화 주세요', '아니 퇴근하고 전화하라고 전해 줘'])('전하기의 대답과 다시 전화해 달라는 말이 결과에 남고 다시 걸 카드가 붙는다: %s', async (later) => {
    const t = await talk(later, '네, 전할게요.', { kind: 'tell', terms: {} });
    const { result, card } = await end(t);
    expect(result.heard).toContain(later);
    expect(result.callback).toContain(later);
    expect(card).toHaveLength(1);
  });

  it('질문을 다 쓰면 다시 연락하겠다고 하지 않고, 답을 못 받고 끊을 때는 예약을 잡지 말아 달라고 한다', async () => {
    expect(QUESTION_LIMIT_TEXT + SORRY_TEXT).not.toMatch(/다시|연락드/);
    const { c, running } = await asking();
    await c.clock.advance(120_000);
    await running;
    expect((await c.said()).slice(-2)).toEqual([`pickle:${REAL_LATER_TEXT}`, `pickle:${NO_BOOKING_YET_TEXT}`]);
  });

  it('되읽기를 옮긴 말로 할 수 없으면 짧은 말을 하고 확정하지 않는다', async () => {
    const c = await setup({
      terms: { ...BOOK, language: 'en' },
      never: '[English] 확인할게요',
      model: (last) => {
        if (last.includes('됩니다')) return tool('confirm_back', BOOK);
        if (last.includes('맞아요')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
        return textReply(OPENING);
      },
    });
    const { running } = await c.greeted('Hello?');
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('그때 됩니다');
    await c.waitLine(UNSPOKEN.en);
    await c.say('네 맞아요');
    // 한 번 더 읽으려 해도 짧은 말이고, 그다음 말에는 확정 없이 끝낸다.
    await vi.waitFor(async () => expect((await c.said()).filter((l) => l.endsWith(UNSPOKEN.en))).toHaveLength(2));
    await c.say('네');
    await running;
    expect(await c.said()).not.toContain(`pickle:${READ_BACK}`);
    expect((await c.read()).result).toMatchObject({ agreed: 'unclear' });
  });

  it('옮기지 못한 문장은 말했다고 남기지 않는다', async () => {
    const c = await setup({ terms: { ...BOOK, language: 'en' }, blocks: (text) => text.startsWith('[English] 비밀'), model: (last) => textReply(last.includes('몇 명') ? '비밀번호는 알려 드릴 수 없어요.' : OPENING) });
    const { running } = await c.greeted('Hello?');
    await c.say('네');
    await c.waitLine(OPENING);
    await c.say('몇 명이세요?');
    await c.waitLine(UNSPOKEN.en);
    expect((await c.said()).join('\n')).not.toContain('비밀번호는');
    c.leave();
    await running;
  });
});
