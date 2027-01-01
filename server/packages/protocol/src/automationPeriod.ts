// 자동화의 확인 간격과 끝나는 때(명세 11 §4·§6). 순수 함수만 둔다.
// 모델은 사용자의 말 조각만 옮기고, 시각 셈은 여기서 한다.
import type { AutomationTriggerType } from './automations.js';
import { instantOf, wallTime } from './scheduleRule.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 조용한 시간(명세 11 §11): 사용자 시간대의 시각. */
export const QUIET_FROM_HOUR = 23;
export const QUIET_TO_HOUR = 8;

/** 확인 간격(명세 11 §7·§9). */
export const CHECK_EVERY = { mail: 5 * MINUTE, calendar: 5 * MINUTE, fetch: HOUR, computer: 3 * HOUR };

export const everyText = (ms: number): string => (ms % HOUR === 0 ? `${ms / HOUR}시간` : `${ms / MINUTE}분`);

/** 취소표 지켜보기의 기본 확인 간격과 가장 짧은 간격, 끝나는 때를 말하지 않았을 때의 기간. */
export const SEATS_EVERY = { fetch: 5 * MINUTE, computer: 15 * MINUTE, min: MINUTE };
export const SEATS_FOR_MS = 7 * DAY;

/** 「5분마다 확인」. 주기는 조건이 곧 때라 없다. 지켜보기는 어느 쪽으로 볼지 만들 때는 모른다. */
export function checkEveryText(type: AutomationTriggerType): string | null {
  if (type === 'cycle') return null;
  if (type === 'web') return `${everyText(CHECK_EVERY.fetch)}마다(작업 컴퓨터로 보면 ${everyText(CHECK_EVERY.computer)}마다) 확인`;
  return `${everyText(CHECK_EVERY[type])}마다 확인`;
}

/** 끝나는 때: 만든 때부터 세는 기간이거나 정한 시각. */
export type AutomationPeriod = { forMs: number } | { at: string };

const COUNTS: Record<string, number> = { 한: 1, 두: 2, 세: 3, 네: 4, 다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10, 열한: 11, 열두: 12 };
const NUM = `(\\d{1,4}|${Object.keys(COUNTS).sort((a, b) => b.length - a.length).join('|')})`;
const UNITS: Record<string, number> = { 분: MINUTE, 시간: HOUR, 일: DAY, 주: 7 * DAY, 주일: 7 * DAY };
const DAYS_SAID: Record<string, number> = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 일주일: 7, 한주: 7 };
const SPAN = new RegExp(`${NUM} ?(분|시간|일|주일|주)( ?반)? ?(?:동안|간|만|뒤 ?까지|후 ?까지)`);
const SPAN_DAYS = /(하루|이틀|사흘|나흘|일주일|한 ?주) ?(?:동안|간|만)/;
const WEEKDAY = '일월화수목금토';
/** 「까지」 앞에 올 수 있는 말: 날(오늘·요일·날짜)과 시각. */
const UNTIL = new RegExp(
  `(?:(오늘|내일|모레)|(?:(이번|다음) ?주 ?)?(?:([${WEEKDAY}])요일|(주말))|(이번|다음) ?주|(\\d{1,2})월 ?(\\d{1,2})일)? ?` +
    `(?:(새벽|아침|오전|낮|오후|저녁|밤)? ?(\\d{1,2})시(?: ?(\\d{1,2})분| ?(반))?|(자정))? ?까지`,
);

/**
 * 「2시간 동안」「오늘까지」「금요일까지」「오후 6시까지」. 알아듣지 못하면 null.
 * 날만 말하면 그날 23:59 다. 지난 시각도 그대로 돌려준다(받는 쪽이 거절한다).
 */
export function parsePeriod(text: string, timeZone: string, now: Date): AutomationPeriod | null {
  const span = SPAN.exec(text);
  if (span) {
    const [, n, unit, half] = span;
    const ms = ((COUNTS[n!] ?? Number(n)) + (half ? 0.5 : 0)) * UNITS[unit!]!;
    return ms > 0 && ms <= 366 * DAY ? { forMs: ms } : null;
  }
  const days = SPAN_DAYS.exec(text);
  if (days) return { forMs: DAYS_SAID[days[1]!.replace(' ', '')]! * DAY };

  const m = UNTIL.exec(text);
  if (!m) return null;
  const [, near, week, weekday, weekend, wholeWeek, month, date, part, hourText, minuteText, half, midnight] = m;
  if (!near && !weekday && !weekend && !wholeWeek && !month && !hourText && !midnight) return null;
  const local = wallTime(now, timeZone);
  const today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  let day = today;
  if (near) day += { 오늘: 0, 내일: 1, 모레: 2 }[near]! * DAY;
  else if (weekday || weekend || wholeWeek) {
    // 주는 월요일부터 센다.
    const from = (local.getUTCDay() + 6) % 7;
    const to = weekday ? (WEEKDAY.indexOf(weekday) + 6) % 7 : 6;
    const next = (week ?? wholeWeek) === '다음' ? 7 : 0;
    day += (week || wholeWeek ? to - from + next : (to - from + 7) % 7) * DAY;
  } else if (month) {
    const at = (year: number) => Date.UTC(year, Number(month) - 1, Number(date));
    if (new Date(at(local.getUTCFullYear())).getUTCDate() !== Number(date) || Number(month) > 12) return null;
    day = at(local.getUTCFullYear()) < today ? at(local.getUTCFullYear() + 1) : at(local.getUTCFullYear());
  }
  const instant = (wall: number): Date => instantOf(new Date(wall), timeZone);
  if (midnight) return { at: instant(day + DAY).toISOString() };
  if (!hourText) return { at: instant(day + DAY - MINUTE).toISOString() };
  const hour = Number(hourText);
  const minute = half ? 30 : Number(minuteText ?? 0);
  if (hour > 24 || minute > 59) return null;
  const afternoon = part === '오후' || part === '저녁' || part === '밤' || (part === '낮' && hour < 6);
  const at = instant(day + (afternoon && hour < 12 ? hour + 12 : hour) * HOUR + minute * MINUTE);
  // 「3시까지」를 오후 2시에 말하면 15시다.
  if (!part && hour < 12 && day === today && at <= now) return { at: instant(day + (hour + 12) * HOUR + minute * MINUTE).toISOString() };
  return { at: at.toISOString() };
}

/** 「오후 5:42까지」「12월 27일 오후 3:00까지」「12월 25일까지」. */
export function endsText(endsAt: Date, timeZone: string, now: Date): string {
  const end = wallTime(endsAt, timeZone);
  const today = wallTime(now, timeZone);
  const date = `${end.getUTCMonth() + 1}월 ${end.getUTCDate()}일`;
  const [h, m] = [end.getUTCHours(), end.getUTCMinutes()];
  if (h === 23 && m === 59) return `${date}까지`;
  const time = `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(m).padStart(2, '0')}`;
  const sameDay = end.getUTCFullYear() === today.getUTCFullYear() && end.getUTCMonth() === today.getUTCMonth() && end.getUTCDate() === today.getUTCDate();
  return `${sameDay ? time : `${date} ${time}`}까지`;
}

/** 되풀이를 말한 것. 다시 켜기·끄기는 한 번만 정한다. */
const REPEATED = /매일|매주|매달|날마다|마다|평일/;
const PART_CLOCK: Record<string, string> = { 새벽: '새벽 6시', 아침: '아침 8시', 오전: '오전 9시', 점심: '낮 12시', 낮: '낮 12시', 오후: '오후 1시', 저녁: '저녁 6시', 밤: '밤 9시' };

/**
 * 다시 켜거나 멈출 때: 「내일 아침 9시에」「월요일부터」「1시간 뒤」「3일 동안」. 알아듣지 못하거나 되풀이하는 말이면 null.
 * 날만 말하면 그날 0시(「…까지」는 23:59)다. 지난 시각도 그대로 돌려준다.
 */
export function parseSwitchAt(text: string, timeZone: string, now: Date): Date | null {
  let said = text.replace(/\s+/g, ' ').trim();
  if (REPEATED.test(said)) return null;
  said = said.replace(/(분|시간|일|주일|주)( ?반)? ?(?:있다가?|이따가?|후에?|뒤에?)/, '$1$2 뒤까지');
  // 「오늘은 꺼 줘」는 오늘까지다.
  said = said.replace(/^오늘(?: ?하루)?(?: ?종일)?(?:은|만| ?동안)?$/, '오늘까지');
  const until = /까지$/.test(said);
  said = said.replace(/(?: ?(?:에는|에|부터|쯤|께|까지))+$/, '');
  const spanned = SPAN.test(said) || SPAN_DAYS.test(said);
  if (spanned || /(?:뒤|후)$/.test(said)) {
    const span = parsePeriod(spanned ? said : `${said}까지`, timeZone, now);
    return span && 'forMs' in span ? new Date(now.getTime() + span.forMs) : null;
  }
  said = said
    .replace(/((?:이번|다음) ?주)(?! ?[월화수목금토일]요일)/, until ? '$1' : '$1 월요일')
    .replace(/주말/, until ? '주말' : '토요일')
    .replace(/(오늘|내일|모레|요일|일)(?:에|부터)(?= )/, '$1')
    .replace(/점심(?= ?\d)/, '낮')
    .replace(/(새벽|아침|오전|점심|낮|오후|저녁|밤)(?! ?\d)/, (part) => PART_CLOCK[part]!);
  const found = parsePeriod(`${said}까지`, timeZone, now);
  if (!found || !('at' in found)) return null;
  let at = Date.parse(found.at);
  const clock = /\d ?시|자정/.test(said);
  if (!clock && !until) at -= DAY - MINUTE;
  // 날을 말하지 않은 지난 시각은 다음에 오는 그 시각이다.
  if (clock && !/오늘|내일|모레|요일|월 ?\d/.test(said)) {
    const step = /새벽|아침|오전|낮|오후|저녁|밤/.test(said) ? DAY : DAY / 2;
    while (at <= now.getTime()) at += step;
  }
  return new Date(at);
}

/** 「오후 6:00」「12월 28일」. 다시 켜기·끄기의 때를 적는다. */
export function switchText(at: Date, timeZone: string, now: Date): string {
  const wall = wallTime(at, timeZone);
  if (wall.getUTCHours() === 0 && wall.getUTCMinutes() === 0) return `${wall.getUTCMonth() + 1}월 ${wall.getUTCDate()}일`;
  return endsText(at, timeZone, now).replace(/까지$/, '');
}

const UNTIL_ALL = new RegExp(UNTIL.source, 'g');
/** 「까지」 뒤가 지켜보는 일이면 끝나는 때다. 「6시까지 온 메일」의 「까지」는 아니다. */
const WATCHING = /^(?:만| ?(?:\d+ ?(?:분|시간)마다 ?)?(?:(?:새 )?(?:메일|일정)(?:을|를)? ?)?(?:확인|체크|지켜|감시|봐))/;
const CLEAR_SPAN = new RegExp(`${NUM} ?(?:분|시간|일|주일|주)(?: ?반)? ?(?:동안|뒤 ?까지|후 ?까지)|(?:하루|이틀|사흘|나흘|일주일|한 ?주) ?동안`);

/** 말에 든 끝나는 때. [clear] 가 아니면 끝내는 때인지 다른 뜻인지 알 수 없다. 없으면 null. */
export function saidPeriod(text: string): { phrase: string; clear: boolean } | null {
  const span = CLEAR_SPAN.exec(text);
  if (span) return { phrase: span[0], clear: true };
  let unclear: string | null = null;
  for (const m of text.matchAll(UNTIL_ALL)) {
    // 날도 시각도 없는 「까지」(「본문까지」)는 때가 아니다.
    if (m.slice(1).every((g) => g === undefined)) continue;
    const phrase = m[0].trim();
    if (WATCHING.test(text.slice(m.index + m[0].length))) return { phrase, clear: true };
    unclear ??= phrase;
  }
  return unclear ? { phrase: unclear, clear: false } : null;
}
