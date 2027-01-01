/** 목소리 미리 듣기(명세 18 §7). 합성은 가짜다. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EDGE_VOICES, loadCallSettings } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const calls = loadCallSettings({
  CALLS_ENABLED: '1',
  LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test',
  LIVEKIT_URL: 'ws://livekit:7880',
  LIVEKIT_API_KEY: 'key',
  LIVEKIT_API_SECRET: 'secret',
  VOICE_API_URL: 'http://voice.test',
  VOICE_API_TOKEN: 'token',
});

const said: string[] = [];
let broken = false;
const tts: TextToSpeech = {
  voices: async () => [...EDGE_VOICES],
  async *synth(_text, voice) {
    said.push(voice!);
    if (broken) throw new Error('합성 실패');
    yield Int16Array.of(1, -1);
  },
};

let h: Harness;
beforeAll(async () => {
  h = await createHarness({}, { calls, previewTts: tts });
});
afterAll(() => h.close());

describe('목소리 미리 듣기', () => {
  it('같은 목소리는 두 번 합성하지 않고, 실패한 것은 남기지 않는다', async () => {
    const me = await newSession(h);
    const get = (voice: string, lang: string) => h.app.inject({ method: 'GET', url: `/v1/pickle/voice/${voice}/preview?lang=${lang}`, headers: bearer(me) });

    broken = true;
    const failed = await get('ko-KR-SunHiNeural', 'ko');
    expect(failed.statusCode).toBe(502);
    expect(failed.json().error.message).toBe('들려주지 못했어요');
    broken = false;

    // 목소리가 한국어뿐이라 화면 언어가 달라도 같은 견본이다.
    const [first, again] = await Promise.all([get('ko-KR-SunHiNeural', 'ko'), get('ko-KR-SunHiNeural', 'en')]);
    expect(first.statusCode).toBe(200);
    expect(first.headers['content-type']).toBe('audio/wav');
    expect(first.rawPayload.subarray(0, 4).toString()).toBe('RIFF');
    expect([...first.rawPayload.subarray(44)]).toEqual([1, 0, 255, 255]);
    expect(again.rawPayload).toEqual(first.rawPayload);
    expect((await get('ko-KR-SunHiNeural', 'ja')).statusCode).toBe(200);
    expect(said).toEqual(['ko-KR-SunHiNeural', 'ko-KR-SunHiNeural']);
  });

  it('로그인하지 않았거나 모르는 목소리·언어면 합성하지 않는다', async () => {
    const me = await newSession(h);
    const before = said.length;
    const status = async (url: string, headers = bearer(me)) => (await h.app.inject({ method: 'GET', url, headers })).statusCode;
    expect(await status('/v1/pickle/voice/ko-KR-SunHiNeural/preview?lang=ko', {} as never)).toBe(401);
    expect(await status('/v1/pickle/voice/en-US-AriaNeural/preview?lang=ko')).toBe(404);
    expect(await status('/v1/pickle/voice/ko-KR-SunHiNeural/preview?lang=fr')).toBe(400);
    expect(await status('/v1/pickle/voice/ko-KR-SunHiNeural/preview')).toBe(400);
    expect(said.length).toBe(before);
  });
});
