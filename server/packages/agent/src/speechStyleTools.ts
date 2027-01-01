import { tool, type ToolSet } from 'ai';
import { obj } from './tools.js';

export type SpeechStyle = 'polite' | 'casual';

export const SET_SPEECH_STYLE = 'set_speech_style';

export const speechWord = (style: SpeechStyle | null | undefined): string => (style === 'casual' ? '반말' : '존댓말');

/** 그 말투를 두고 한 말인지 보는 낱말(명세 16 §10: 한국어·일본어). */
const STYLE_WORDS: Record<SpeechStyle, RegExp> = {
  casual: /반말|편하게|말\s*(을\s*)?놓|말\s*놔|タメ口|ため口/,
  polite: /존댓말|존대|높임말|정중|敬語/,
};

/** 말투를 바꾸는 도구(명세 16 §9). 대화 차례에만 준다. 실행은 부르는 쪽이 한다. */
export function speechStyleToolSet(): ToolSet {
  return {
    [SET_SPEECH_STYLE]: tool({
      description: '사용자가 피클의 말투를 반말이나 존댓말로 바꿔 달라고 말했을 때 바꾼다. 남에게 보낼 글의 말투를 두고 한 말에는 부르지 않는다.',
      inputSchema: obj(
        {
          style: { type: 'string', enum: ['polite', 'casual'], description: 'polite: 존댓말, casual: 반말' },
          quote: { type: 'string', description: '사용자의 가장 최근 말에서 그대로 옮긴 부분' },
        },
        ['style', 'quote'],
      ),
    }),
  };
}

export function parseSpeechInput(input: unknown): { ok: true; value: { style: SpeechStyle; quote: string } } | { ok: false; error: string } {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const quote = typeof i.quote === 'string' ? i.quote.trim() : '';
  return quote && (i.style === 'polite' || i.style === 'casual')
    ? { ok: true, value: { style: i.style, quote } }
    : { ok: false, error: `${SET_SPEECH_STYLE} 입력이 제한을 벗어났다: style 은 polite|casual, quote 는 사용자의 말에서 옮긴 글. 고쳐서 다시 부른다.` };
}

export const saysStyle = (style: SpeechStyle, quote: string): boolean => STYLE_WORDS[style].test(quote);

/** 말투를 바꿔 달라는 부탁의 말끝. */
const REQUEST = /(?:해|해라|줘|줄래|주세요|바꿔|놔|하자|부탁해|話して|して(?:ください)?|please)[\s.!~?？요]*$|^\s*(?:please\s+)?(?:talk|speak)\b/i;
const ASKED: Record<SpeechStyle, RegExp> = {
  casual: /반말|편하게\s*(?:말|해)|말\s*(?:을\s*)?(?:놓|놔)|タメ口|ため口|気軽に話|\b(?:talk|speak) (?:to me )?casual/i,
  polite: /존댓말|존대|높임말|敬語|\b(?:talk|speak) (?:to me )?(?:politely|formally)/i,
};
/** 남에게 보낼 글의 말투를 두고 한 말. */
const FOR_OTHERS = /메일|문자|메시지|편지|답장|글을|한테|에게(?!서)|\b(?:e-?mail|message|letter|reply)\b|メール|メッセージ|手紙|返信/i;

/** [said] 가 피클의 말투를 바꿔 달라는 말이면 그 말투. */
export function askedStyle(said: string): SpeechStyle | null {
  for (const line of said.split('\n').reverse()) {
    if (!REQUEST.test(line) || FOR_OTHERS.test(line)) continue;
    if (ASKED.casual.test(line)) return 'casual';
    if (ASKED.polite.test(line)) return 'polite';
  }
  return null;
}

/** 그러겠다·바꿨다는 답. */
export const claimsStyle = (reply: string): boolean =>
  /할게|할께|하겠|말할|그럴게|드릴게|드리겠|바꿨|바꿀게|알겠|좋아|오케이|\bok(?:ay)?\b|\bsure\b|\bI(?:'ll|’ll| will)\b|わかった|わかりました|了解|話すね|話します|好的|好喔|知道了|沒問題|tamam|peki|olur|konuşacağım/i.test(reply);

/** 말투 화면에서 고르면 그대로 보내지는 말(ko·en·ja·zh-Hant·tr). */
const SCREEN_PHRASES: Record<string, SpeechStyle> = {
  '존댓말로 해 줘': 'polite',
  '편하게 말해 줘': 'casual',
  'Please speak politely': 'polite',
  'Talk casually': 'casual',
  '敬語で話して': 'polite',
  '気軽に話して': 'casual',
  '請用敬語': 'polite',
  '輕鬆一點說話': 'casual',
  'Lütfen resmî konuş': 'polite',
  'Rahat konuş': 'casual',
};
export const screenStyleOf = (text: string): SpeechStyle | null => (Object.hasOwn(SCREEN_PHRASES, text) ? SCREEN_PHRASES[text]! : null);

export const STYLE_MISSED_TEXT = '말투를 바꾸지 못했어요. 「말투」에서 골라 주세요.';
export const STYLE_MISSED_NOTE = `이번 차례에는 말투를 저장하지 않았다. 말투를 바꿔 달라는 말이면 ${SET_SPEECH_STYLE} 를 부른다.`;
