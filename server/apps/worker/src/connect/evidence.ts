// 「허용」을 카드 없이 해도 되는지 보는 근거 검사(명세 21 §7). 대상을 가리키는 말이 사용자의 말과 맞는가.
import { wallTime } from '@pickle/protocol';
import { wordsOf } from './deviceCalendar.js';

const squash = (s: string) => s.replace(/\s+/g, '').toLowerCase();

const EN_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const EN_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DAY = 24 * 60 * 60_000;

/** 벽시계 날짜·시각. 날짜는 그날 0시를 UTC 로 읽은 ms 다. */
interface Moment {
  day: number;
  minutes: number | null;
}

/** 말에 든 날짜 하나하나를 「이 날이 맞는가」로. */
function dateMentions(said: string, today: number): Array<(day: number) => boolean> {
  let text = said.toLowerCase();
  const out: Array<(day: number) => boolean> = [];
  const take = (re: RegExp, make: (m: RegExpExecArray) => ((day: number) => boolean) | null) => {
    text = text.replace(re, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpExecArray;
      const check = make(m);
      if (!check) return m[0]!;
      out.push(check);
      return ' ';
    });
  };
  const offset = (n: number) => (day: number) => day === today + n * DAY;
  const monthDay = (month: number, date: number) => (day: number) => new Date(day).getUTCMonth() + 1 === month && new Date(day).getUTCDate() === date;
  const weekday = (dow: number, week: 'next' | 'this' | null) => (day: number) => {
    if (new Date(day).getUTCDay() !== dow) return false;
    // 주는 월요일부터다.
    const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
    if (week === 'next') return day >= monday + 7 * DAY && day < monday + 14 * DAY;
    if (week === 'this') return day >= monday && day < monday + 7 * DAY;
    return day >= today && day < today + 7 * DAY;
  };

  take(/(\d{4})-(\d{2})-(\d{2})/g, (m) => (day) => new Date(day).toISOString().startsWith(`${m[1]}-${m[2]}-${m[3]}`));
  take(/(\d{1,2})\s*(?:월|月)\s*(\d{1,2})\s*(?:일|日)/g, (m) => monthDay(Number(m[1]), Number(m[2])));
  take(/(?<![\d/])(\d{1,2})\/(\d{1,2})(?![\d/])/g, (m) => monthDay(Number(m[1]), Number(m[2])));
  take(new RegExp(`\\b(${EN_MONTHS.join('|')})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`, 'g'), (m) => monthDay(EN_MONTHS.indexOf(m[1]!) + 1, Number(m[2])));
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${EN_MONTHS.join('|')})\\b`, 'g'), (m) => monthDay(EN_MONTHS.indexOf(m[2]!) + 1, Number(m[1])));
  take(/day after tomorrow|모레|明後日/g, () => offset(2));
  take(/글피|明々後日/g, () => offset(3));
  take(/tomorrow|내일|明日/g, () => offset(1));
  take(/today|tonight|오늘|今日/g, () => offset(0));
  take(/yesterday|어제|昨日/g, () => offset(-1));
  take(/(다음\s*주|담주|이번\s*주)?\s*([일월화수목금토])요일/g, (m) => weekday('일월화수목금토'.indexOf(m[2]!), !m[1] ? null : m[1].startsWith('이번') ? 'this' : 'next'));
  take(/(来週|今週)?の?([日月火水木金土])曜日?/g, (m) => weekday('日月火水木金土'.indexOf(m[2]!), !m[1] ? null : m[1] === '今週' ? 'this' : 'next'));
  take(new RegExp(`\\b(?:(next|this)\\s+)?(${EN_DAYS.join('|')})\\b`, 'g'), (m) => weekday(EN_DAYS.indexOf(m[2]!), (m[1] as 'next' | 'this' | undefined) ?? null));
  // 요일 없이 말한 주·달.
  const monday = today - ((new Date(today).getUTCDay() + 6) % 7) * DAY;
  const weekFrom = (start: number) => (day: number) => day >= start && day < start + 7 * DAY;
  const monthFrom = (ahead: number) => (day: number) => {
    const [a, b] = [new Date(today), new Date(day)];
    return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() === ahead;
  };
  take(/다음\s*주|담주|next week|来週/g, () => weekFrom(monday + 7 * DAY));
  take(/이번\s*주|this week|今週/g, () => weekFrom(monday));
  take(/다음\s*달|next month|来月/g, () => monthFrom(1));
  take(/이번\s*달|this month|今月/g, () => monthFrom(0));
  take(/(\d{1,2})\s*일(?![정기간주])/g, (m) => (day) => new Date(day).getUTCDate() === Number(m[1]));
  return out;
}

/** 말에 든 시각 하나하나를 「이 분이 맞는가」로. 오전·오후가 없는 1~7시는 오후로도 본다. */
function timeMentions(said: string): Array<(minutes: number) => boolean> {
  const out: Array<(minutes: number) => boolean> = [];
  const re = /(오전|아침|새벽|午前|오후|저녁|밤|낮|午後)?\s*(?:(\d{1,2}):(\d{2})|(\d{1,2})\s*(?:시(?![간작험장])|時(?!間))\s*(?:(\d{1,2})\s*(?:분|分)|(반|半))?|(\d{1,2})(?=\s*[ap]\.?m\b))\s*([ap]\.?m\b)?/gi;
  for (const m of said.matchAll(re)) {
    const hour = Number(m[2] ?? m[4] ?? m[7]);
    const minute = Number(m[3] ?? m[5] ?? (m[6] ? 30 : 0));
    const half = m[8]?.toLowerCase().startsWith('p') || /오후|저녁|밤|낮|午後/.test(m[1] ?? '') ? 'pm' : m[8] || m[1] ? 'am' : null;
    const hours = half === 'pm' ? [(hour % 12) + 12] : half === 'am' ? [hour % 12] : hour >= 1 && hour <= 7 ? [hour, hour + 12] : [hour];
    out.push((at) => hours.some((h) => at === h * 60 + minute));
  }
  return out;
}

const momentOf = (wall: string): Moment => ({
  day: Date.parse(`${wall.slice(0, 10)}T00:00:00Z`),
  minutes: wall.length > 10 ? Number(wall.slice(11, 13)) * 60 + Number(wall.slice(14, 16)) : null,
});

/**
 * [said] 에 든 날짜·시각이 모두 [walls] 중 하나(옛 시작, 새 시작)와 맞는가. 말에 없으면 볼 것이 없다.
 * 「내일 치과 지워」로 다음 주의 치과 하나를 찾았을 때 지우지 않는다.
 */
export function agreesOnWhen(said: string, walls: string[], now: Date, timeZone: string): boolean {
  const today = Date.parse(`${wallTime(now, timeZone).toISOString().slice(0, 10)}T00:00:00Z`);
  const moments = walls.map(momentOf);
  return (
    dateMentions(said, today).every((is) => moments.some((m) => is(m.day))) &&
    timeMentions(said).every((is) => moments.some((m) => m.minutes !== null && is(m.minutes)))
  );
}

/** 검색 말(제목 낱말·날짜)이 모두 [quote] 에 있는가. */
export function searchInQuote(quote: string, search: { query: string; date: string | null }, now: Date, timeZone: string): boolean {
  const q = squash(quote);
  if (!wordsOf(search.query).every((w) => q.includes(squash(w)))) return false;
  if (!search.date) return !!search.query;
  const today = Date.parse(`${wallTime(now, timeZone).toISOString().slice(0, 10)}T00:00:00Z`);
  const day = momentOf(search.date).day;
  return dateMentions(quote, today).some((is) => is(day));
}
