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
