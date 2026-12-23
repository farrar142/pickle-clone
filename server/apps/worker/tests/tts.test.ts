// 합성 고르기·mac 으로 갈아타기·mp3 풀기(명세 07 §10). 바깥은 부르지 않는다.
import { loadCallSettings } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';
import { StubTextToSpeech } from '@pickle/voice/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EdgeTextToSpeech, escapeSsml } from '../src/voice/edge.js';
import { FallbackTextToSpeech, FIRST_SOUND_MS, selectTextToSpeech, STALL_MS, VoiceUnavailableError, withVoice } from '../src/voice/tts.js';

const edge = loadCallSettings({});
const never = () => new AbortController().signal;

/** 정해 둔 대로 소리를 내는 바깥 합성. `hang` 은 끊길 때까지 조용하다. */
function outsideTts(...script: Array<number | 'hang' | 'fail'>) {
  const calls: Array<{ text: string; signal: AbortSignal }> = [];
  const tts: TextToSpeech = {
    voices: async () => [{ id: 'o', label: '바깥' }],
    async *synth(text, _voice, signal) {
      calls.push({ text, signal });
      for (const step of script) {
        if (step === 'fail') throw new Error('blocked');
        if (step === 'hang') await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()));
        else yield new Int16Array(step);
      }
    },
  };
  return { tts, calls };
}

async function collect(stream: AsyncIterable<Int16Array>): Promise<number[]> {
  const lengths: number[] = [];
  for await (const frame of stream) lengths.push(frame.length);
  return lengths;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('selectTextToSpeech', () => {
  it('비어 있으면 바깥, mac 이면 mac 그대로', async () => {
    const mac = new StubTextToSpeech();
    const outside = outsideTts(7);
    expect(await collect(selectTextToSpeech(edge, mac, outside.tts).synth('안녕', null, never()))).toEqual([7]);
    expect(selectTextToSpeech(loadCallSettings({ VOICE_TTS_PROVIDER: 'mac' }), mac, outside.tts)).toBe(mac);
    expect(mac.spoken).toEqual([]);
  });

  it('바깥이 실패하면 그 문장부터 mac 이고 되돌리지 않는다', async () => {
    const mac = new StubTextToSpeech();
    const outside = outsideTts('fail');
    const tts = selectTextToSpeech(edge, mac, outside.tts);
    await collect(tts.synth('하나', null, never()));
    await collect(tts.synth('둘', null, never()));
    expect(mac.spoken).toEqual(['하나', '둘']);
    expect(outside.calls).toHaveLength(1);
  });

  it('첫 소리가 1.5초 안에 없으면 mac 으로 옮기고 바깥을 끊는다', async () => {
    const mac = new StubTextToSpeech();
    const outside = outsideTts('hang');
    const done = collect(selectTextToSpeech(edge, mac, outside.tts).synth('네', null, never()));
    await vi.advanceTimersByTimeAsync(FIRST_SOUND_MS - 1);
    expect(mac.spoken).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(await done).toEqual([2400]);
    expect(outside.calls[0]!.signal.aborted).toBe(true);
  });

  it('소리 도중에 멈춰도 그 문장을 mac 이 다시 말한다', async () => {
    const mac = new StubTextToSpeech();
    const done = collect(selectTextToSpeech(edge, mac, outsideTts(5, 'hang').tts).synth('네', null, never()));
    await vi.advanceTimersByTimeAsync(STALL_MS);
    expect(await done).toEqual([5, 2400]);
  });

  it('끼어들어 끊은 것은 실패가 아니다', async () => {
    const mac = new StubTextToSpeech();
    const outside = outsideTts('hang');
    const tts = selectTextToSpeech(edge, mac, outside.tts);
    for (let i = 0; i < 2; i++) {
      const cut = new AbortController();
      const done = collect(tts.synth('네', null, cut.signal));
      await vi.advanceTimersByTimeAsync(100);
      cut.abort();
      expect(await done).toEqual([]);
    }
    expect(mac.spoken).toEqual([]);
    expect(outside.calls).toHaveLength(2);
  });

  it('읽을 것이 없는 글로는 갈아타지 않는다', async () => {
    const outside = outsideTts(3);
    const tts = selectTextToSpeech(edge, new StubTextToSpeech(), outside.tts);
    expect(await collect(tts.synth('…', null, never()))).toEqual([]);
    expect(outside.calls).toHaveLength(0);
  });

  it('mac 까지 실패하면 voice_unavailable', async () => {
    const mac: TextToSpeech = {
      voices: async () => [],
      // eslint-disable-next-line require-yield
      async *synth() {
        throw new Error('mac down');
      },
    };
    const failed = collect(selectTextToSpeech(edge, mac, outsideTts('fail').tts).synth('네', null, never()));
    await expect(failed).rejects.toBeInstanceOf(VoiceUnavailableError);
    await expect(failed).rejects.toMatchObject({ code: 'voice_unavailable' });
  });
});

describe('EdgeTextToSpeech', () => {
  // MPEG-2 Layer III 24kHz mono 48kbps 무음 프레임: 144바이트, 576표본.
  const frame = new Uint8Array(144);
  frame.set([0xff, 0xf3, 0x64, 0xc4]);
  const mp3 = new Uint8Array(frame.length * 10);
  for (let i = 0; i < 10; i++) mp3.set(frame, i * frame.length);

  it('mp3 조각을 PCM16 24kHz 로 푼다. 모르는 목소리는 기본 목소리', async () => {
    const voices: string[] = [];
    const tts = new EdgeTextToSpeech(async function* (_text, voice) {
      voices.push(voice);
      // 조각 경계는 프레임 경계와 다르다.
      for (let i = 0; i < mp3.length; i += 100) yield mp3.subarray(i, i + 100);
    });
    const lengths = await collect(tts.synth('안녕', 'Sohee', never()));
    const samples = lengths.reduce((a, b) => a + b, 0);
    expect(samples).toBeGreaterThanOrEqual(576 * 8);
    expect(samples).toBeLessThanOrEqual(576 * 10);
    expect(voices).toEqual(['ko-KR-SunHiNeural']);
  });

  it('SSML 글을 이스케이프한다', () => {
    expect(escapeSsml('A&B <c>\u0001')).toBe('A&amp;B &lt;c&gt; ');
  });
});

it('고른 목소리는 목소리 없이 부른 문장에도 쓰고, mac 으로 갈아타면 mac 의 기본 목소리다', async () => {
  const asked: (string | null)[] = [];
  const spy = (fails: boolean): TextToSpeech => ({
    voices: async () => [],
    async *synth(_text, voice) {
      asked.push(voice);
      if (fails) throw new Error('blocked');
      yield new Int16Array(1);
    },
  });
  const tts = withVoice(new FallbackTextToSpeech(spy(true), spy(false)), 'ko-KR-InJoonNeural');
  for await (const _ of tts.synth('안녕', null, new AbortController().signal)) void _;
  expect(asked).toEqual(['ko-KR-InJoonNeural', null]);
});
