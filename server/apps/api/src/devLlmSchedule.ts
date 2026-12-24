// 예약 도구 규칙(#479). `매일 (아침) 9시에 …`·`예약 지워`·`예약 멈춰`·`내일 알려 줘`.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const use = (name: string, input: Record<string, unknown>): Block[] => [{ type: 'tool_use', name, input }];
const two = (n: number) => String(n).padStart(2, '0');

/** 서버가 붙인 「[지금]」 줄의 다음 날짜. */
function tomorrow(messages: unknown): string | null {
  const m = [...JSON.stringify(messages).matchAll(/\[지금\] (\d{4})년 (\d{1,2})월 (\d{1,2})일/g)].at(-1);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1)).toISOString().slice(0, 10) : null;
}

/** 「저녁 7시」의 24시간 값. 낮 1~7시는 오후다. */
function hourOf(part: string | undefined, hour: number): number {
  if (hour === 12) return part === '밤' || part === '아침' || part === '오전' ? 0 : 12;
  const pm = part === '오후' || part === '저녁' || part === '밤' || (part === '낮' && hour <= 7);
  return pm && hour < 12 ? hour + 12 : hour;
}

export const scheduleRules: FeatureRule = (r, said, system, tools) => {
  if (!tools.has('create_schedule')) return null;
  const daily = /^매일 (?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시에? (.{4,})$/.exec(said);
  if (daily && Number(daily[2]) < 24) return use('create_schedule', { quotes: [daily[3]], rule: { every: 'daily', time: `${two(hourOf(daily[1], Number(daily[2])))}:00` } });
  const change = /예약.*(지워|삭제|멈춰)/.exec(said);
  if (change) {
    const id = /^\[예약 ([^\]]+)\]/m.exec(system)?.[1];
    return id ? use(change[1] === '멈춰' ? 'pause_schedule' : 'delete_schedule', { id, quote: said }) : [{ type: 'text', text: '예약이 없어요.' }];
  }
  if (/내일 알려 ?줘/.test(said)) {
    const date = tomorrow(r.messages);
    if (date) return use('remind_later', { text: said.replace(/내일 알려 ?줘/, '').trim() || '알려 달라고 하신 것', rule: { every: 'once', date, time: '09:00' } });
  }
  return null;
};
