// 자동화 도구 규칙(명세 11 §4). `평일마다 9시에 …`·`2시간마다 …`·`택배 메일이 오면 …`·`일정이 바뀌면 …`·`<https 주소> 값이 내려가면 …`,
// `자동화 멈춰·다시 켜·지워`, 메일의 뜻 조건을 가리는 읽는 모델.
import type { FeatureRule } from './devLlmFeatures.js';
import type { Block } from './devLlmRules.js';

const use = (name: string, input: Record<string, unknown>): Block[] => [{ type: 'tool_use', name, input }];
const two = (n: number) => String(n).padStart(2, '0');
const COUNT: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4 };
const count = (s: string) => COUNT[s] ?? Number(s);
const NUM = '(\\d{1,4}|한|두|세|네)';

/** 「저녁 7시」의 24시간 값. */
const hourOf = (part: string | undefined, hour: number) => ((part === '오후' || part === '저녁' || part === '밤') && hour < 12 ? hour + 12 : hour);

const WEEKDAYS = /평일마다 (?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시/;
const HOURS = new RegExp(`${NUM} ?시간마다`);
const BEFORE = new RegExp(`일정 ${NUM} ?(분|시간) 전`);
const URL_SAID = /https:\/\/[^\s「」]+/;
const BELOW = /([\d,]+) ?원 (?:아래|밑)/;
const DROP = /내려가|내리면|떨어지/;

function triggerOf(said: string): Record<string, unknown> | null {
  const url = URL_SAID.exec(said)?.[0];
  if (url) {
    const below = BELOW.exec(said)?.[1];
    const watch = /값|가격/.test(said) ? 'price' : /재고|들어오면|품절/.test(said) ? 'stock' : /새 글/.test(said) ? 'items' : /바뀌면/.test(said) ? 'text' : null;
    return watch && { type: 'web', url, watch, ...(below ? { below: Number(below.replace(/,/g, '')) } : watch === 'price' && DROP.test(said) ? { dropOnly: true } : {}) };
  }
  const weekdays = WEEKDAYS.exec(said);
  if (weekdays) return { type: 'cycle', every: 'weekdays', time: `${two(hourOf(weekdays[1], Number(weekdays[2])))}:00` };
  const hours = HOURS.exec(said);
  if (hours && !/바꿔/.test(said)) return { type: 'cycle', every: 'hours', hours: count(hours[1]!) };
  // 「…동안 5분마다 메일 체크해서 결제 관련 메일 있으면 알려줘」
  const checked = /메일 ?(?:체크|확인)해서 (.{2,}?) 있으면/.exec(said);
  if (checked) return { type: 'mail', from: [], about: checked[1] };
  const meaning = /^(.{2,}?) 내용의 메일이 오면/.exec(said);
  if (meaning) return { type: 'mail', from: [], about: meaning[1] };
  const mail = /^(?:(.{2,}?) )?메일이 오면/.exec(said);
  if (mail) return { type: 'mail', from: mail[1] && mail[1] !== '새' ? [mail[1]] : [] };
  const word = /^(.{2,}?) 일정(?: |이 )/.exec(said)?.[1];
  const words = word ? [word] : [];
  const before = BEFORE.exec(said);
  if (before) return { type: 'calendar', when: 'before', minutes: count(before[1]!) * (before[2] === '분' ? 1 : 60), words };
  if (/일정이 (?:새로 )?(?:잡히거나 )?바뀌면/.test(said)) return { type: 'calendar', when: 'changed', words };
  return null;
}

/** 서버가 붙인 「[자동화 id] 「제목」 · 조건」 줄들에서 말이 가리키는 것. */
function change(said: string, system: string): Block[] | null {
  const verb = /자동화.*(멈춰|다시 켜|지워|바꿔)/.exec(said)?.[1];
  if (!verb) return null;
  const rows = [...system.matchAll(/^\[자동화 ([^\]]+)\] 「(.*?)」 · /gm)].map((m) => ({ id: m[1]!, title: m[2]! }));
  const quoted = rows.filter((x) => said.includes(`「${x.title}」`));
  const named = quoted.length ? quoted : rows.filter((x) => said.includes(x.title));
  const picked = rows.length === 1 ? rows : named;
  if (picked.length !== 1) return [{ type: 'text', text: rows.length ? `어느 자동화인가요?\n${rows.map((x) => `- 「${x.title}」`).join('\n')}` : '자동화가 없어요.' }];
  const base = { id: picked[0]!.id, quote: said };
  if (verb === '지워') return use('delete_automation', base);
  if (verb !== '바꿔') return use('update_automation', { ...base, state: verb === '멈춰' ? 'paused' : 'on' });
  // 제목의 시각·값이 새 값으로 읽히지 않게 뺀다.
  const rest = said.replace(picked[0]!.title, '');
  const hours = HOURS.exec(rest);
  const time = /(?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시(?!간)/.exec(rest);
  const below = BELOW.exec(rest)?.[1];
  return use('update_automation', {
    ...base,
    ...(hours ? { hours: count(hours[1]!) } : time ? { time: `${two(hourOf(time[1], Number(time[2])))}:00` } : {}),
    ...(below ? { below: Number(below.replace(/,/g, '')) } : {}),
  });
}

/** 뜻 조건 판정: 조건의 낱말 하나라도 메일 글에 있으면 맞는 것으로 답한다. */
function judge(prompt: string): string {
  const [conditions = '', mails = ''] = prompt.split('[메일]');
  const numbered = (block: string) => [...block.matchAll(/^(\d+)\. ([\s\S]*?)(?=^\d+\. |(?![\s\S]))/gm)].map((m) => ({ n: Number(m[1]), text: m[2]! }));
  const matches = numbered(mails.trim()).flatMap((mail) =>
    numbered(conditions.replace('[조건]', '').trim())
      .filter((c) => c.text.replace(/[「」]/g, ' ').split(/\s+/).some((w) => w.length >= 2 && mail.text.includes(w)))
      .map((c) => [mail.n, c.n]),
  );
  return JSON.stringify({ matches });
}

const ERRAND_WORDS = [['refund', /환불/], ['cancel', /해지/], ['claim', /결항|분실|보상/]] as const;

/**
 * 먼저 말하기의 제안 판정(명세 22): 환불·해지·결항·보상의 낱말이 있으면 맡길 일, 약속의 낱말이 있으면 약속, 답을 청하면 답장이다.
 * 약속의 날짜는 「M월 D일」·「모레」·그 밖은 받은 다음 날,
 * 시각은 「(오후) H시」·「H:mm」·없으면 종일. 이름은 제목이다. 광고로 보이는 것은 버림이다.
 */
function suggest(prompt: string): string {
  const items = [...(prompt.split('[메일]')[1] ?? '').trim().matchAll(/^(\d+)\. ([\s\S]*?)(?=^\d+\. |(?![\s\S]))/gm)].flatMap((m): Array<Record<string, unknown>> => {
    const text = m[2]!;
    const got = /받은 때: (\d{4})-(\d{2})-(\d{2})/.exec(text);
    const due = /(\d{1,2})월 ?(\d{1,2})일/.exec(text);
    // 마감의 낱말과 날짜가 있으면 약속이 아니라 마감이다.
    if (got && due && DEADLINE.test(text) && !/\(광고\)/.test(text)) {
      const date = new Date(Date.UTC(Number(got[1]), Number(due[1]) - 1, Number(due[2])));
      if (date.getTime() < Date.UTC(Number(got[1]), Number(got[2]) - 1, Number(got[3]))) date.setUTCFullYear(date.getUTCFullYear() + 1);
      return [{ mail: Number(m[1]), kind: 'deadline', date: date.toISOString().slice(0, 10), name: '마감' }];
    }
    const errand = ERRAND_WORDS.find(([, words]) => words.test(text))?.[0];
    const asks = /답장|회신|알려 ?주|가능하(신가요|실까요)|될까요/.test(text);
    const appointment = /약속|회의|미팅|상담|예약|방문|면담|meeting|appointment/i.test(text);
    if (!got || (!errand && !asks && !appointment)) return [];
    if (/\(광고\)/.test(text)) return [{ mail: Number(m[1]), drop: true }];
    const name = /제목: (.*)/.exec(text)?.[1]?.trim() ?? '약속';
    if (errand) return [{ mail: Number(m[1]), kind: 'errand', errand, name }];
    if (!appointment) return [{ mail: Number(m[1]), kind: 'reply' }];
    const named = /(\d{1,2})월 ?(\d{1,2})일/.exec(text);
    const day = new Date(Date.UTC(Number(got[1]), named ? Number(named[1]) - 1 : Number(got[2]) - 1, named ? Number(named[2]) : Number(got[3]) + (/모레/.test(text) ? 2 : 1)));
    if (named && day.getTime() < Date.UTC(Number(got[1]), Number(got[2]) - 1, Number(got[3]))) day.setUTCFullYear(day.getUTCFullYear() + 1);
    const time = /(?:(아침|오전|낮|오후|저녁|밤) ?)?(\d{1,2})시(?!간)/.exec(text);
    const clock = /\b([01]?\d|2[0-3]):([0-5]\d)\b/.exec(text.replace(/받은 때: \S+/, ''));
    const at = time ? `T${two(hourOf(time[1], Number(time[2])))}:00` : clock ? `T${two(Number(clock[1]))}:${clock[2]}` : '';
    return [{ mail: Number(m[1]), kind: 'event', start: `${day.toISOString().slice(0, 10)}${at}`, name, reply: asks, drop: false }];
  });
  return JSON.stringify({ items });
}

/**
 * 구조화 데이터가 없는 페이지의 값 뽑기. 값은 글의 첫 「…원」, 재고는 「품절」·「구매 가능」·「재고 있음」, 글은 페이지 글 앞 200자,
 * 목록은 첫 줄(제목)을 뺀 줄들(한 줄뿐이면 그 줄).
 */
function extract(prompt: string, system: string): string {
  const page = (prompt.split('페이지 글:')[1] ?? '').trim().replace(/^「|」$/g, '');
  const lines = page.split('\n').map((l) => l.trim()).filter(Boolean);
  if (system.includes('"inStock"')) return JSON.stringify({ inStock: /품절/.test(page) ? false : /구매 가능|재고 있음/.test(page) ? true : null });
  if (system.includes('"items"')) return JSON.stringify({ items: lines.length > 1 ? lines.slice(1, 21) : lines.length ? lines : null });
  if (system.includes('"value"')) return JSON.stringify({ value: lines.join(' ').slice(0, 200) || null });
  const won = /([\d,]+)원/.exec(page)?.[1];
  return JSON.stringify(won ? { price: Number(won.replace(/,/g, '')), currency: 'KRW' } : { price: null });
}

const DEADLINE = /마감|납부|납기|만료|반납|갱신|결제 예정|제출 기한/;

function dueEvents(prompt: string): string {
  const items = [...(prompt.split('[일정]')[1] ?? '').trim().matchAll(/^(\d+)\. ([\s\S]*?)(?=^\d+\. |(?![\s\S]))/gm)].filter((m) => DEADLINE.test(m[2]!)).map((m) => ({ event: Number(m[1]) }));
  return JSON.stringify({ items });
}

export const automationRules: FeatureRule = (r, said, system, tools) => {
  // 먼저 말하기의 「초안 써 줘」가 읽는 모델에 쓰게 한 답장.
  if (system.startsWith('너는 사용자를 대신해 메일 본문을') && JSON.stringify(r.messages).includes('메일이 묻는 것에 답하되')) return [{ type: 'text', text: '안녕하세요. 메일 잘 받았습니다. 확인해서 다시 알려 드리겠습니다.' }];
  // 「맡길게」로 시작한 일은 보내기 앞의 허락 카드에서 멈춘다. 고정 문장은 `quote` 가 되지 않아 메일 카드는 바로 띄우지 못한다.
  if (system.includes('이 일은 먼저 말하기의 제안에서 시작했습니다') && tools.has('ask_permission') && !r.messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'tool_use'))) {
    return use('ask_permission', { emoji: '✉️', title: '환불 요청 보내기', rows: [{ label: '보낼 것', value: '환불 요청' }], options: [{ label: '보내기', declines: false }, { label: '그만두기', declines: true }] });
  }
  // 열린 제안에 말로 답한 것.
  const open = tools.has('answer_suggestion') ? /- id ([0-9a-f-]{36}):/.exec(system)?.[1] : undefined;
  if (said && open) {
    const accept = /(초안|답장).*써 ?줘|^응,? ?(써|맡|옮겨)/.test(said);
    const answer = accept ? 'yes' : /^(나중에|지금 말고)/.test(said) ? 'later' : /^(괜찮아|됐어|필요 ?없)/.test(said) ? 'no' : null;
    if (answer) return use('answer_suggestion', { id: open, answer, quote: said });
  }
  const reads = system.startsWith('너는 새 메일이 사용자가 말한 조건에') ? judge : system.startsWith('너는 새 메일에서 사용자에게 먼저 알릴') ? suggest : system.startsWith('너는 새 일정에서 마감을') ? dueEvents : system.startsWith('너는 웹 페이지 글에서 정해진 값만 뽑는다') ? extract : null;
  if (reads) {
    const content = r.messages.at(-1)?.content;
    return [{ type: 'text', text: reads(typeof content === 'string' ? content : (content ?? []).map((b) => (b as { text?: string }).text ?? '').join('\n'), system) }];
  }
  if (!said || !tools.has('create_automation')) return null;
  if (tools.has('update_automation')) {
    const changed = change(said, system);
    if (changed) return changed;
  }
  const trigger = triggerOf(said);
  if (!trigger) return null;
  const action = trigger.type === 'mail' && /일정에 .*넣어/.test(said) ? 'event_card' : /알려 ?줘$/.test(said) ? 'notify' : 'task';
  const period = /(\S+ ?(?:분|시간|일) ?동안|(?:오늘|내일|[월화수목금토일]요일)까지)/.exec(said)?.[1];
  return use('create_automation', {
    quotes: [said],
    trigger,
    action,
    options: { ...(/때마다/.test(said) ? { repeat: 'every' } : /한 번만/.test(said) ? { repeat: 'once' } : {}), ...(/밤에도|새벽에도/.test(said) ? { ringAtNight: true } : {}), ...(period ? { period } : {}) },
  });
};

/** 고치고 지운 도구를 돌려받은 차례의 답. 만들기는 서버가 말풍선을 낸다. */
export function automationAnswer(name: string | undefined, result: string): string | null {
  if (result.startsWith('같은 자동화가 이미 있어')) return '이미 켜 둔 일이에요.';
  if (!result.startsWith('{') || (name !== 'update_automation' && name !== 'delete_automation')) return null;
  const done = JSON.parse(result) as { title?: string; deleted?: string; state?: string; condition?: string };
  if (name === 'delete_automation') return `「${done.deleted}」 자동화를 지웠어요.`;
  return done.state === 'paused' ? `「${done.title}」 자동화를 멈췄어요.` : `「${done.title}」 자동화를 고쳤어요: ${done.condition}`;
}
