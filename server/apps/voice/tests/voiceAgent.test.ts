import { storeLimits } from '@pickle/events/testing';
import { BYE_TEXT } from '../src/turn.js';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { calls, messages, usageTickets, usageWindows, users, serverLimits } from '@pickle/db';
import { closeCall } from '@pickle/events';
import { CALL_LIMITS, loadCallSettings, loadUsageSettings, type CallEndReason } from '@pickle/protocol';
import { userIdentity, type RoomSession, type SpeechToText, type TextToSpeech } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps, voiceConcurrency } from '../src/agent.js';
import { selectTextToSpeech } from '../src/tts.js';
import { PHRASES } from '../src/conversation.js';
import { USAGE_BYE_TEXT } from '../src/turn.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import { loudness, ManualClock, quiet, tone } from './voiceHelpers.js';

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
  it.each([
    ['en', 'en', 'en-US-AriaNeural'],
    ['ja', 'ja', 'ja-JP-NanamiNeural'],
    ['zh-Hant', 'zh', 'zh-TW-HsiaoChenNeural'],
    ['tr', 'tr', 'tr-TR-EmelNeural'],
  ] as const)('%s 사용자의 통화는 그 말로 듣고, 정해 둔 말까지 그 언어의 목소리로 말한다', async (locale, heard, voice) => {
    const spoken: Array<[string, string | null]> = [];
    const stt = new StubSpeechToText();
    const stub = new StubTextToSpeech();
    const tts: TextToSpeech = { voices: () => stub.voices(), synth: (text, v, signal) => (spoken.push([text, v]), stub.synth(text, v, signal)) };
    // 서버가 정해 둔 답.
    const c = await setup({ speech: () => ({ stt, tts }), turn: async function* () { yield BYE_TEXT; } });
    await e.t.db.update(users).set({ locale }).where(eq(users.id, c.userId));
    const user = await c.joinUser();
    const done = c.run();
    await c.changed('active');
    stt.say('hello');
    await speak(user, tone(800), quiet(700));
    await c.bubbles(2);
    await c.close('user');
    await done;
    expect(stt.opened).toEqual([heard]);
    expect(new Set(spoken.map(([, v]) => v))).toEqual(new Set([voice]));
    expect(spoken.map(([text]) => text).filter((text) => /[가-힣]/.test(text))).toEqual([]);
  });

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

  it('인식 연결이 열리기 전에 끝난 통화도 그 연결을 닫는다', async () => {
    let opened!: () => void;
    const gate = new Promise<void>((resolve) => (opened = resolve));
    const close = vi.fn();
    const stt: SpeechToText = { open: async (lang) => (await gate, { ...(await new StubSpeechToText().open(lang)), close }) };
    const c = await setup({ speech: () => ({ stt, tts: new StubTextToSpeech() }) });
    await c.joinUser();
    const done = c.run();
    await c.changed('active');
    await c.close('user');
    await done;
    opened();
    await vi.waitFor(() => expect(close).toHaveBeenCalled());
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

describe('통화 시간과 사용량(명세 21 §3)', () => {
  const limit = (dailyUnits: number, callMinuteUnits = 50_000) => ({ ...loadUsageSettings({}), dailyUnits, callMinuteUnits });
  const used = async (userId: string) => (await e.t.db.select({ used: usageWindows.used }).from(usageWindows).where(eq(usageWindows.userId, userId)))[0]?.used ?? 0;
  const until = async (done: () => boolean | Promise<boolean>) => {
    while (!(await done())) await new Promise((resolve) => setImmediate(resolve));
  };
  /** 통화에 들어가 첫 셈이 걸릴 때까지. `left` 는 남은 시간. */
  async function talking(c: Awaited<ReturnType<typeof setup>>, left: number) {
    const user = await c.joinUser();
    // 안내 말은 미리 만들어 두므로, 말했는지는 들린 소리로 본다. 사용자가 말하지 않는 통화다.
    const heard = { samples: 0 };
    user.onAudio((pcm) => void (heard.samples += pcm.length));
    const planned = c.clock.waitFor(left);
    const done = c.run();
    await planned;
    /** 1분을 당기고 남은 시간을 다시 잡을 때까지. */
    const minute = async (next: number) => {
      const replanned = c.clock.waitFor(next);
      await c.clock.advance(60_000);
      await replanned;
    };
    return { done, minute, heard };
  }

  // 2분 30초짜리 한도. 남은 시간을 다시 잡는 타이머(30초)는 1분 셈의 타이머와 겹치지 않는다.
  it('남은 사용량만큼 통화하고, 1분마다 더하며, 1분 전에 알리고 끊는다', async () => {
    const c = await setup({ usage: limit(125_000) });
    const { done, minute, heard } = await talking(c, 150_000);
    await minute(90_000);
    expect(await used(c.userId)).toBe(50_000);
    expect(heard.samples).toBe(0);
    await c.clock.advance(30_000);
    await until(() => heard.samples > 0);
    const last = c.clock.waitFor(30_000);
    await c.clock.advance(30_000);
    await last;
    expect((await c.status()).status).toBe('active');
    await c.clock.advance(30_000);
    await done;
    expect(c.clock.now()).toBe(150_000);
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'usage_exhausted' });
    expect(c.tts.spoken).toContain(USAGE_BYE_TEXT);
    // 마지막 30초는 1분으로 올린다.
    expect(await used(c.userId)).toBe(150_000);
  });

  it('중간에 끊으면 1분 미만을 올려 더한다', async () => {
    const c = await setup({ usage: limit(500_000) });
    const { done, minute } = await talking(c, 600_000);
    await minute(540_000);
    await c.clock.advance(30_000);
    await c.close('user');
    await done;
    expect(await used(c.userId)).toBe(100_000);
  });

  it('티켓 자동 사용이 켜져 있으면 알리지 않고 한 장을 써서 이어 간다', async () => {
    const c = await setup({ usage: limit(125_000) });
    await e.t.db.update(users).set({ ticketAuto: true }).where(eq(users.id, c.userId));
    await e.t.db.insert(usageTickets).values({ userId: c.userId, reason: 'onboarding', seq: 0 });
    const { done, minute, heard } = await talking(c, 150_000);
    await minute(90_000);
    await c.clock.advance(30_000);
    const last = c.clock.waitFor(30_000);
    await c.clock.advance(30_000);
    await last;
    await c.clock.advance(30_000);
    await until(async () => (await used(c.userId)) === 0);
    expect((await c.status()).status).toBe('active');
    expect(heard.samples).toBe(0);
    await c.close('user');
    await done;
  });

  it('저장한 통화 한 번의 길이를 1분 안에 따른다. 걸린 통화는 시작할 때의 값이다', async () => {
    const passMinute = () => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
    try {
      await storeLimits(e.t.db, { callMaxMinutes: 2 });
      passMinute();
      const c = await setup({ usage: limit(10_000_000, 0), callMaxMs: null });
      const { done } = await talking(c, 120_000);
      await storeLimits(e.t.db, { callMaxMinutes: 5 });
      passMinute();
      await c.clock.advance(120_000);
      await done;
      expect(await c.status()).toEqual({ status: 'ended', endReason: 'max_length' });
    } finally {
      vi.useRealTimers();
      await e.t.db.delete(serverLimits);
    }
  });

  it('동시 통화를 1 로 띄워도 에이전트가 함께 받는 수는 거기에 묶이지 않는다', () => {
    expect(voiceConcurrency(loadCallSettings({ CALLS_MAX_CONCURRENT: '1' }))).toBeGreaterThanOrEqual(1000);
  });

  it('사용량이 넉넉해도 2시간에 끊는다', async () => {
    const c = await setup({ usage: limit(10_000_000, 0) });
    const { done, heard } = await talking(c, 7_200_000);
    await c.clock.advance(7_200_000 - 1);
    expect((await c.status()).status).toBe('active');
    await c.clock.advance(1);
    await done;
    expect(await c.status()).toEqual({ status: 'ended', endReason: 'max_length' });
    expect(heard.samples).toBeGreaterThan(0);
  });
});
