// 대신 거는 전화는 사용자의 언어로 말한다(명세 21 §16.8). 서버의 정해 둔 말은 한국어라 소리를 만들기 전에 옮긴다.
// 기록에는 서버의 말이 그대로 남고, 화면이 옮겨 보인다.
import { logErrorKind, phoneSpokenLine, type ModelRouter } from '@pickle/agent';
import { EDGE_LANGUAGE_VOICES, type Locale, type Translated } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';

const VOICES = { en: 'en-US-AriaNeural', ja: 'ja-JP-NanamiNeural', ...EDGE_LANGUAGE_VOICES } as Record<Translated, string>;
const HANGUL = /[가-힣]/;

export function ttsIn(tts: TextToSpeech, router: () => ModelRouter, locale: Locale): TextToSpeech {
  if (locale === 'ko') return tts;
  /** 같은 말은 한 통화에서 한 번 옮긴다. */
  const made = new Map<string, Promise<string>>();
  const translate = (text: string) => {
    let out = made.get(text);
    if (!out) {
      out = Promise.resolve().then(() => phoneSpokenLine(router(), text, locale)).catch((e: unknown) => {
        made.delete(text);
        logErrorKind('voice_phone_untranslated', {}, e);
        return text;
      });
      made.set(text, out);
    }
    return out;
  };
  return {
    voices: () => tts.voices(),
    async *synth(text, voice, signal) {
      const said = HANGUL.test(text) ? await translate(text) : text;
      // 옮기지 못한 한국어는 한국어 목소리로 읽는다. 다른 말의 목소리는 한글을 읽지 못한다.
      yield* tts.synth(said, voice ?? (HANGUL.test(said) ? null : VOICES[locale]), signal);
    },
  };
}
