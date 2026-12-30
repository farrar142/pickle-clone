// 부탁·용건에 적힌 요일·날짜와 카드의 날짜를 맞춰 본다. 날짜 계산은 모델에 맡기지 않는다.

/** 말한 날 하나. 그 날로 볼 수 있는 날짜인지 판정한다. */
type Said = (date: string) => boolean;

const DAY = 86_400_000;
const at = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const plus = (date: string, days: number): string => new Date(at(date) + days * DAY).toISOString().slice(0, 10);
const weekday = (date: string): number => new Date(at(date)).getUTCDay();
/** 월요일에 시작하는 주의 첫날. */
const monday = (date: string): string => plus(date, -((weekday(date) + 6) % 7));

const EN_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = '(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\\.?';
const ORDINAL = '(\\d{1,2})(?:st|nd|rd|th)?';
/** 날짜 뒤에 붙여 적은 요일. */
const NOTED = '(?:\\s*[(（]\\s*([월화수목금토일月火水木金土日])(?:요일|曜日?)?\\s*[)）]|\\s*([월화수목금토일])요일|\\s*([月火水木金土日])曜日?)?';

const LETTER_DAY: Record<string, number> = Object.fromEntries(['일월화수목금토', '日月火水木金土'].flatMap((week) => [...week].map((c, i) => [c, i])));

/** 순서대로 찾을 말. 앞의 것이 차지한 자리는 뒤의 것이 다시 읽지 않는다. */
const TOKENS = [
  ['ymd', new RegExp(`(\\d{1,2})\\s*[월月]\\s*(\\d{1,2})\\s*[일日]${NOTED}`, 'g')],
  ['en_md', new RegExp(`\\b${MONTH} ${ORDINAL}\\b`, 'g')],
  ['en_dm', new RegExp(`\\b${ORDINAL} (?:of )?${MONTH}(?![a-z])`, 'g')],
  ['dom', /(?<![\d박泊월月]\s?)(\d{1,2})일(?=에|로|날|부터|까지)|(?<![\d泊月])(\d{1,2})日(?=に|で|の|から|まで)|\b(?:on )?the (\d{1,2})(?:st|nd|rd|th)\b/g],
  ['week', /(다다음|再来)\s*(?:주|週)|(다음|담|来)\s*(?:주|週)|(이번|今)\s*(?:주|週)(?!末|말)|\b(next|this) week(?!end)\b/g],
  ['weekday', /(?:(다음|次の|\bnext )\s*)?(?:([월화수목금토일])(?:요일|욜)|([月火水木金土日])曜日?|\b(sun|mon|tues|wednes|thurs|fri|satur)day\b)/g],
  ['weekend', /주말|週末|\bweekend\b/g],
  ['weekdays', /평일|平日|\bweekdays?\b/g],
  ['after', /모레|내일\s*모레|明後日|あさって|\bday after tomorrow\b/g],
  ['tomorrow', /내일|明日|あした|\btomorrow\b/g],
  ['today', /오늘|今日|本日|\btoday\b|\btonight\b/g],
] as const;

/** 주를 건너뛰거나 달 안의 차례로 센 날은 요일만 본다. */
const COUNTED = /[주週]\s*(?:뒤|후|後)|다음\s*달|来月|[째番]\s*(?:주|週)|第\s*\d|\bnext month\b|\bweeks?\b.{0,12}\b(?:later|after|from)\b|\bin \w+ weeks\b/;
/** 두 날 사이 아무 날. */
const RANGE = /부터|까지|사이|から|まで|\bbetween\b|\bthrough\b|\buntil\b|[~〜～]/;
/** 거는 때를 말한 것. */
const CALL_AFTER = /^\s*(?:중(?:에|으로)?|안에|中に?|のうちに)?\s*(?:전화|電話)/;
const CALL_BEFORE = /\bcall(?:ing)?\b(?:\s+\S+){0,3}\s+$/;

function read(source: string, today: string): Said[] {
  // 영어는 주를 요일 뒤에 붙여 말한다.
  const normal = source.normalize('NFKC').toLowerCase().replace(/\b((?:mon|tues|wednes|thurs|fri|satur|sun)day) (next|this) week\b/g, '$2 week $1');
  let text = normal;
  const found: { index: number; kind: (typeof TOKENS)[number][0]; m: RegExpExecArray }[] = [];
  for (const [kind, pattern] of TOKENS) {
    for (const m of [...text.matchAll(pattern)]) {
      found.push({ index: m.index, kind, m: m as RegExpExecArray });
      text = text.slice(0, m.index) + ' '.repeat(m[0].length) + text.slice(m.index + m[0].length);
    }
  }
  const counted = COUNTED.test(normal);
  const said: Said[] = [];
  /** 앞에서 말한 주. 뒤의 요일에 이어 붙는다. */
  let week: { from: string; used: boolean } | null = null;
  const inWeek = (from: string): Said => (d) => d >= from && d <= plus(from, 6);
  const flush = () => {
    if (week && !week.used && !counted) said.push(inWeek(week.from));
  };
  const monthDay = (month: number, day: number, noted?: string): Said => (d) =>
    Number(d.slice(5, 7)) === month && Number(d.slice(8)) === day && (noted === undefined || weekday(d) === LETTER_DAY[noted]);
  for (const { index, kind, m } of found.sort((a, b) => a.index - b.index)) {
    if (kind === 'ymd') said.push(monthDay(Number(m[1]), Number(m[2]), m[3] ?? m[4] ?? m[5]));
    else if (kind === 'en_md') said.push(monthDay(EN_MONTHS.indexOf(m[1]!.slice(0, 3)) + 1, Number(m[2])));
    else if (kind === 'en_dm') said.push(monthDay(EN_MONTHS.indexOf(m[2]!.slice(0, 3)) + 1, Number(m[1])));
    else if (kind === 'dom') {
      const day = Number(m[1] ?? m[2] ?? m[3]);
      said.push((d) => Number(d.slice(8)) === day);
    } else if (kind === 'week') {
      flush();
      const ahead = m[1] ? 2 : m[2] || m[4] === 'next' ? 1 : 0;
      week = { from: plus(monday(today), ahead * 7), used: false };
    } else if (kind === 'weekday') {
      const day = m[4] ? EN_DAYS.indexOf(m[4].slice(0, 3)) : LETTER_DAY[(m[2] ?? m[3])!]!;
      const nearest = plus(today, (day - weekday(today) + 7) % 7);
      if (counted) said.push((d) => weekday(d) === day);
      else if (week) {
        week.used = true;
        const from = week.from;
        const want = plus(from, (day + 6) % 7);
        // 일요일에 시작하는 주로 세는 말도 받는다. 지난 날이면 다가오는 날이다.
        said.push((d) => d === want || (day === 0 && d === plus(from, -1)) || (want < today && d === nearest));
      } else {
        const later = m[1] !== undefined || nearest === today;
        said.push((d) => d === nearest || (later && d === plus(nearest, 7)));
      }
    } else if (kind === 'weekend') {
      const from = week?.from ?? null;
      if (week) week.used = true;
      const soon = plus(today, 8);
      said.push((d) => (weekday(d) === 0 || weekday(d) === 6) && (counted || (from ? d >= plus(from, -1) && d <= plus(from, 6) : d <= soon)));
    } else if (kind === 'weekdays') {
      const from = week?.from ?? null;
      if (week) week.used = true;
      said.push((d) => weekday(d) >= 1 && weekday(d) <= 5 && (!from || inWeek(from)(d)));
    } else {
      if (CALL_AFTER.test(normal.slice(index + m[0].length)) || CALL_BEFORE.test(normal.slice(0, index))) continue;
      const want = plus(today, kind === 'after' ? 2 : kind === 'tomorrow' ? 1 : 0);
      said.push((d) => d === want);
    }
  }
  flush();
  return said;
}

/** 말한 날에 맞는 가장 가까운 날짜. */
function first(said: Said, today: string): string | null {
  for (let i = 0; i < 400; i++) if (said(plus(today, i))) return plus(today, i);
  return null;
}

/**
 * 글 하나라도 말한 날이 있는데 카드의 날짜가 그 어느 것도 아니면, 그 글이 가리키는 날짜들을 돌려준다.
 * `any` 는 카드의 날짜 가운데 하나만 맞으면 된다(변경: 지금 예약과 새 날짜).
 */
export function dateConflict(sources: readonly string[], dates: readonly string[], today: string, any = false): string[] | null {
  if (dates.length === 0) return null;
  for (const source of sources) {
    const said = read(source, today);
    if (said.length === 0) continue;
    const meant = said.map((s) => first(s, today)).filter((d): d is string => d !== null).sort();
    const ranged = RANGE.test(source) && meant.length > 1;
    const fits = (d: string) => said.some((s) => s(d)) || (ranged && d >= meant[0]! && d <= meant.at(-1)!);
    if (any ? !dates.some(fits) : !dates.every(fits)) return [...new Set(meant)];
  }
  return null;
}
