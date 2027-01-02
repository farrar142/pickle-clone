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

/** 서버가 붙인 「[예약 id] 「제목」 · 때」 줄들에서 말이 가리키는 것. 하나로 좁히지 못하면 어느 것인지 묻는다. */
function changeSchedule(said: string, system: string, verb: string): Block[] {
  const rows = [...system.matchAll(/^\[예약 ([^\]]+)\] 「(.*)」(?: · (.*))?$/gm)].map((m) => ({ id: m[1]!, title: m[2]!, when: m[3] ?? '' }));
  if (rows.length === 0) return [{ type: 'text', text: '예약이 없어요.' }];
  const named = rows.filter((x) => said.includes(x.title));
  let picked = rows.length === 1 ? rows : named.length > 0 ? named : rows;
  const at = /(?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시/.exec(picked.reduce((s, x) => s.replace(x.title, ''), said));
  if (picked.length > 1 && at) picked = picked.filter((x) => x.when.includes(` ${two(hourOf(at[1], Number(at[2])))}:`));
  const paused = verb === '멈춰';
  if (picked.length === 1) return use(paused ? 'pause_schedule' : 'delete_schedule', { id: picked[0]!.id, quote: said });
  const list = rows.map((x) => `- 「${x.title}」 · ${x.when}`).join('\n');
  return [{ type: 'text', text: `어느 예약을 ${paused ? '멈출까요' : '지울까요'}?\n${list}\n「제목 9시 예약 ${paused ? '멈춰' : '지워'}」처럼 말해 주세요.` }];
}

/** 예약 도구를 돌려받은 차례의 답. 서버가 말풍선을 낸 것(새 예약)은 여기 오지 않는다. */
export function scheduleAnswer(name: string | undefined, result: string): string | null {
  if (result.startsWith('같은 예약이 이미 있어')) return '이미 예약해 둔 일이에요.';
  const done = name === 'delete_schedule' ? { key: 'deleted', verb: '지웠어요' } : name === 'pause_schedule' ? { key: 'title', verb: '멈췄어요' } : null;
  const title = done && result.startsWith('{') ? (JSON.parse(result) as Record<string, unknown>)[done.key] : undefined;
  return typeof title === 'string' ? `「${title}」 예약을 ${done!.verb}.` : null;
}

/** 알려 달라는 말 없이 내일 할 일을 말한 것(명세 22 §6). 「내일 저녁은 파스타 해 먹을래」. */
const PLAN = /^내일 (?:(아침|점심|저녁)(?:은|에|에는)? )?.{2,80}(?:할래|먹을래|갈래|해야지|할 거야)[.!]?$/;
const PLAN_TIME: Record<string, string> = { 아침: '08:00', 점심: '12:00', 저녁: '18:30' };
/** 「a@example.com 에게 견적 문의 메일 보내 줘」. */
const ASK_MAIL = /^(\S+@\S+?) ?(?:에게|한테) (.{1,40}?) 메일 보내/;

export const scheduleRules: FeatureRule = (r, said, system, tools) => {
  const plan = tools.has('follow_up') ? PLAN.exec(said) : null;
  if (plan) {
    const date = tomorrow(r.messages);
    if (date) return use('follow_up', { text: `${said.replace(/[.!]$/, '')}라고 하셨죠. 어떻게 됐어요?`, quote: said, weather: /산책|나들이|등산/.test(said), rule: { every: 'once', date, time: PLAN_TIME[plan[1] ?? ''] ?? '09:00' } });
  }
  const mail = tools.has('propose_mail') ? ASK_MAIL.exec(said) : null;
  if (mail) return use('propose_mail', { kind: 'new', to: [mail[1]], subject: mail[2], body: `${mail[2]} 드립니다. 답장 부탁드려요.`, expectReplyBy: '', quote: said });
  if (!tools.has('create_schedule')) return null;
  const daily = /^매일 (?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시에? (.{4,})$/.exec(said);
  if (daily && Number(daily[2]) < 24) return use('create_schedule', { quotes: [daily[3]], rule: { every: 'daily', time: `${two(hourOf(daily[1], Number(daily[2])))}:00` } });
  const change = /예약.*(지워|삭제|멈춰)/.exec(said);
  if (change) return changeSchedule(said, system, change[1]!);
  if (/내일 알려 ?줘/.test(said)) {
    const date = tomorrow(r.messages);
    if (date) return use('remind_later', { text: said.replace(/내일 알려 ?줘/, '').trim() || '알려 달라고 하신 것', quote: said, rule: { every: 'once', date, time: '09:00' } });
  }
  return null;
};
