// 실제 전화 규칙(명세 14). 채팅의 `… 02-0000-0011에 … 전화해 줘`, 통화 중의 차례, 되읽은 뒤의 분류.
// 상대는 스테이징의 가짜 상대(deploy/fake-carrier)다. 받아쓰기가 흔들려도 예약까지 가게, 안 된다는 말이 없으면 긍정으로 본다.
import { PHONE_ENDING_SYSTEM, PHONE_REFUSAL_SYSTEM, PHONE_REPLY_SYSTEM } from '@pickle/agent';
import { maskPhoneNumbers, phoneNumbersIn } from '@pickle/protocol';
import type { FeatureRule } from './devLlmFeatures.js';
import { termsOf, turnOf, userTexts } from './devLlmPhone.js';
import { textOf, type Block, type LlmRequest } from './devLlmRules.js';

const use = (name: string, input: Record<string, unknown>): Block => ({ type: 'tool_use', name, input });
const text = (t: string): Block => ({ type: 'text', text: t });
const two = (n: number) => String(n).padStart(2, '0');

const CALL = /전화(?:를)? ?(?:해|걸어) ?(?:줘|주세요)/;
const REQUEST = /^(.+?)(?:에|한테) (.*?) ?전화/;
const NO = /아니|어렵|어려|안 ?(?:돼|되|됩)|불가/;
const REFUSE = /다시 ?(?:는 )?(?:전화|걸)|전화(?:는|를)? ?(?:받지 ?않|하지 ?마)/;
const OTHER_TIME = /다 ?(?:찼|찾)|(?:여덟|8) ?시|어떠세요|어때요/;

const NO_NUMBER = '가짜 상대의 번호를 함께 적어 주세요. 예: 확인 식당 02-0000-0011에 1월 2일 저녁 7시 예약 전화해 줘';

/** 채팅의 부탁. 번호는 사용자가 적은 것만 넘긴다. */
function ask(r: LlmRequest, said: string): Block[] | null {
  if (!CALL.test(said) || said.includes('연습 전화')) return null;
  const number = phoneNumbersIn(said)[0];
  if (!number) return [text(NO_NUMBER)];
  const asked = REQUEST.exec(maskPhoneNumbers(said).replace(/[(（]?○○○[)）]?/, '').replace(/ {2,}/g, ' '));
  if (!asked) return [text(NO_NUMBER)];
  const purpose = asked[2] || '여쭤볼 것';
  const kind = purpose.includes('예약') ? 'book' : 'ask';
  const people = /(\d+)명/.exec(said)?.[1];
  const terms = { ...termsOf(said, r.messages), ...(people ? { people: Number(people) } : {}) };
  return [use('phone_call', { kind, contact: asked[1]!.trim(), purpose, ...(kind === 'book' ? { terms } : {}), number, quote: said })];
}

const section = (system: string, title: string) => new RegExp(`## ${title}\\n(.*)`).exec(system)?.[1] ?? '';

/** 말 꼴의 조건(「1월 2일 토요일 오후 7시, 2명」)을 `confirm_back` 의 값으로. 해는 오늘에서 가장 가까운 앞날이다. */
function values(system: string, now = new Date()): Record<string, unknown> {
  const line = section(system, '확정해도 되는 조건');
  const day = /(\d{1,2})월 (\d{1,2})일/.exec(line);
  const hour = /(오전|오후) (\d{1,2})시(?: (\d{1,2})분)?/.exec(line);
  const people = /(\d+)명/.exec(line)?.[1];
  const name = /(?:^|, )([^,]+) 이름으로/.exec(line)?.[1];
  let date: string | undefined;
  if (day) {
    const [month, d] = [Number(day[1]), Number(day[2])];
    const passed = Date.UTC(now.getUTCFullYear(), month - 1, d) < now.getTime() - 2 * 86_400_000;
    date = `${now.getUTCFullYear() + (passed ? 1 : 0)}-${two(month)}-${two(d)}`;
  }
  const time = hour ? `${two((Number(hour[2]) % 12) + (hour[1] === '오후' ? 12 : 0))}:${two(Number(hour[3] ?? 0))}` : undefined;
  return { ...(date ? { date } : {}), ...(time ? { time } : {}), ...(people ? { people: Number(people) } : {}), ...(name ? { name } : {}) };
}

const end = (outcome: string, agreed: string, bye?: string, extra: Record<string, unknown> = {}): Block[] => [
  ...(bye ? [text(bye)] : []),
  use('end_call', { outcome, agreed, ...extra }),
];
const confirm = (system: string) => [use('confirm_back', values(system))];

/** 통화의 한 차례. */
function talk(r: LlmRequest, system: string): Block[] {
  const turn = turnOf(r);
  const said = r.messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
  const heardBefore = userTexts(r).findLast((t) => t.startsWith('[상대] '))?.slice(5) ?? '';

  if (turn.startsWith('[차례] 지금 들린 말')) {
    if (/번|눌러/.test(heardBefore)) return [use('line_kind', { kind: 'ars' }), use('send_dtmf', { digit: '1' })];
    return [use('line_kind', { kind: /메시지|사서함|삐/.test(heardBefore) ? 'voicemail' : 'human' })];
  }
  const terms = section(system, '확정해도 되는 조건');
  const open = !terms || terms.startsWith('없음');
  if (turn.startsWith('[차례] 용건') || turn.startsWith('[차례] 상대의 말에 답하면서')) {
    return [text(`${section(system, '용건')} 때문에 전화드렸어요. ${open ? '가능한지 여쭤봐요.' : `${terms}에 가능할까요?`}`)];
  }
  if (turn.startsWith('[차례] 그 값은')) return [use('ask_owner', { question: '상대가 조건 밖의 값을 말했어요. 어떻게 할까요?' })];
  if (turn.startsWith('[주인의 답]')) {
    if (turn.split('\n')[1]?.startsWith('그렇게 해요')) return confirm(system);
    return end('not_done', 'no', '그 시간은 어려울 것 같아요. 다음에 다시 연락드릴게요.');
  }

  const heard = turn.replace(/^\[상대\] /, '');
  if (REFUSE.test(heard)) return end('refused', 'no');
  if (NO.test(heard)) return end('not_done', 'no', '네, 알겠습니다. 감사합니다.', open ? { answer: 'no' } : {});
  if (open) return end('done', 'unclear', '네, 알겠습니다. 감사합니다.', { answer: 'yes' });
  if (OTHER_TIME.test(heard)) return [use('ask_owner', { question: '그 시간은 다 찼다고 해요. 저녁 8시로 바꿀까요?', proposed: { time: '20:00' } })];
  if (said.some((m) => m.role === 'assistant' && m.content.startsWith('확인할게요.'))) return end('done', 'yes', '감사합니다. 안녕히 계세요.');
  return confirm(system);
}

export const realPhoneRules: FeatureRule = (r, said, system, tools) => {
  if (system === PHONE_REPLY_SYSTEM) {
    const { heard = '' } = JSON.parse(textOf(r.messages.at(-1)?.content)) as { heard?: string };
    return [text(JSON.stringify({ reply: NO.test(heard) ? 'no' : 'yes' }))];
  }
  if (system === PHONE_REFUSAL_SYSTEM) return [text(JSON.stringify({ refused: REFUSE.test(textOf(r.messages.at(-1)?.content)) }))];
  if (system === PHONE_ENDING_SYSTEM) {
    const { lines = [] } = JSON.parse(textOf(r.messages.at(-1)?.content)) as { lines?: Array<{ n: number; speaker: string; text: string }> };
    const no = lines.findLast((l) => l.speaker === 'other' && NO.test(l.text));
    return [text(JSON.stringify(no ? { result: 'declined', line: no.n, answer: 'no' } : { result: 'unknown', line: 0, answer: 'unclear' }))];
  }
  // 상대에게 들리는 것은 `say` 의 글뿐이다.
  if (system.includes('실제 전화입니다. 상대는')) return talk(r, system).map((b) => (b.type === 'text' ? use('say', { text: b.text }) : b));
  if (tools.has('phone_call') && system.includes('실제로 걸리는 전화')) return ask(r, said);
  return null;
};
