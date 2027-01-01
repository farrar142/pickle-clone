// 대신 거는 전화는 사용자의 언어로 말한다(명세 21 §16.8).
import { describe, expect, it } from 'vitest';
import type { TextToSpeech } from '@pickle/voice';
import { ttsIn } from '../src/spokenLanguage.js';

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

  it('한국어 사용자는 그대로다', () => expect(ttsIn(tts, noRouter, 'ko')).toBe(tts));

  it('번체 중국어와 튀르키예어도 그 말의 목소리로 읽는다', async () => {
    spoken.length = 0;
    await drain(ttsIn(tts, noRouter, 'zh-Hant').synth('你好', null, new AbortController().signal));
    await drain(ttsIn(tts, noRouter, 'tr').synth('Merhaba', null, new AbortController().signal));
    expect(spoken).toEqual([['你好', 'zh-TW-HsiaoChenNeural'], ['Merhaba', 'tr-TR-EmelNeural']]);
    spoken.length = 0;
  });

  it('한글이 없는 말은 옮기지 않고 그 언어의 목소리로 읽는다. 옮기지 못하면 원문이다', async () => {
    const ja = ttsIn(tts, noRouter, 'ja');
    await drain(ja.synth('こんにちは', null, new AbortController().signal));
    await drain(ja.synth('안녕하세요', null, new AbortController().signal));
    expect(spoken).toEqual([['こんにちは', 'ja-JP-NanamiNeural'], ['안녕하세요', null]]);
  });
});
