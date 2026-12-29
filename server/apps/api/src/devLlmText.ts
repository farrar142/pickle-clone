// 가짜 모델의 규칙들이 함께 쓰는 요청 읽기.
import type { LlmRequest } from './devLlmRules.js';

const two = (n: string | number) => String(n).padStart(2, '0');

export const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: { type?: string; text?: string }) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n') : '';

/**
 * 사용자 쪽 글 덩이. Anthropic 요청은 이어진 사용자 메시지를 하나로 합치므로(상대의 말·차례 지시·「[지금]」 줄)
 * 메시지가 아니라 글 덩이마다 본다.
 */
export function userTexts(r: LlmRequest): string[] {
  return r.messages.flatMap((m) => {
    if (m.role !== 'user') return [];
    return typeof m.content === 'string' ? [m.content] : (m.content as Array<{ type?: string; text?: string }>).flatMap((c) => (c.type === 'text' ? [c.text ?? ''] : []));
  });
}

/** 마지막 차례의 글: `[차례]`·`[상대]`·`[주인의 답]` 으로 시작한다. */
export function turnOf(r: LlmRequest): string {
  const said = userTexts(r).filter((t) => /^\[(차례|상대|주인의 답)\]/.test(t));
  return (said.at(-1) ?? '').replace(/^\[지금\] .*$/gm, '').trim();
}

/** 말의 `12월 30일`·`저녁 7시` 를 확정해도 되는 조건으로. 해는 서버가 붙인 「[지금]」 줄의 오늘에서 가장 가까운 앞날. 오전·오후 말이 없는 1~7시는 낮 시각(오후)이다. */
export function termsOf(said: string, messages: unknown): Record<string, unknown> {
  const today = [...JSON.stringify(messages).matchAll(/\[지금\] (\d{4})년 (\d{1,2})월 (\d{1,2})일/g)].at(-1);
  const day = /(\d{1,2})월 (\d{1,2})일/.exec(said);
  const passed = !!today && !!day && Number(day[1]) * 100 + Number(day[2]) < Number(today[2]) * 100 + Number(today[3]);
  const year = today ? Number(today[1]) + (passed ? 1 : 0) : null;
  const hour = /(오전|아침|새벽|낮|오후|저녁|밤)? ?(\d{1,2})시/.exec(said);
  const h = hour ? Number(hour[2]) : null;
  const pm = hour && (/오후|저녁|밤/.test(hour[1] ?? '') ? h! < 12 : (!hour[1] || hour[1] === '낮') && h! >= 1 && h! <= 7);
  const at = h === null ? null : h + (pm ? 12 : 0);
  return {
    ...(year && day ? { date: `${year}-${two(day[1]!)}-${two(day[2]!)}` } : {}),
    ...(at !== null && at < 24 ? { time: `${two(at)}:00` } : {}),
  };
}
