// 실제 전화의 발신(명세 14 §7·§13): 받기 전의 침묵, `dialed_at` CAS, 울림 끝과 끊기. 회선은 시험이 답을 정한다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, phoneCalls, phoneLines, phoneUsage, users } from '@pickle/db';
import { publishEvent } from '@pickle/events';
import type { DialRequest, DialResult, PhoneLine } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps } from '../src/voice/agent.js';
import { realGreeting } from '../src/voice/phoneSession.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';
import { loudness, ManualClock } from './voiceHelpers.js';

const NOW = new Date('2026-12-23T03:00:00Z');

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => e.close());

/** 시험이 `answer` 로 답할 때까지 울린다. 끊으면 끝난다. */
class RingingLine implements PhoneLine {
  readonly dialed: DialRequest[] = [];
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
}

async function setup(row: { dialedAt?: Date } = {}) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
  const [call] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
  const callId = call!.id;
  const [phone] = await e.t.db
    .insert(phoneCalls)
    .values({ userId, practice: false, label: '치과', purpose: '진료 예약 묻기', terms: {}, number: '0200000001', status: 'dialing', callId, calledAt: NOW, ...row })
    .returning();
  const phoneCallId = phone!.id;
  await e.t.db.insert(phoneUsage).values({ callId, phoneCallId, direction: 'outbound', periodStart: NOW, reservedMinutes: 5 });
  const line = new RingingLine();
  const transport = new LoopbackTransport();
  const deps: AgentDeps = {
    db: e.t.db, redis: e.redis, now: () => NOW, queues: e.queues,
    router: {
      model: () => {
        throw new Error('model_not_expected');
      },
    },
    clock: new ManualClock(),
    transport,
    speech: () => ({ stt: new StubSpeechToText(), tts: new StubTextToSpeech() }),
    detector: () => loudness,
    turn: async function* () {},
    subscriber: e.subscriber,
    phrases: new PhraseCache(),
    sipLine: () => line,
  };
  const run = () => runCall(deps, { callId, userId }, new AbortController().signal);
  const read = async () => (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId)))[0]!;
  const callStatus = async () => (await e.t.db.select({ status: calls.status }).from(calls).where(eq(calls.id, callId)))[0]!.status;
  const said = async () => (await e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId))).map((l) => l.text);
  const usage = async () => (await e.t.db.select().from(phoneUsage).where(eq(phoneUsage.callId, callId)))[0]!;
  const cancel = async () => {
    await e.t.db.update(phoneCalls).set({ status: 'cancelled' }).where(eq(phoneCalls.id, phoneCallId));
    await publishEvent(e.t.db, e.redis, userId, 'phone.changed', { phoneCallId, status: 'cancelled' });
  };
  return { callId, line, transport, run, read, callStatus, said, usage, cancel };
}

describe('실제 전화 발신', () => {
  it('받기 전에는 말하지 않고 통화 시간을 세지 않는다. 받으면 고정한 첫 문장을 말한다', async () => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    expect(c.line.dialed).toEqual([expect.objectContaining({ number: '0200000001', room: c.callId, ringSeconds: 60, maxSeconds: 300 })]);
    expect(await c.read()).toMatchObject({ status: 'dialing', dialedAt: NOW, answeredAt: null });
    expect((await c.usage()).dialedAt).toEqual(NOW);
    expect(await c.callStatus()).toBe('starting');
    expect(await c.said()).toEqual([]);
    // 상대가 끊는 것은 SIP 참가자가 방에서 나가는 것이다.
    const peer = await c.transport.join(c.callId, 'sip-peer');
    let heard!: () => void;
    const spoke = new Promise<void>((resolve) => (heard = resolve));
    peer.onAudio(() => heard());
    c.line.answer({ kind: 'answered', participantIdentity: 'sip-peer' });
    await spoke;
    expect(await c.read()).toMatchObject({ status: 'active', answeredAt: NOW });
    await peer.leave();
    await running;
    expect(await c.said()).toEqual([realGreeting('민지')]);
    expect(await c.read()).toMatchObject({ status: 'completed', outcome: 'cut' });
    expect(c.line.hungUp).toBe(1);
  });

  it.each([
    [{ kind: 'no_answer' }, 'no_answer'],
    [{ kind: 'declined' }, 'declined'],
    [{ kind: 'failed', reason: 'auth' }, 'failed'],
  ] as const)('%o 는 %s 로 끝난다', async (result, status) => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    c.line.answer(result);
    await running;
    expect(await c.read()).toMatchObject({ status, answeredAt: null });
    expect(await c.callStatus()).toBe('ended');
    expect(await c.said()).toEqual([]);
  });

  it('울리는 동안 끊으면 참가자를 지우고 통화 중이 되지 않는다', async () => {
    const c = await setup();
    const running = c.run();
    await c.line.ringing;
    await c.cancel();
    await running;
    expect(c.line.hungUp).toBeGreaterThan(0);
    expect(await c.read()).toMatchObject({ status: 'cancelled', answeredAt: null });
  });

  it('`dialed_at` 이 있는 전화는 다시 걸지 않는다', async () => {
    const c = await setup({ dialedAt: NOW });
    await c.run();
    expect(c.line.dialed).toEqual([]);
  });
});
