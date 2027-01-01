// 대신 거는 전화는 사용자의 언어로 말한다(명세 21 §16.8).
import { describe, expect, it } from 'vitest';
import { MockLanguageModelV4 } from 'ai/test';
import { textReply } from '../../worker/tests/computerHelpers.js';
import type { TextToSpeech } from '@pickle/voice';
import { callWords, ttsIn, UNSPOKEN, type SpokenCheck } from '../src/spokenLanguage.js';

describe('통화에서 말하는 언어', () => {
  const spoken: Array<[string, string | null]> = [];
  const tts: TextToSpeech = {
    voices: async () => [],
    async *synth(text, voice) {
      spoken.push([text, voice]);
      yield* [];
    },
  };
  const drain = async (x: AsyncIterable<unknown>) => {
    for await (const chunk of x) void chunk;
  };
  const noRouter = () => {
    throw new Error('옮기지 못함');
  };

  const pass: SpokenCheck = async (said) => said;
  const translating = (said: string) => () => ({ model: () => new MockLanguageModelV4({ doGenerate: async () => textReply(JSON.stringify({ said })) }) }) as never;

  it('한국어 통화는 그대로다', () => expect(ttsIn(tts, noRouter, 'ko', pass)).toBe(tts));

  it('번체 중국어와 튀르키예어도 그 말의 목소리로 읽는다', async () => {
    spoken.length = 0;
    await drain(ttsIn(tts, noRouter, 'zh-Hant', pass).synth('你好', null, new AbortController().signal));
    await drain(ttsIn(tts, noRouter, 'tr', pass).synth('Merhaba', null, new AbortController().signal));
    expect(spoken).toEqual([['你好', 'zh-TW-HsiaoChenNeural'], ['Merhaba', 'tr-TR-EmelNeural']]);
    spoken.length = 0;
  });

  it('한글이 없는 말은 옮기지 않고 그 언어의 목소리로 읽는다. 옮기지 못하면 짧은 정해 둔 말이다', async () => {
    const ja = ttsIn(tts, noRouter, 'ja', pass);
    await drain(ja.synth('こんにちは', null, new AbortController().signal));
    await drain(ja.synth('안녕하세요', null, new AbortController().signal));
    expect(spoken).toEqual([['こんにちは', 'ja-JP-NanamiNeural'], [UNSPOKEN.ja, 'ja-JP-NanamiNeural']]);
    spoken.length = 0;
  });

  it.each<[string, SpokenCheck]>([
    ['검사를 지나지 못하면', async () => null],
    ['검사하지 못하면', async () => Promise.reject(new Error('검사 실패'))],
  ])('옮긴 말이 %s 보내지 않는다', async (_, check) => {
    await drain(ttsIn(tts, translating('Hello'), 'en', check).synth('안녕하세요', null, new AbortController().signal));
    expect(spoken.map(([text]) => text)).toEqual([UNSPOKEN.en]);
    spoken.length = 0;
  });

  it('통화와 사용자의 언어가 같아도 한국어 글은 사용자의 언어로 옮겨 보인다', async () => {
    const words = callWords(translating('予約できますか'), 'ja', 'ja');
    expect(await words.forOwner('예약할 수 있을까요?')).toBe('予約できますか');
    expect(await words.forOwner('はい')).toBeNull();
    expect(await words.forThem('はい')).toBe('はい');
  });
});
