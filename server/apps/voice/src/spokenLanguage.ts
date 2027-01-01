// 대신 거는 전화는 통화 언어로 말한다(명세 21 §16.8). 서버의 정해 둔 말은 한국어라 소리를 만들기 전에 옮긴다.
// 기록에는 서버의 말이 그대로 남고, 화면이 옮겨 보인다.
import { logErrorKind, phoneSpokenLine, type ModelRouter } from '@pickle/agent';
import { EDGE_LANGUAGE_VOICES, type Locale, type Translated } from '@pickle/protocol';
import type { TextToSpeech } from '@pickle/voice';

const VOICES = EDGE_LANGUAGE_VOICES as Record<Translated, string>;
const HANGUL = /[가-힣]/;

/** 옮긴 말을 보낼 수 없을 때 대신 하는 짧은 말. */
export const UNSPOKEN: Record<Translated, string> = {
  en: "Sorry, I can't say that.",
  ja: '申し訳ありません、それはお伝えできません。',
  'zh-Hant': '不好意思，這個我沒辦法說。',
  tr: 'Üzgünüm, bunu söyleyemiyorum.',
};

/** 상대에게 보낼 옮긴 글을 검사한다. `from` 은 옮기기 전 글이다. null 이면 보내지 않는다. */
export type SpokenCheck = (said: string, from: string) => Promise<string | null>;

export function ttsIn(tts: TextToSpeech, router: () => ModelRouter, locale: Locale, check: SpokenCheck): TextToSpeech {
  if (locale === 'ko') return tts;
  /** 같은 말은 한 통화에서 한 번 옮기고 검사한다. */
  const made = new Map<string, Promise<string>>();
  const translate = (text: string) => {
    let out = made.get(text);
    if (!out) {
      out = Promise.resolve()
        .then(() => phoneSpokenLine(router(), text, locale))
        .then((said) => check(said, text))
        .catch((e: unknown) => {
          logErrorKind('voice_phone_untranslated', {}, e);
          return null;
        })
        .then((said) => {
          if (said !== null) return said;
          made.delete(text);
          return UNSPOKEN[locale];
        });
      made.set(text, out);
    }
    return out;
  };
  return {
    voices: () => tts.voices(),
    async *synth(text, voice, signal) {
      const said = HANGUL.test(text) ? await translate(text) : text;
      yield* tts.synth(said, voice ?? VOICES[locale], signal);
    },
  };
}
