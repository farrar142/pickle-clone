// 연습 전화 규칙(#524). 채팅의 `…에 … 연습 전화해 줘` 와 받은 전화의 차례(용건·상대의 말·주인의 답·마무리).
import { PHONE_CONTENT_SYSTEM, PHONE_SOURCE_SYSTEM } from '@pickle/agent';
import type { FeatureRule } from './devLlmFeatures.js';
import { realPhoneRules } from './devLlmPhoneReal.js';
import type { Block, LlmRequest } from './devLlmRules.js';

const use = (name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', name, input });
const text = (t: string): Block => ({ type: 'text', text: t });
const two = (n: string | number) => String(n).padStart(2, '0');

const ASK = /^(.+?)(?:에|한테) (.*?) ?연습 전화(?:를)? ?(?:해|걸어) ?(?:줘|주세요)/;

/** 말의 `12월 30일`·`저녁 7시` 를 확정해도 되는 조건으로. 해는 서버가 붙인 「[지금]」 줄의 것. 오전·오후 말이 없는 1~7시는 낮 시각(오후)이다. */
export function termsOf(said: string, messages: unknown): Record<string, unknown> {
  const year = [...JSON.stringify(messages).matchAll(/\[지금\] (\d{4})년/g)].at(-1)?.[1];
  const day = /(\d{1,2})월 (\d{1,2})일/.exec(said);
  const hour = /(오전|아침|새벽|낮|오후|저녁|밤)? ?(\d{1,2})시/.exec(said);
  const h = hour ? Number(hour[2]) : null;
  const pm = hour && (/오후|저녁|밤/.test(hour[1] ?? '') ? h! < 12 : (!hour[1] || hour[1] === '낮') && h! >= 1 && h! <= 7);
  const at = h === null ? null : h + (pm ? 12 : 0);
  return {
    ...(year && day ? { date: `${year}-${two(day[1]!)}-${two(day[2]!)}` } : {}),
    ...(at !== null && at < 24 ? { time: `${two(at)}:00` } : {}),
  };
}

/** 시스템 프롬프트의 「확정해도 되는 조건」 한 줄을 `end_call` 의 칸으로. */
function agreedTerms(system: string): Record<string, unknown> {
  const line = /## 확정해도 되는 조건\n(.*)/.exec(system)?.[1] ?? '';
  const date = /\d{4}-\d{2}-\d{2}/.exec(line)?.[0];
  const time = /\d{2}:\d{2}/.exec(line)?.[0];
  const people = /(\d+)명/.exec(line)?.[1];
  const name = /(?:^|· )([^·]+) 이름으로/.exec(line)?.[1];
  return { ...(date ? { date } : {}), ...(time ? { time } : {}), ...(people ? { people: Number(people) } : {}), ...(name ? { name } : {}) };
}

/** 마지막 차례의 글: `[차례]`·`[상대]`·`[주인의 답]` 으로 시작한다. */
export function turnOf(r: LlmRequest): string {
  const said = r.messages.flatMap((m) => {
    if (m.role !== 'user') return [];
    const t = typeof m.content === 'string' ? m.content : (m.content as Array<{ type?: string; text?: string }>).map((c) => (c.type === 'text' ? (c.text ?? '') : '')).join('\n');
    return /^\[(차례|상대|주인의 답)\]/.test(t) ? [t] : [];
  });
  return (said.at(-1) ?? '').replace(/^\[지금\] .*$/gm, '').trim();
}

/** 받은 전화의 한 차례(명세 07 §8). */
function talk(r: LlmRequest, system: string): Block[] {
  const turn = turnOf(r);
  const end = (outcome: string, agreed: string, bye: string): Block[] => [text(bye), use('end_call', { outcome, agreed, ...(agreed === 'yes' ? agreedTerms(system) : {}) })];
  if (turn.startsWith('[차례] 용건')) return [text(`${/## 용건\n(.*)/.exec(system)?.[1] ?? '여쭤볼 것이 있어'} 여쭤보려고 전화드렸어요.`)];
  if (turn.startsWith('[차례] 상대가 더 할 말')) return end('not_done', 'unclear', '네, 알겠습니다. 감사합니다.');
  if (turn.startsWith('[주인의 답]')) return [text(`확인해 보니 「${turn.split('\n')[1] ?? ''}」라고 하시네요.`)];
  const heard = turn.replace(/^\[상대\] /, '');
  // 조건 없이 묻는 전화는 첫 답으로 끝낸다.
  const answer = system.includes('## 확정해도 되는 조건\n없음') ? (/^아니|안 ?(?:해|돼|열|합)/.test(heard) ? 'no' : /가능/.test(heard) ? 'yes' : null) : null;
  if (answer) return [text('네, 알겠습니다. 감사합니다.'), use('end_call', { outcome: 'done', agreed: 'unclear', answer })];
  if (/해 ?드릴게요|예약해 ?드|됐습니다/.test(heard)) return end('done', 'yes', '감사합니다. 안녕히 계세요.');
  if (/끊을게요|안녕히/.test(heard)) return end('not_done', 'unclear', '네, 안녕히 계세요.');
  if (/주차|예약금|선결제|한 시간|어려|힘들/.test(heard)) return [use('ask_owner', { question: `상대가 「${heard.slice(0, 80)}」라고 해요. 뭐라고 답할까요?` })];
  if (/가능/.test(heard)) return [text('그럼 그렇게 부탁드려요.')];
  return [text('네, 알겠습니다.')];
}

export const phoneRules: FeatureRule = (r, said, system, tools) => {
  // 실제 전화의 내용·출처 판정(명세 14 §6). 가짜 모델은 늘 통과시킨다.
  if (system === PHONE_CONTENT_SYSTEM || system === PHONE_SOURCE_SYSTEM) return [text(JSON.stringify({ ok: true }))];
  if (tools.has('end_call') && system.includes('연습 전화를 합니다')) return talk(r, system);
  const real = realPhoneRules(r, said, system, tools);
  if (real) return real;
  if (!tools.has('phone_call')) return null;
  const asked = ASK.exec(said);
  if (!asked) return null;
  return [use('phone_call', { contact: asked[1], purpose: asked[2] || '여쭤볼 것', terms: termsOf(said, r.messages), quote: said })];
};
