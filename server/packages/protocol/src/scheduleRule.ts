// 예약의 때 계산(명세 06 §5). 순수 함수만 둔다. 지금 시각은 부르는 쪽이 준다.

export type ScheduleRule =
  | { every: 'once'; date: string; time: string }
  | { every: 'daily'; time: string; include?: BriefingInclude }
  | { every: 'weekly'; weekday: number; time: string; include?: BriefingInclude }
  | { every: 'monthly'; day: number; time: string };

/** 브리핑에 담을 것. 없으면 모두 담는다. */
export interface BriefingInclude {
  mail?: boolean;
  calendar?: boolean;
  decisions?: boolean;
  weather?: boolean;
}

export const DEFAULT_TIME_ZONE = 'Asia/Seoul';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 놓침 기준(명세 06 §5): 예정 시각(브리핑은 `deliver_at`)에서 이만큼 지나면 돌리지 않는다. */
export const MISS_AFTER_MS = { repeating: 2 * HOUR, once: 24 * HOUR, briefing: 4 * HOUR };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

const daysInMonth = (year: number, month0: number): number => new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();

function includeFrom(input: unknown): BriefingInclude | null {
  if (typeof input !== 'object' || input === null) return null;
  const include = input as Record<string, unknown>;
  const out: BriefingInclude = {};
  for (const k of ['mail', 'calendar', 'decisions', 'weather'] as const) if (typeof include[k] === 'boolean') out[k] = include[k] as boolean;
  return out;
}

/** 꼴이 틀리면 null. 모르는 칸은 버린다. */
export function parseScheduleRule(input: unknown): ScheduleRule | null {
  if (typeof input !== 'object' || input === null) return null;
  const r = input as Record<string, unknown>;
  const time = r.time;
  if (typeof time !== 'string' || !TIME.test(time)) return null;
  switch (r.every) {
    case 'once': {
      const m = typeof r.date === 'string' ? DATE.exec(r.date) : null;
      if (!m) return null;
      const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
      if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo - 1)) return null;
      return { every: 'once', date: m[0], time };
    }
    case 'daily': {
      const include = includeFrom(r.include);
      return include ? { every: 'daily', time, include } : { every: 'daily', time };
    }
    case 'weekly': {
      if (!Number.isInteger(r.weekday) || (r.weekday as number) < 0 || (r.weekday as number) > 6) return null;
      const include = includeFrom(r.include);
      const rule = { every: 'weekly' as const, weekday: r.weekday as number, time };
      return include ? { ...rule, include } : rule;
    }
    case 'monthly':
      return Number.isInteger(r.day) && (r.day as number) >= 1 && (r.day as number) <= 31 ? { every: 'monthly', day: r.day as number, time } : null;
    default:
      return null;
  }
}

const formats = new Map<string, Intl.DateTimeFormat>();
function formatOf(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    formats.set(timeZone, f);
  }
  return f;
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return false;
  try {
    formatOf(value);
    return true;
  } catch {
    return false;
  }
}

/** 그곳의 날짜·시각을 UTC 로 적은 값. `schedule_runs.slot` 이 이 꼴이다. */
export function wallTime(at: Date, timeZone: string): Date {
  const p: Record<string, number> = {};
  for (const part of formatOf(timeZone).formatToParts(at)) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return new Date(Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!, at.getUTCMilliseconds()));
}

/** 그곳의 날짜·시각(`wallTime` 꼴)이 가리키는 시각. 서머타임으로 없는 시각은 바로 다음, 두 번 있는 시각은 첫 번째. */
export function instantOf(wall: Date, timeZone: string): Date {
  const w = wall.getTime();
  const offset = (t: number) => wallTime(new Date(t), timeZone).getTime() - t;
  const before = offset(w - DAY);
  const after = offset(w + DAY);
  const hits = [w - before, w - after].filter((t) => wallTime(new Date(t), timeZone).getTime() === w);
  if (hits.length > 0) return new Date(Math.min(...hits));
  // 건너뛴 구간: 시계가 넘어간 바로 그때.
  let lo = w - after;
  let hi = w - before;
  while (hi - lo > MINUTE) {
    const mid = lo + Math.floor((hi - lo) / (2 * MINUTE)) * MINUTE;
    if (offset(mid) === before) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

export interface Occurrence {
  /** 도는 때(브리핑은 보내는 때). */
  at: Date;
  /** 회차: 그곳의 예정 날짜·시각. */
  slot: Date;
}

/** `after` 보다 뒤의 첫 회차. 지난 한 번짜리는 null. */
export function nextOccurrence(rule: ScheduleRule, timeZone: string, after: Date): Occurrence | null {
  const [hour, minute] = rule.time.split(':').map(Number) as [number, number];
  const occurrence = (slot: number): Occurrence | null => {
    const at = instantOf(new Date(slot), timeZone);
    return at.getTime() > after.getTime() ? { at, slot: new Date(slot) } : null;
  };
  if (rule.every === 'once') {
    const [y, m, d] = rule.date.split('-').map(Number) as [number, number, number];
    return occurrence(Date.UTC(y, m - 1, d, hour, minute));
  }
  const local = wallTime(after, timeZone);
  const [y, m, d] = [local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()];
  if (rule.every === 'monthly') {
    for (let i = -1; i <= 2; i++) {
      const first = new Date(Date.UTC(y, m + i, 1));
      const [yy, mm] = [first.getUTCFullYear(), first.getUTCMonth()];
      const found = occurrence(Date.UTC(yy, mm, Math.min(rule.day, daysInMonth(yy, mm)), hour, minute));
      if (found) return found;
    }
    return null;
  }
  for (let i = -1; i <= 9; i++) {
    const slot = Date.UTC(y, m, d + i, hour, minute);
    if (rule.every === 'weekly' && new Date(slot).getUTCDay() !== rule.weekday) continue;
    const found = occurrence(slot);
    if (found) return found;
  }
  return null;
}

/** 브리핑을 정한 시각보다 얼마나 먼저 준비하나. 30~60분 사이에서 사용자마다 흩는다. */
export function briefingLeadMs(userId: string): number {
  let h = 0;
  for (const c of userId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (30 + (h % 31)) * MINUTE;
}

/** 브리핑을 흩어 보내는 폭: 사용자가 정한 때의 앞뒤. */
export const BRIEFING_JITTER_MS = 7 * MINUTE;

/** 보내는 때를 옮기는 양. 사용자와 그곳의 날짜(`slot` 은 벽시계)로 정해진다. */
export function briefingJitterMs(userId: string, slot: Date): number {
  let h = 0x811c9dc5;
  for (const c of `${userId}:${slot.toISOString().slice(0, 10)}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return (h % ((2 * BRIEFING_JITTER_MS) / 1000 + 1)) * 1000 - BRIEFING_JITTER_MS;
}

/** 브리핑 실행의 「사용자가 정한 때」. 흩은 `deliverAt` 대신 화면과 날짜 셈에 쓴다. */
export function nominalAt(run: { slot: Date; deliverAt: Date | null }, timeZone: string): Date {
  const set = instantOf(run.slot, timeZone);
  return !run.deliverAt || Math.abs(run.deliverAt.getTime() - set.getTime()) <= BRIEFING_JITTER_MS ? set : run.deliverAt;
}

/**
 * `next_at` 을 새로 잡는다. `leadMs` 는 브리핑의 준비 시간(그 밖은 0). 보내는 때가 남았으면 그 회차다:
 * 준비 시간이 이미 지났으면 `next_at` 은 과거라 바로 준비한다.
 */
export function firstNextAt(rule: ScheduleRule, timeZone: string, now: Date, leadMs = 0): Date | null {
  const found = nextOccurrence(rule, timeZone, now);
  return found ? new Date(found.at.getTime() - leadMs) : null;
}

export interface DuePlan extends Occurrence {
  /** 다음 `next_at`. 한 번짜리는 null. */
  nextAt: Date | null;
}

/**
 * 때가 된 예약(`nextAt <= now`)에서 돌릴 회차 하나와 그다음 때. 서버가 꺼져 여러 번 밀렸으면 가장 늦은 것 하나만 본다.
 * 저장된 `nextAt` 이 규칙의 때와 다르면(당겨 놓은 것) 그 시각이 회차다.
 */
export function planDue(rule: ScheduleRule, timeZone: string, nextAt: Date, now: Date, leadMs = 0): DuePlan {
  const due = new Date(nextAt.getTime() + leadMs);
  const match = nextOccurrence(rule, timeZone, new Date(due.getTime() - 1));
  let current: Occurrence = match && match.at.getTime() === due.getTime() ? match : { at: due, slot: wallTime(due, timeZone) };
  if (rule.every === 'once') return { ...current, nextAt: null };
  for (;;) {
    const later = nextOccurrence(rule, timeZone, current.at)!;
    if (later.at.getTime() - leadMs > now.getTime()) return { ...current, nextAt: new Date(later.at.getTime() - leadMs) };
    current = later;
  }
}

export function isMissed(kind: string, rule: ScheduleRule, at: Date, now: Date): boolean {
  const limit = kind === 'briefing' ? MISS_AFTER_MS.briefing : rule.every === 'once' ? MISS_AFTER_MS.once : MISS_AFTER_MS.repeating;
  return now.getTime() - at.getTime() > limit;
}
