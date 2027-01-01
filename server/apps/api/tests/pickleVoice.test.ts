import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickles, users } from '@pickle/db';
import { EDGE_VOICES, loadCallSettings, type CallVoice } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const enabled = {
  CALLS_ENABLED: '1',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test',
  LIVEKIT_URL: 'ws://livekit:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  VOICE_API_URL: 'http://voice.test',
  VOICE_API_TOKEN: 'token',
};

/** 목록만 내는 가짜 어댑터. `list` 를 바꾸면 어댑터의 목소리가 바뀐 것이다. */
const adapter = (list: readonly CallVoice[]) => {
  const tts: TextToSpeech & { list: CallVoice[] | null } = {
    list: list as CallVoice[] | null,
    voices: async () => {
      if (!tts.list) throw new Error('닿지 않는다');
      return [...tts.list];
    },
    async *synth() {},
  };
  return tts;
};

const open = async (env: Record<string, string>, tts = adapter(EDGE_VOICES)) => createHarness({}, { calls: loadCallSettings(env), previewTts: tts });

const user = async (h: Harness) => {
  const s = await newSession(h);
  await h.t.db.insert(pickles).values({ userId: s.user.id }).onConflictDoNothing();
  const call = (method: 'GET' | 'PUT', payload?: object) => h.app.inject({ method, url: '/v1/pickle/voice', headers: bearer(s), ...(payload ? { payload } : {}) });
  const saved = async () => (await h.t.db.select({ voice: pickles.voice }).from(pickles).where(eq(pickles.userId, s.user.id)))[0]!.voice;
  const speaks = (locale: 'zh-Hant' | 'tr') => h.t.db.update(users).set({ locale }).where(eq(users.id, s.user.id));
  return { call, saved, speaks };
};

describe('통화 목소리', () => {
  let on: Harness;
  let off: Harness;
  let swap: Harness;
  const swapped = adapter(EDGE_VOICES);
  beforeAll(async () => {
    [on, off, swap] = await Promise.all([open(enabled), open({}), open(enabled, swapped)]);
  });
  afterAll(async () => {
    await Promise.all([on.close(), off.close(), swap.close()]);
  });

  it('목록을 주고 고른 것을 저장한다', async () => {
    const me = await user(on);
    const first = (await me.call('GET')).json();
    expect(first.voices.map((v: { label: string }) => v.label)).toEqual(['선히', '인준']);
    expect(first.voice).toBe('ko-KR-SunHiNeural');
    expect((await me.call('PUT', { voice: 'ko-KR-InJoonNeural' })).json()).toEqual({ voice: 'ko-KR-InJoonNeural' });
    expect(await me.saved()).toBe('ko-KR-InJoonNeural');
    expect((await me.call('GET')).json().voice).toBe('ko-KR-InJoonNeural');
    expect((await me.call('PUT', { voice: 'ko-KR-HyunsuMultilingualNeural' })).statusCode).toBe(400);
    expect(await me.saved()).toBe('ko-KR-InJoonNeural');
  });

  it.each(['zh-Hant', 'tr'] as const)('%s 는 제 언어의 목소리로만 통화해 고를 것이 없다', async (locale) => {
    const me = await user(on);
    await me.speaks(locale);
    expect((await me.call('GET')).json()).toEqual({ voices: [], voice: null });
    expect((await me.call('PUT', { voice: 'ko-KR-InJoonNeural' })).statusCode).toBe(404);
  });

  it('통화가 꺼졌으면 고를 것이 없다', async () => {
    const me = await user(off);
    expect((await me.call('GET')).json()).toEqual({ voices: [], voice: null });
    expect((await me.call('PUT', { voice: 'ko-KR-InJoonNeural' })).statusCode).toBe(404);
  });

  it('어댑터가 준 것만 보이고, 고른 목소리가 사라지면 기본 목소리로 돌리고 한 번 알린다', async () => {
    const me = await user(swap);
    await me.call('PUT', { voice: 'ko-KR-InJoonNeural' });

    // 어댑터가 답하지 않을 때는 저장한 것을 버리지 않는다.
    swapped.list = null;
    expect((await me.call('GET')).json()).toEqual({ voices: [], voice: null });
    expect(await me.saved()).toBe('ko-KR-InJoonNeural');

    swapped.list = [{ id: 'Yuna', label: 'Yuna' }, { id: 'Jian', label: 'Jian' }];
    expect((await me.call('GET')).json()).toEqual({ voices: swapped.list, voice: 'Yuna', reset: true });
    expect(await me.saved()).toBeNull();
    expect((await me.call('GET')).json()).toEqual({ voices: swapped.list, voice: 'Yuna' });

    // 하나뿐이면 줄을 감추되, 사라진 것은 알린다.
    await me.call('PUT', { voice: 'Jian' });
    swapped.list = [{ id: 'Yuna', label: 'Yuna' }];
    expect((await me.call('GET')).json()).toEqual({ voices: [], voice: null, reset: true });
  });
});
