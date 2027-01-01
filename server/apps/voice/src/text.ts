// 통화의 글 다루기: 문장 자르기, 메아리 거르기, 들려준 데까지(명세 07 §4).
import { maskCardNumbers } from '@pickle/protocol';

/** 나가는 검사에 막힌 말 대신 하는 말. */
export const BLOCKED_TEXT = '그건 말씀드리기 어려워요.';

const QUESTION_MAX = 200;
const LINK = /(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|kr|io|link|me|ly)(?:\/\S*)?/gi;

/** 상대의 말에서 나온 질문을 카드에 싣기 전에 링크를 지운다. */
export const cleanQuestion = (text: string): string => [...maskCardNumbers(text.replace(LINK, '')).replace(/\s+/g, ' ').trim()].slice(0, QUESTION_MAX).join('');

/** 흘려받는 글을 문장으로 자른다. */
export class SentenceBuffer {
  private rest = '';

  push(chunk: string): string[] {
    this.rest += chunk;
    const out: string[] = [];
    // 끝 부호 뒤가 숫자면 소수점이다. 글 끝의 부호는 앞이 숫자일 때만 다음 조각을 기다린다.
    const end = /(?:[!?…。\n]+|\.+(?!\d)(?!(?<=\d\.)$))["'」』)\]]*/g;
    let from = 0;
    for (let m = end.exec(this.rest); m; m = end.exec(this.rest)) {
      out.push(this.rest.slice(from, m.index + m[0].length));
      from = m.index + m[0].length;
    }
    this.rest = this.rest.slice(from);
    return out.map((s) => s.trim()).filter(Boolean);
  }

  flush(): string[] {
    const last = this.rest.trim();
    this.rest = '';
    return last ? [last] : [];
  }
}

/** 흘러 오는 `say` 값(`{"text": "…"}`)에서 끝난 문장을 꺼낸다. */
export class SaySentences {
  private raw = '';
  private taken = 0;
  private readonly buffer = new SentenceBuffer();

  push(chunk: string): string[] {
    this.raw += chunk;
    const body = /"text"\s*:\s*"((?:\\.|[^"\\])*)/.exec(this.raw)?.[1] ?? '';
    // 다 오지 않은 `\uXXXX` 는 다음 조각을 기다린다.
    const text = JSON.parse(`"${body.replace(/\\u[0-9a-fA-F]{0,3}$/, '')}"`) as string;
    const out = this.buffer.push(text.slice(this.taken));
    this.taken = text.length;
    return out;
  }

  flush(): string[] {
    return this.buffer.flush();
  }
}

const bare = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

const bigrams = (s: string): Set<string> => new Set(Array.from({ length: Math.max(0, s.length - 1) }, (_, i) => s.slice(i, i + 2)));

/** 받아 적은 글이 지금 말하는 문장과 거의 같다. */
export function isEcho(heard: string, speaking: readonly string[]): boolean {
  const h = bare(heard);
  if (h.length < 2) return false;
  return speaking.some((sentence) => {
    const s = bare(sentence);
    if (h === s) return true;
    if (s.includes(h)) return h.length >= Math.max(4, s.length / 2);
    const a = bigrams(h);
    const b = bigrams(s);
    const both = [...a].filter((g) => b.has(g)).length;
    return a.size + b.size > 0 && (2 * both) / (a.size + b.size) >= 0.8;
  });
}

/** 합성한 소리의 어림: 글자당 0.15초(24kHz). */
const SAMPLES_PER_CHAR = 3600;

/** 끊긴 문장에서 들려준 데까지(낱말 단위 어림). */
export function heardPart(sentence: string, playedSamples: number): string {
  const ratio = playedSamples / (sentence.length * SAMPLES_PER_CHAR);
  if (ratio >= 1) return sentence;
  const cut = sentence.lastIndexOf(' ', Math.floor(sentence.length * ratio));
  return cut > 0 ? sentence.slice(0, cut) : '';
}

/** 본인에게 거는 정해 둔 전화의 말. */
export const wakeText = (purpose: string) => `안녕하세요, 피클이에요. ${purpose}`;
export const WAKE_BYE_TEXT = '좋은 하루 보내세요.';
export const WAKE_OFF_TEXT = '전화를 그만 걸라고 하셔서 끊었어요. 예약해 둔 전화를 끌까요?';
