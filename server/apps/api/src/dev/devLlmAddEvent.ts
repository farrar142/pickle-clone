// add_event 규칙(#474). `일정에 치과 넣어 줘`, `그 예약 메일 일정에 넣어 줘`, 메일에서 일정을 뽑는 읽는 모델.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const FROM_MAIL = /메일.*일정에 (좀 )?넣어 ?줘/;
const ADD = /일정에 (.+?) (좀 )?넣어 ?줘/;

const use = (name: string, input: Record<string, unknown>): Block[] => [{ type: 'tool_use', name, input }];

/** 서버가 붙인 「[지금]」 줄의 다음 날짜. */
function tomorrow(from: string): string | null {
  const m = [...from.matchAll(/\[지금\] (\d{4})년 (\d{1,2})월 (\d{1,2})일/g)].at(-1);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10) : null;
}

export const addEventRules: FeatureRule = (r, said, system, tools) => {
  if (system.startsWith('너는 사용자의 메일에서 캘린더에 넣을 일정')) {
    // 첫 메일의 제목으로 내일 15시 일정을 낸다.
    const title = /제목: ([^\n\\]+)/.exec(JSON.stringify(r.messages))?.[1]?.replace(/[「」"]/g, '');
    const date = tomorrow(system);
    return [{ type: 'text', text: JSON.stringify(title && date ? { mail: 1, title, start: `${date}T15:00`, place: '3층 회의실' } : {}) }];
  }
  if (FROM_MAIL.test(said) && tools.has('look_up')) return use('look_up', { kind: 'mail', purpose: 'add_event' });
  const add = ADD.exec(said);
  if (!add) return null;
  if (tools.has('add_event')) {
    const date = tomorrow(JSON.stringify(r.messages));
    return date ? use('add_event', { quote: add[0], title: add[1], start: `${date}T15:00` }) : null;
  }
  return tools.has('request_connection') ? use('request_connection', { service: 'calendar' }) : null;
};
