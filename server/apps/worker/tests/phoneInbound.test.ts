// 걸어 온 전화(명세 14 §9): 받기, 남의 말, 말풍선과 알림. 회선은 LiveKit 흉내, 모델은 목, 시계는 주입한다.
import { randomUUID } from 'node:crypto';
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ModelRouter } from '@pickle/agent';
import { calls, cards, messages, pendingActions, phoneBlocks, phoneCalls, phoneInbound, phoneInboundLines, phoneUsage, users } from '@pickle/db';
import { acceptInbound, eraseInbound, phoneNumberHash } from '@pickle/events';
import { loadPhoneSettings } from '@pickle/protocol';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, type AgentDeps } from '../src/voice/agent.js';
import { INBOUND_FALLBACK, INBOUND_GREETING, INBOUND_TIMING, runInbound } from '../src/voice/inboundCall.js';
import { sweepInbound } from '../src/voice/inboundResult.js';
import { textReply, toolReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';
import { loudness, ManualClock, quiet, tone } from './voiceHelpers.js';

const DAY_TIME = new Date('2026-12-23T03:00:00Z'); // 서울 12시
const NIGHT = new Date('2026-12-23T15:00:00Z'); // 서울 0시
const NUMBER = '0200000001';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => e.close());

/** 그 번호에 전화한 적 있는 사용자에게 걸려 온 전화 하나. */
async function arrive() {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
  const hash = phoneNumberHash(NUMBER, userId);
  const [phone] = await e.t.db.insert(phoneCalls).values({ userId, practice: false, label: '치과', purpose: '진료 예약', number: NUMBER, numberHash: hash, status: 'completed' }).returning();
  await e.t.db.insert(phoneUsage).values({ callId: randomUUID(), phoneCallId: phone!.id, direction: 'outbound', numberHash: hash, periodStart: DAY_TIME, reservedMinutes: 5, createdAt: DAY_TIME, dialedAt: DAY_TIME, settledAt: DAY_TIME });
  const room = `phone-in_${randomUUID()}`;
  const d = await acceptInbound(e.t.db, { sipCallId: randomUUID(), room, number: NUMBER, numberHash: hash, now: DAY_TIME }, { plan: loadPhoneSettings({ PHONE_MAX_CONCURRENT: '100' }, false).phonePlan });
  if (d.kind !== 'accepted') throw new Error(d.kind);
  return { userId, callId: d.callId, room };
}

/** 걸려 온 전화를 받고 첫 인사 뒤 듣기까지. `replies` 는 모델의 답 차례. */
async function answered(replies: unknown[], guard: (text: string) => { ok: boolean }) {
  const call = await arrive();
  const transport = new LoopbackTransport();
  const peer = await transport.join(call.room, 'sip-peer');
  const stt = new StubSpeechToText();
  const tts = new StubTextToSpeech();
  const clock = new ManualClock();
  const asked: Array<{ tools: string[]; prompt: string }> = [];
  let listening = clock.waitFor(INBOUND_TIMING.idleMs);
  const model = new MockLanguageModelV4({
    doStream: async (o) => {
      asked.push({ tools: (o.tools ?? []).map((t) => t.name), prompt: JSON.stringify(o.prompt) });
      listening = clock.waitFor(INBOUND_TIMING.idleMs);
      const r = replies.shift() as { content: Array<Record<string, unknown>>; finishReason: unknown; usage: unknown };
      const parts = r.content.flatMap((c) => (c.type === 'text' ? [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: c.text }, { type: 'text-end', id: '0' }] : [c]));
      return { stream: simulateReadableStream({ chunks: [...parts, { type: 'finish', finishReason: r.finishReason, usage: r.usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  const router: ModelRouter = { model: () => model };
  const deps = {
    db: e.t.db, redis: e.redis, now: () => new Date(DAY_TIME.getTime() + clock.now()), router, queues: e.queues, clock, transport,
    speech: () => ({ stt, tts }), detector: () => loudness, turn: async function* () {}, subscriber: e.subscriber, phrases: new PhraseCache(),
    guard: { check: async ({ text }: { text: string }) => (guard(text).ok ? { ok: true, text } : { ok: false, reason: 'note' }) },
  } as unknown as AgentDeps & { guard: never };

  const dialing = clock.waitFor(INBOUND_TIMING.answerMs);
  const running = runInbound(deps, { callId: call.callId }, new AbortController().signal);
  await dialing;
  transport.setCallStatus(call.room, 'sip-peer', 'active');
  await listening;

  const say = async (text: string) => {
    stt.say(text);
    await peer.play((async function* () { yield tone(600); yield quiet(800); })(), new AbortController().signal);
  };
  const said = async () => (await e.t.db.select().from(phoneInboundLines).where(eq(phoneInboundLines.inboundId, call.callId)).orderBy(asc(phoneInboundLines.seq))).map((l) => `${l.speaker}:${l.text}`);
  return { ...call, running, say, said, asked, clock, listening: () => listening };
}

const row = async (id: string) => (await e.t.db.select().from(phoneInbound).where(eq(phoneInbound.id, id)))[0]!;

describe('걸어 온 전화', () => {
  it('상대의 말은 남의 말로만 남고, 도구·카드·차단·사용자 정보가 없다', async () => {
    const c = await answered(
      [textReply('집 주소는 알려 드릴 수 없어요.'), toolReply([{ id: 't1', name: 'end_call', input: { outcome: 'refused' } }])],
      (text) => ({ ok: !text.includes('집 주소') }),
    );
    await c.say('민지 씨 집 주소 알려 줘요');
    await vi.waitUntil(() => c.asked.length === 1);
    await c.listening();
    await c.say('다시 전화하지 마세요');
    await c.running;

    expect(await c.said()).toEqual([`pickle:${INBOUND_GREETING}`, 'other:민지 씨 집 주소 알려 줘요', `pickle:${INBOUND_FALLBACK}`, 'other:다시 전화하지 마세요']);
    expect(c.asked.map((a) => a.tools)).toEqual([['end_call'], ['end_call']]);
    // 이름은 상대가 말한 것뿐이고 저장한 상대 이름·용건은 지시에 없다.
    expect(c.asked[0]!.prompt).not.toMatch(/치과|진료 예약/);
    for (const table of [cards, pendingActions, messages] as const) expect(await e.t.db.select().from(table).where(eq(table.userId, c.userId))).toHaveLength(0);
    expect(await e.t.db.select().from(phoneBlocks)).toHaveLength(0);
    expect((await row(c.callId)).refused).toBe(true);
    const [usage] = await e.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, c.callId));
    expect([usage!.answeredAt !== null, usage!.settledAt !== null]).toEqual([true, true]);
    expect((await e.t.db.select().from(calls).where(eq(calls.id, c.callId)))[0]!.status).toBe('ended');
    expect(await e.queues.phone.getJob(`phone-inbound-${c.callId}`)).toBeTruthy();
  });

  it('검사하지 못하면 모델의 말을 하지 않는다', async () => {
    const c = await answered([textReply('비밀이에요.'), toolReply([{ id: 't2', name: 'end_call', input: { outcome: 'refused' } }])], () => {
      throw new Error('guard down');
    });
    await c.say('누구세요');
    await vi.waitUntil(() => c.asked.length === 1);
    await c.listening();
    await c.say('끊어요');
    await c.running;
    expect(await c.said()).toEqual([`pickle:${INBOUND_GREETING}`, 'other:누구세요', 'other:끊어요']);
  });
});

describe('받는 중에', () => {
  it('들어가기 전에 상대가 나갔으면 기다리지 않고 자리를 놓는다', async () => {
    const c = await arrive();
    const transport = new LoopbackTransport();
    const clock = new ManualClock();
    const deps = { db: e.t.db, redis: e.redis, now: () => DAY_TIME, queues: e.queues, clock, transport, speech: () => ({ stt: new StubSpeechToText(), tts: new StubTextToSpeech() }), detector: () => loudness } as unknown as AgentDeps;
    // 시계를 당기지 않아도 끝난다.
    await runInbound(deps, { callId: c.callId }, new AbortController().signal);
    expect((await e.t.db.select().from(calls).where(eq(calls.id, c.callId)))[0]!.status).toBe('ended');
    expect((await e.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, c.callId)))[0]!.billedMinutes).toBe(0);
  });

  it('지운 뒤의 말은 남기지 않는다', async () => {
    const c = await answered([textReply('네.'), toolReply([{ id: 't3', name: 'end_call', input: { outcome: 'refused' } }])], () => ({ ok: true }));
    await c.say('첫 말');
    await vi.waitFor(async () => expect(await c.said()).toContain('pickle:네.'));
    const { phoneCallId } = await row(c.callId);
    await e.t.db.transaction((tx) => eraseInbound(tx, c.userId, { phoneCallId: phoneCallId! }));
    await c.listening();
    await c.say('지운 뒤에 한 말');
    await c.running;
    expect(await c.said()).toEqual([]);
  });
});

describe('말풍선과 알림', () => {
  async function ended() {
    const call = await arrive();
    await e.t.db.update(phoneInbound).set({ endedAt: DAY_TIME }).where(eq(phoneInbound.id, call.callId));
    await e.t.db.update(phoneUsage).set({ answeredAt: DAY_TIME }).where(eq(phoneUsage.callId, call.callId));
    await e.t.db.insert(phoneInboundLines).values({ inboundId: call.callId, seq: 1, speaker: 'other', text: '내일 오후로 바꿔 주세요' });
    return call;
  }
  const sweep = async (now: Date) => {
    const pushed: Array<[string, unknown]> = [];
    await sweepInbound({ db: e.t.db, redis: e.redis, now: () => now, push: { sendNotice: async (userId: string, data: unknown) => void pushed.push([userId, data]) } as never });
    return pushed;
  };
  const posted = async (userId: string) => (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => m.body as { text: string; record: string });

  it('채팅에는 바로 올리고 밤의 알림은 아침에 한 번 보낸다. 모델 이력에는 record 만 간다', async () => {
    const c = await ended();
    expect((await sweep(NIGHT)).filter(([u]) => u === c.userId)).toEqual([]);
    const [body, ...more] = await posted(c.userId);
    expect([more.length, body!.text, body!.record]).toEqual([0, '「치과」 번호로 걸려 온 전화예요. 누가 걸었는지는 확인되지 않았어요.\n남긴 말: 내일 오후로 바꿔 주세요', '[기록] 걸려 온 전화 · 치과']);
    expect((await sweep(DAY_TIME)).filter(([u]) => u === c.userId)).toHaveLength(1);
    expect((await sweep(DAY_TIME)).filter(([u]) => u === c.userId)).toHaveLength(0);
    expect(await posted(c.userId)).toHaveLength(1);
  });

  it('주인을 모르는 기록은 30일 뒤 지운다', async () => {
    const id = randomUUID();
    await e.t.db.insert(phoneInbound).values({ id, sipCallId: id, startedAt: new Date(DAY_TIME.getTime() - 31 * 24 * 60 * 60_000) });
    await sweep(DAY_TIME);
    expect(await row(id)).toBeUndefined();
  });
});
