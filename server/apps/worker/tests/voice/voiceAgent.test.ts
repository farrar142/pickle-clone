import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { calls, messages } from '@pickle/db';
import { closeCall } from '@pickle/events';
import { CALL_LIMITS, loadCallSettings, type CallEndReason } from '@pickle/protocol';
import { userIdentity, type RoomSession, type SpeechToText, type TextToSpeech } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps } from '../../src/voice/agent.js';
import { selectTextToSpeech } from '../../src/voice/tts.js';
import { PHRASES } from '../../src/voice/conversation.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';
import { loudness, ManualClock, quiet, tone } from '../voiceHelpers.js';

const FIXED_REPLY = '네, 듣고 있어요.';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

async function setup(over: Partial<AgentDeps> = {}) {
  const userId = await newSettingUser(e);
  const [row] = await e.t.db.insert(calls).values({ userId, kind: 'user' }).returning({ id: calls.id, createdAt: calls.createdAt });
  const callId = row!.id;
  const transport = new LoopbackTransport();
  const stt = new StubSpeechToText();
  const tts = new StubTextToSpeech();
  const clock = new ManualClock();
  const events = await collectEvents(e, userId);
  const base = { db: e.t.db, redis: e.redis, now: () => row!.createdAt, router: createModelRouter(loadLlmConfig({})), queues: e.queues };
  const deps: AgentDeps = {
    ...base,
    clock,
    transport,
    speech: () => ({ stt, tts }),
    detector: () => loudness,
    turn: async function* () {
      yield FIXED_REPLY;
    },
    subscriber: e.subscriber,
    phrases: new PhraseCache(),
    ...over,
  };
  const stopping = new AbortController();
  const joinUser = () => transport.join(callId, userIdentity(userId));
  const run = () => runCall(deps, { callId, userId }, stopping.signal);
  const status = async () => (await e.t.db.select({ status: calls.status, endReason: calls.endReason }).from(calls).where(eq(calls.id, callId)))[0]!;
  /** 통화가 그 상태라는 이벤트까지. */
  const changed = (to: string) => events.until(() => events.got.find((v) => v.type === 'call.changed' && (v.payload as { status: string }).status === to));
  const bubbles = (n: number) => events.until(() => events.got.filter((v) => v.type === 'message.created').length >= n);
  const close = (reason: CallEndReason) => closeCall(deps, callId, reason, Date.now());
  return { close, userId, callId, stt, tts, clock, events, deps, stopping, joinUser, run, status, changed, bubbles };
}

async function speak(user: RoomSession, ...parts: Int16Array[]) {
  await user.play(
    (async function* () {
      yield* parts;
    })(),
    new AbortController().signal,
  );
}

describe('음성 에이전트', () => {
  it('방에 들어가 말을 듣고 고정 문구로 답하며 말풍선 둘을 남긴다', async () => {
    const c = await setup();
    const user = await c.joinUser();
    let samples = 0;
    user.onAudio((pcm) => void (samples += pcm.length));
    const done = c.run();
    await c.changed('active');
    c.stt.say('내 말 들려');
    await speak(user, tone(800), quiet(700));
    await c.bubbles(2);
    const rows = await e.t.db.select().from(messages).where(eq(messages.userId, c.userId)).orderBy(messages.seq);
    expect(rows.map((r) => [r.role, r.clientId, r.body])).toEqual([
      ['user', `call:${c.callId}:1`, { text: '내 말 들려', voice: { callId: c.callId } }],
      ['pickle', `call:${c.callId}:1:reply`, { text: FIXED_REPLY, voice: { callId: c.callId } }],
    ]);
    expect(samples).toBeGreaterThan(0);
    await c.close('user');
    await done;
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'user' });
  });

  it('시험용 글은 인식 없이 말이 된다', async () => {
    let type!: (text: string) => void;
    let listening!: () => void;
    const ready = new Promise<void>((r) => (listening = r));
    const c = await setup({
      typed: async (_id, onText) => {
        type = onText;
        listening();
        return async () => {};
      },
    });
    await c.joinUser();
    const done = c.run();
    await ready;
    type('글로 말함');
    await c.bubbles(2);
    await c.close('user');
    await done;
  });

  it('통화 시작의 안내 말 미리 만들기가 늦어도 답은 바깥 목소리이고, 연결을 하나만 더 연다', async () => {
    const asked: string[] = [];
    const outside: TextToSpeech = {
      voices: async () => [],
      async *synth(text, _voice, signal) {
        asked.push(text);
        if (text !== FIXED_REPLY) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
        yield new Int16Array(2400);
      },
    };
    const mac = new StubTextToSpeech();
    const tts = selectTextToSpeech(loadCallSettings({}), mac, outside);
    const stt = new StubSpeechToText();
    const c = await setup({ speech: () => ({ stt, tts }) });
    const user = await c.joinUser();
    const done = c.run();
    await c.changed('active');
    stt.say('내 말 들려');
    await speak(user, tone(800), quiet(700));
    await c.bubbles(2);
    expect(asked).toHaveLength(2);
    expect(asked).toContain(FIXED_REPLY);
    expect(mac.spoken).toEqual([]);
    await c.close('user');
    await done;
  });

  it('통화가 끝나면 안내 말 미리 만들기를 끊어 합성 자리를 놓고, 끊긴 것은 담지 않는다', async () => {
    const asked: AbortSignal[] = [];
    let started!: () => void;
    const first = new Promise<void>((resolve) => (started = resolve));
    // 게이트웨이 어댑터처럼, 끊기면 그때까지의 소리만 주고 조용히 끝난다.
    const tts: TextToSpeech = {
      voices: async () => [],
      async *synth(_text, _voice, signal) {
        asked.push(signal);
        started();
        yield new Int16Array(2400);
        await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
      },
    };
    const c = await setup({ speech: () => ({ stt: new StubSpeechToText(), tts }) });
    await c.joinUser();
    const done = c.run();
    await c.changed('active');
    await first;
    await c.close('user');
    await done;
    expect(asked.map((s) => s.aborted)).toEqual([true]);
    await c.deps.phrases.prepare(tts, null, []);
    expect(asked).toHaveLength(1);
    // 끊긴 문구는 담지 않았으니 다음에 다시 만든다.
    const again = c.deps.phrases.prepare(new StubTextToSpeech(), null, [PHRASES.listening]);
    await again;
    expect((await c.deps.phrases.get(tts, null, PHRASES.listening)).length).toBeGreaterThan(1);
  });

  it('게이트웨이가 꺼졌으면 안내를 틀고 voice_unavailable 로 닫는다', async () => {
    const down: SpeechToText = { open: async () => Promise.reject(new Error('ECONNREFUSED')) };
    const tts = new StubTextToSpeech();
    const c = await setup({ speech: () => ({ stt: down, tts }) });
    await c.joinUser();
    await c.run();
    expect(tts.spoken).toContain(PHRASES.unavailable);
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'voice_unavailable' });
  });

  it('종료 신호를 받으면 안내하고 restart 로 닫는다', async () => {
    const c = await setup();
    await c.joinUser();
    const done = c.run();
    await c.changed('active');
    c.stopping.abort();
    await done;
    expect(c.tts.spoken).toContain(PHRASES.restart);
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'restart' });
  });

  it('40초 안에 사람이 안 들어오면 not_joined', async () => {
    const c = await setup();
    const armed = c.clock.waitFor(CALL_LIMITS.joinMs);
    const done = c.run();
    await armed;
    await c.clock.advance(CALL_LIMITS.joinMs);
    await done;
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'not_joined' });
  });

  it('사람이 끊기고 15초 안에 안 돌아오면 lost', async () => {
    const c = await setup();
    const user = await c.joinUser();
    const done = c.run();
    await c.changed('active');
    const armed = c.clock.waitFor(CALL_LIMITS.reconnectMs);
    await user.leave();
    await armed;
    await c.clock.advance(CALL_LIMITS.reconnectMs);
    await done;
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'lost' });
  });

  it('api 가 끝낸 통화는 따라 나온다', async () => {
    const c = await setup();
    await c.joinUser();
    const done = c.run();
    await c.changed('active');
    await c.close('phone');
    await done;
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'phone' });
  });
});
