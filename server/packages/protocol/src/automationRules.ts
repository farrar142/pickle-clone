// 자동화의 주기 계산과 한 줄 조건(명세 11 §4). 순수 함수만 둔다.
import type { AutomationAction, AutomationTrigger, AutomationTriggerType, CycleTrigger } from './automations.js';
import { nextOccurrence, wallTime } from './scheduleRule.js';

const HOUR = 60 * 60_000;

/** `after` 뒤의 첫 회차. `hours` 는 앞 회차(`from`)에서 간격을 센다. */
export function nextCycleAt(trigger: CycleTrigger, timeZone: string, after: Date, from: Date = after): Date {
  if (trigger.every === 'hours') {
    const step = trigger.hours * HOUR;
    const passed = Math.floor((after.getTime() - from.getTime()) / step);
    let next = from.getTime() + (Math.max(0, passed) + 1) * step;
    const skipped = new Set(trigger.exceptDays);
    // 일주일을 넘겨 찾지 않는다(모든 요일을 뺀 값은 받지 않는다).
    for (let n = 0; n < (7 * 24) / trigger.hours && skipped.has(wallTime(new Date(next), timeZone).getUTCDay()); n++) next += step;
    return new Date(next);
  }
  let at = after;
  for (;;) {
    const next = nextOccurrence({ every: 'daily', time: trigger.time }, timeZone, at)!.at;
    const day = wallTime(next, timeZone).getUTCDay();
    if (day !== 0 && day !== 6) return next;
    at = next;
  }
}

/** 하루에 도는 가장 많은 횟수. 주기가 아니면 0. */
export function cycleRunsPerDay(trigger: AutomationTrigger): number {
  if (trigger.type !== 'cycle') return 0;
  return trigger.every === 'weekdays' ? 1 : Math.ceil(24 / trigger.hours);
}

const minutesText = (m: number): string => (m % 1440 === 0 ? `${m / 1440}일` : m % 60 === 0 ? `${m / 60}시간` : `${m}분`);

const hostOf = (url: string): string => URL.parse(url)?.hostname ?? '';

const TITLE_MAX = 30;
const short = (text: string): string => ([...text].length > TITLE_MAX ? `${[...text].slice(0, TITLE_MAX - 1).join('')}…` : text);
/** 주기 자동화의 말에서 고치면 어긋나는 것: 주소, 「평일마다 9시에」「두 시간마다」. */
const URL_IN_TEXT = /https?:\/\/[^\s「」]+/g;
const WHEN_IN_TEXT = /(?:평일|매일)(?:마다)?|(?:\d{1,2}|한|두|세|네) ?시간마다|(?:(?:아침|오전|낮|오후|저녁|밤) ?)?\d{1,2}시(?: ?\d{1,2}분)?(?:에|마다)*/g;

/** 반복·날짜·시각을 말한 조각. 바로 뒤에 때를 따로 적는 이름에서 뺀다. */
const DATE_IN_TEXT = /(?:오늘|내일|모레)(?!의)|(?:매주|이번 ?주|다음 ?주)(?: ?[월화수목금토일]요일)?(?:마다|에)?|[월화수목금토일]요일(?:마다|에)|(?:매월|매달) ?\d{1,2}일(?:마다|에)?|\d{1,2}월 ?\d{1,2}일(?:에)?|(?:딱 )?(?:한|1) ?번(?:만)?/g;

/** 「주말 빼고」「화요일이랑 목요일은 제외」. 요일을 뺀 주기의 이름에서 뺀다. */
const DAY_SKIP = /(?:(?:주말|[월화수목금토일]요일)(?:이랑|하고|과|와|랑|,|·)? ?)+(?:에는|엔|은|는)? ?(?:빼고|제외(?:하고|한)?|말고)(?:는)?/g;
const hasSkippedDays = (t: AutomationTrigger | undefined): boolean => t?.type === 'cycle' && t.every === 'hours' && !!t.exceptDays?.length;
const withoutSkippedDays = (text: string, t: AutomationTrigger | undefined): string => (hasSkippedDays(t) ? text.replace(DAY_SKIP, ' ').replace(/(?:평일|주말)(?:에)?만 ?/g, ' ').replace(/\s+/g, ' ').trim() : text);

/** 「주말」「화·목」. 월요일부터 적는다. */
function daysText(days: readonly number[]): string {
  const sorted = [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  return sorted.join() === '6,0' ? '주말' : sorted.map((d) => '일월화수목금토'[d]).join('·');
}

/** 영어는 앞이나 끝의 날 말(「Today: …」「… tomorrow at 3 PM」), 일본어는 앞의 것만 뺀다. 「today’s」와 사람 이름(明日香)은 둔다. */
const EN_DAY = "(?:today|tonight|tomorrow)(?!['’\\w])(?: at \\d{1,2}(?::\\d{2})?(?: ?[ap]\\.?m\\.?)?)?";
const EN_DAY_FIRST = new RegExp(`^${EN_DAY}\\s*[:,–—-]?\\s+`, 'i');
const EN_DAY_LAST = new RegExp(`\\s+${EN_DAY}(?=[.!]?$)`, 'i');
const JA_DAY_FIRST = /^(?:今日|本日|明日|明後日|きょう|あした)(?:の|に|は|、|(?=午|朝|夜|\d))(?:(?:午前|午後|朝|昼|夜)の?)?(?:\d{1,2}時(?:\d{1,2}分|半)?)?(?:に|は|の|、)?/;

/** 때를 뺀 할 일. 다 빠지면 받은 글 그대로다. */
export function withoutWhen(instruction: string): string {
  const ko = instruction.replace(DATE_IN_TEXT, ' ').replace(WHEN_IN_TEXT, ' ').replace(/\s+/g, ' ').trim();
  const what = ko.replace(EN_DAY_FIRST, '').replace(EN_DAY_LAST, '').replace(JA_DAY_FIRST, '');
  if (!what) return instruction;
  // 앞의 날 말을 떼면 남은 영어 문장의 첫 글자가 소문자가 된다.
  return EN_DAY_FIRST.test(ko) ? `${what.charAt(0).toUpperCase()}${what.slice(1)}` : what;
}

const SPOKEN_TITLE_MAX = 20;
/** 말에 없어도 이름에 붙일 수 있는 낱말. */
const PLAIN_WORDS = new Set(['확인', '알림', '알려주기', '챙기기', '정리', '하기', '보기']);
/** 빼거나 뒤집는 말. 할 일에 있는데 이름에서 빠지면 뜻이 반대가 된다. */
const NEGATIONS = ['빼고', '제외', '말고', '않'];

/**
 * 모델이 낸 이름. 보이는 데만 쓴다. 길거나 여러 줄이거나 주소가 있거나, 할 일에 없는 말(없는 조건)을 붙였으면 쓰지 않는다.
 */
export function spokenTitle(title: unknown, asked: string, trigger?: AutomationTrigger): string | undefined {
  const instruction = withoutSkippedDays(asked, trigger);
  if (typeof title !== 'string' || /[\r\n「」[\]<>·]|https?:|www\.|\.[a-z]{2,}/i.test(title)) return undefined;
  const name = withoutWhen(title.replace(/\s+/g, ' ').trim());
  if ([...name].length < 2 || [...name].length > SPOKEN_TITLE_MAX) return undefined;
  const said = instruction.replace(/\s+/g, '').toLowerCase();
  if ((name.match(/\d+/g) ?? []).some((n) => !said.includes(n))) return undefined;
  if (NEGATIONS.some((n) => said.includes(n) && !name.includes(n))) return undefined;
  return name.split(' ').every((w) => PLAIN_WORDS.has(w) || said.includes([...w].slice(0, 2).join('').toLowerCase())) ? name : undefined;
}

/**
 * 말로 가리키는 짧은 이름. 주소와 조건 숫자를 넣지 않아 기준·시각을 고쳐도 어긋나지 않는다.
 * 부탁한 말 전체는 `instruction` 에 있다.
 */
export function automationTitle(t: AutomationTrigger, instruction: string): string {
  switch (t.type) {
    case 'cycle': {
      const what = withoutSkippedDays(instruction, t).replace(URL_IN_TEXT, ' ').replace(WHEN_IN_TEXT, ' ').replace(/\s+/g, ' ').trim();
      return short(what || '주기 알림');
    }
    case 'mail':
      return short(automationCondition(t));
    case 'calendar': {
      const what = calendarWhat(t.words);
      return short(t.when === 'before' ? `${what} 미리 알림` : `${what} 변경`);
    }
    case 'web':
      return short(`${hostOf(t.url).replace(/^www\./, '')} · ${{ price: '값', stock: '재고', items: '새 글', text: '글' }[t.watch]}`);
  }
}

/** 낱말 앞의 기간·확인 말(「3분 동안만 메일 확인해서 」). */
const LEAD = /^.*(?:동안만?|메일 ?(?:을 ?)?(?:확인|체크)(?:해서|하고)?) +/;
/** 낱말 뒤의 부탁 말(「메일 오는데」「오면 알려」). */
const ASK_TAIL = /(?: ?메일)?(?:이|가|도)? ?(?<![가-힣])(?:오면|오는데|오거든|왔는지|있으면|도착하면|알려).*$/;
const SOURCE = /^(\S{2,})에서 +(?=\S)/;
const keyOf = (w: string): string => w.replace(/ ?(?:관련(?:된| 있는)?|쪽)?(?: ?메일)?$/, '') || w;

/**
 * 모델이 낸 낱말을 조건으로 쓸 꼴로 줄인다: 부탁 말을 떼고, 겹치는 것은 짧은 하나만 남기고,
 * 「은행에서 출금」의 「은행」처럼 어디서 오는지만 말한 낱말은 뺀다. 남는 글은 모두 받은 글의 한 부분이다.
 */
export function conditionWords(words: readonly string[]): string[] {
  const sources = new Set<string>();
  const cleaned = words.map((w) => {
    const said = w.trim().replace(LEAD, '').replace(ASK_TAIL, '').trim();
    const source = SOURCE.exec(said)?.[1];
    if (source) sources.add(source);
    return said.replace(SOURCE, '');
  });
  const byKey = new Map<string, string>();
  for (const w of cleaned) {
    if ([...w].length < 2 || sources.has(keyOf(w))) continue;
    const had = byKey.get(keyOf(w));
    if (had === undefined || w.length < had.length) byKey.set(keyOf(w), w);
  }
  return [...byKey.values()];
}

/** 낱말이 이미 그 말로 끝나면 겹쳐 붙이지 않는다(「결제 관련 메일」). */
const withNoun = (what: string, noun: '메일' | '일정'): string => (what.endsWith(noun) ? what : `${what} ${noun}`);
/** 낱말이 아니라 조건을 말한 구(「광고메일 빼고」「10만원 넘는것만」). */
const CLAUSE = /(?:빼고|제외(?:하고)?|것만|거만)$|\s\S*만$/;

/** 「택배 메일」「새 메일(광고메일 빼고)」「출금 메일(10만원 넘는것만)」. */
function mailText(said: readonly string[]): string {
  const clauses = said.filter((w) => CLAUSE.test(w));
  const what = withNoun(said.filter((w) => !CLAUSE.test(w)).join(', ') || '새', '메일');
  return clauses.length > 0 ? `${what}(${clauses.join(', ')})` : what;
}
const calendarWhat = (words: readonly string[]): string => (words.length > 0 ? withNoun(words.join(', '), '일정') : '일정');

export function automationCondition(t: AutomationTrigger): string {
  switch (t.type) {
    case 'cycle':
      return t.every === 'weekdays' ? `평일 ${t.time}` : `${t.hours}시간마다${t.exceptDays?.length ? `(${daysText(t.exceptDays)} 빼고)` : ''}`;
    case 'mail':
      return mailText([...t.from, ...(t.about ? [t.about] : [])]);
    case 'calendar': {
      const except = t.except?.length ? `(${t.except.map((w) => `「${w}」`).join('·')} 빼고)` : '';
      const what = `${calendarWhat(t.words)}${except}`;
      return t.when === 'before' ? `${what} ${minutesText(t.minutes)} 전` : `${what}이 새로 잡히거나 바뀌면`;
    }
    case 'web': {
      const what = t.watch === 'price' ? (t.below ? `${t.below.toLocaleString('ko-KR')}원 아래로 내려가면` : t.above ? `${t.above.toLocaleString('ko-KR')}원 위로 올라가면` : t.dropOnly ? '값이 내려가면' : '값이 바뀌면') : t.watch === 'stock' ? (t.seats ? '자리가 나면' : '재고가 들어오면') : t.watch === 'items' ? '새 글이 올라오면' : '글이 바뀌면';
      return `${hostOf(t.url)} · ${what}${t.about ? `(${t.about})` : ''}`;
    }
  }
}

/** 할 일 글이 쓰이는가: 작업에 지시로 넘기거나, 주기 알림의 말풍선에 그대로 낸다. 그 밖에는 고쳐도 하는 일이 없다. */
export const usesInstruction = (triggerType: AutomationTriggerType | string, action: AutomationAction | string): boolean => action === 'task' || triggerType === 'cycle';

const COUNT_WORDS = ['한', '두', '세', '네', '다섯', '여섯', '일곱', '여덟', '아홉', '열', '열한', '열두'];
const COUNT = `\\d{1,2}|${[...COUNT_WORDS].reverse().join('|')}`;
const countOf = (text: string): number => (COUNT_WORDS.includes(text) ? COUNT_WORDS.indexOf(text) + 1 : Number(text));
/** 「두 시간마다」「30분마다」. */
const EVERY_IN_TEXT = new RegExp(`(?<![\\d가-힣])(${COUNT}) ?(시간|분) ?마다`, 'g');
/** 「평일 아침 9시에」. 앞에 평일·매일이 있거나 뒤에 에·마다가 붙은 시각만 주기를 말한 것으로 본다(「3시 회의」는 할 일의 내용이다). */
const CLOCK_IN_TEXT = new RegExp(`(?<![\\d가-힣])((?:평일|매일)(?:마다)? ?)?(?:(아침|새벽|오전|낮|점심|오후|저녁|밤) ?)?(${COUNT}) ?시(?!간)(?: ?(\\d{1,2})분| ?(반))?(에|마다)?`, 'g');

interface ScheduleWords {
  text: string;
  /** 지울 때 남기는 「평일」「매일」. */
  keep: string;
  fits(t: CycleTrigger): boolean;
}

function scheduleWords(text: string): ScheduleWords[] {
  const every = [...text.matchAll(EVERY_IN_TEXT)].map((m) => ({ text: m[0], keep: '', fits: (t: CycleTrigger) => m[2] === '시간' && t.every === 'hours' && t.hours === countOf(m[1]!) }));
  const clock = [...text.matchAll(CLOCK_IN_TEXT)].flatMap((m) => {
    const [all, day = '', part, hourText, minuteText, half, particle] = m;
    if (!day && !particle) return [];
    const hour = countOf(hourText!);
    const minute = half ? 30 : Number(minuteText ?? 0);
    const hours = part === '아침' || part === '새벽' || part === '오전' ? [hour % 12] : part === '오후' || part === '저녁' || part === '밤' ? [(hour % 12) + 12] : [hour, (hour + 12) % 24];
    const fits = (t: CycleTrigger) => t.every === 'weekdays' && hours.some((h) => `${String(h).padStart(2, '0')}:${String(minute).padStart(2, '0')}` === t.time);
    return [{ text: all, keep: day, fits }];
  });
  return [...every, ...clock];
}

/** 새로 적어 넣은 시각·간격이 주기와 어긋난다. 글을 고쳐서는 주기가 바뀌지 않는다. */
export function addsOtherSchedule(t: CycleTrigger, before: string, after: string): boolean {
  const had = new Set(scheduleWords(before).map((w) => w.text));
  return scheduleWords(after).some((w) => !had.has(w.text) && !w.fits(t));
}

/** 주기를 고치면 앞 주기를 말하던 시각·간격을 글에서 뺀다. 남는 것이 없으면 그대로 둔다. */
export function withoutStaleSchedule(text: string, before: CycleTrigger, after: CycleTrigger): string {
  const stale = scheduleWords(text).filter((w) => w.fits(before) && !w.fits(after));
  if (stale.length === 0) return text;
  const left = stale.reduce((out, w) => out.replace(w.text, w.keep), text).replace(/\s+/g, ' ').trim();
  return left || text;
}

const TAIL_MAX = 30;

/** 지켜보는 페이지를 가려 보는 이름: 읽은 페이지 이름(바깥 글이라 「」 안), 없으면 주소의 뒷부분. */
export function pageLabel(url: string, name?: string): string | undefined {
  if (name) return `「${name}」`;
  const parsed = URL.parse(url);
  if (!parsed) return undefined;
  let tail = `${parsed.pathname}${parsed.search}${parsed.hash}`.replace(/^\/+|\/+$/g, '');
  try {
    tail = decodeURIComponent(tail);
  } catch {
    // 깨진 글자는 적힌 그대로 보인다.
  }
  const chars = [...tail];
  if (chars.length === 0) return undefined;
  return chars.length > TAIL_MAX ? `…${chars.slice(1 - TAIL_MAX).join('')}` : tail;
}
