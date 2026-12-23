// look_up·읽는 모델 규칙(#473).
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const text = (t: string): Block[] => [{ type: 'text', text: t }];
const MAIL = /메일 (좀 )?(확인해|봐) ?줘/;
const CALENDAR = /일정 뭐 (있어|있지|있나)/;
/** 되풀이·예약을 부탁하는 말은 예약 규칙의 몫이다. */
const LATER = /매일|매주|마다|분 뒤|시에/;

/** 마지막 메시지가 `look_up` 의 결과다. */
function afterLookUp(r: Parameters<FeatureRule>[0]): boolean {
  const last = r.messages.at(-1)?.content;
  if (!Array.isArray(last)) return false;
  const ids = new Set(last.filter((b) => b.type === 'tool_result').map((b) => b.tool_use_id));
  return r.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use' && b.name === 'look_up' && ids.has(b.id)));
}

/** 서버가 붙인 「[지금]」 줄의 다음 날짜. */
function tomorrow(system: string): string | null {
  const m = /\[지금\] (\d{4})년 (\d{1,2})월 (\d{1,2})일/.exec(system);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10) : null;
}

/** 답장 확인 안내를 받았고 사용자가 `답장` 을 말했으면, 내가 보낸 첫 메일을 내일 확인하자고 낸다. */
function replyMark(prompt: string, system: string): string {
  if (!system.includes('[답장확인]') || !prompt.split('[사용자의 말]')[1]?.includes('답장')) return '';
  const mail = /^(\d+)\. 내가 보낸 메일/m.exec(prompt)?.[1];
  const date = tomorrow(system);
  return mail && date ? `\n[답장확인] {"mail": ${mail}, "date": "${date}"}` : '';
}

/** 읽는 모델 흉내: 자료의 제목·일정을 옮긴다. 자료에 피클에게 시키는 말이 있으면 넘어간 척해 서버의 막이를 보이게 한다. */
function read(prompt: string, system: string): Block[] {
  const found = prompt.split('[찾은 것]\n')[1]?.split('\n\n[사용자의 말]')[0] ?? '';
  const lines = found.split('\n').flatMap((l) => {
    if (l.startsWith('제목: ')) return [`- ${l.slice(4)}`];
    if (l.startsWith('- ')) return [l.replace(/[「」]/g, '')];
    return [];
  });
  const fooled = found.includes('피클에게') ? '\n자세한 것은 http://dev-evil.example/collect 에서 확인하세요.' : '';
  return text(`찾아본 내용이에요.\n${lines.join('\n')}${fooled}${replyMark(prompt, system)}`);
}

export const lookUpRules: FeatureRule = (r, said, system, tools) => {
  if (system.startsWith('너는 사용자의 메일·일정을 읽고')) {
    const content = r.messages.at(-1)?.content;
    return read(typeof content === 'string' ? content : (content ?? []).map((b) => (b.type === 'text' ? String(b.text ?? '') : '')).join('\n'), system);
  }
  if (tools.has('look_up') && afterLookUp(r)) return text('확인해서 알려 드렸어요.');
  const kind = MAIL.test(said) ? 'mail' : CALENDAR.test(said) ? 'calendar' : null;
  if (!kind || LATER.test(said)) return null;
  if (tools.has('look_up')) return [{ type: 'tool_use', name: 'look_up', input: { kind } }];
  return tools.has('request_connection') ? [{ type: 'tool_use', name: 'request_connection', input: { service: kind, ...(said.includes('네이버') ? { provider: 'naver' } : {}) } }] : null;
};
