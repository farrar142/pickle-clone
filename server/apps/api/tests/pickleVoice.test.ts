import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pickles } from '@pickle/db';
import { loadCallSettings } from '@pickle/protocol';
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

const open = async (env: Record<string, string>) => createHarness({}, { calls: loadCallSettings(env) });

const user = async (h: Harness) => {
  const s = await newSession(h);
  await h.t.db.insert(pickles).values({ userId: s.user.id }).onConflictDoNothing();
  const call = (method: 'GET' | 'PUT', payload?: object) => h.app.inject({ method, url: '/v1/pickle/voice', headers: bearer(s), ...(payload ? { payload } : {}) });
  const saved = async () => (await h.t.db.select({ voice: pickles.voice }).from(pickles).where(eq(pickles.userId, s.user.id)))[0]!.voice;
  return { call, saved };
};

describe('통화 목소리', () => {
  let on: Harness;
  let off: Harness;
  let mac: Harness;
  beforeAll(async () => {
    [on, off, mac] = await Promise.all([open(enabled), open({}), open({ ...enabled, VOICE_TTS_PROVIDER: 'mac' })]);
  });
  afterAll(async () => {
    await Promise.all([on.close(), off.close(), mac.close()]);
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

  it('통화가 꺼졌거나 mac 합성이면 고를 것이 없다', async () => {
    for (const h of [off, mac]) {
      const me = await user(h);
      expect((await me.call('GET')).json()).toEqual({ voices: [], voice: null });
      expect((await me.call('PUT', { voice: 'ko-KR-InJoonNeural' })).statusCode).toBe(404);
    }
  });
});
