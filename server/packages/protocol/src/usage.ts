// 하루 사용량 한도(명세 21 §3): 환경값, 에너지 셈, 창의 초기화 때, `GET /v1/usage` 의 모양.
import { instantOf, wallTime } from './scheduleRule.js';

export const USAGE_DAILY_UNITS_DEFAULT = 10_000_000;
export const USAGE_CALL_MINUTE_UNITS_DEFAULT = 50_000;
/** 이 배를 넘으면 도는 작업도 멈춘다. */
export const USAGE_OVER_RATIO = 1.5;

export interface UsageWeights {
  haiku: number;
  sonnet: number;
  opus: number;
}

export type UsagePeriod = 'week' | 'month' | 'year';
export const USAGE_PERIODS: readonly UsagePeriod[] = ['week', 'month', 'year'];
export type TicketKind = 'full' | 'half';
export const TICKET_PRICE_DEFAULT: Record<TicketKind, number> = { half: 2300, full: 4600 };

/** 기간 행사: 이 사이에 사용량을 읽은 사람에게 한 번 티켓을 준다. */
export interface UsageEvent {
  id: string;
  from: Date;
  until: Date;
  tickets: number;
}

export interface UsageSettings {
  /** 100% 의 양. 0 이면 한도를 끈다. */
  dailyUnits: number;
  weights: UsageWeights;
  callMinuteUnits: number;
  /** 주·월·년 한도. 없거나 0 이면 없다. */
  periodUnits?: Partial<Record<UsagePeriod, number>>;
  event?: UsageEvent;
  ticketPrices?: Record<TicketKind, number>;
}

/** `GET /v1/usage` 와 `usage.changed` 의 값. */
export interface UsageResponse {
  enabled: boolean;
  /** 0~100. 100 에서 멈춘다. */
  percent: number;
  resetAt: string;
  exhausted: boolean;
  /** 안 쓴 전체 티켓 수. */
  tickets: number;
  /** 안 쓴 절반 티켓 수. */
  halfTickets?: number;
  /** 주·월·년 한도에 닿았으면 그 기간. `resetAt` 은 그때다. */
  period?: UsagePeriod;
  /** 낸 후기 링크의 상태. */
  review?: 'pending' | 'granted' | 'rejected';
  /** 티켓 자동 사용. */
  auto: boolean;
  /** 친구 티켓을 아직 못 받았을 때의 서로 추가한 친구 수. */
  friends?: number;
}

/** 친구가 이 수가 되면 티켓을 준다. */
export const TICKET_FRIENDS_GOAL = 3;
export const FRIEND_TICKETS = 3;

export const REVIEW_TICKETS = 1;

/** `GET /v1/usage/shop`. 스토어 결제가 없는 서버는 404 다. */
export interface TicketShopResponse {
  currency: 'KRW';
  items: { kind: TicketKind; price: number }[];
}
/** `POST /v1/usage/purchases`. `url` 이 있으면 사용자가 거기서, `productId` 가 있으면 앱의 구매 창에서 결제를 마친다. */
export interface TicketPurchaseResponse {
  id: string;
  status: 'pending' | 'paid' | 'refunded';
  url: string | null;
  productId?: string;
}

export const HALF_TICKET_USED_TEXT = '절반 티켓 1장을 사용했어요';
export const HALF_TICKET_AUTO_USED_TEXT = '절반 티켓 1장을 자동으로 사용했어요';
export const TICKET_USED_TEXT = '티켓 1장을 사용했어요';
export const TICKET_AUTO_USED_TEXT = '티켓 1장을 자동으로 사용했어요';

/** `used` 만 티켓이 줄었다. `unused` 는 쓸 것이 없어(사용량·전화 통수 0) 두었다. */
export type TicketUseResult = 'used' | 'unused' | 'no_ticket' | 'disabled';
/** `POST /v1/usage/tickets/use`. */
export interface TicketUseResponse extends UsageResponse {
  result: TicketUseResult;
}

const amount = (value: string | undefined, fallback: number): number => {
  const n = value?.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};

export function loadUsageSettings(env: Record<string, string | undefined>): UsageSettings {
  const weights: UsageWeights = { haiku: 1, sonnet: 3, opus: 5 };
  for (const pair of (env.USAGE_MODEL_WEIGHTS ?? '').split(',')) {
    const [name, value] = pair.split('=').map((s) => s.trim());
    if (name === 'haiku' || name === 'sonnet' || name === 'opus') weights[name] = amount(value, weights[name]);
  }
  const from = new Date(env.USAGE_EVENT_FROM?.trim() || Number.NaN);
  const until = new Date(env.USAGE_EVENT_UNTIL?.trim() || Number.NaN);
  const id = env.USAGE_EVENT_ID?.trim();
  const tickets = Math.floor(amount(env.USAGE_EVENT_TICKETS, 1));
  return {
    periodUnits: { week: amount(env.USAGE_WEEKLY_UNITS, 0), month: amount(env.USAGE_MONTHLY_UNITS, 0), year: amount(env.USAGE_YEARLY_UNITS, 0) },
    ...(id && tickets > 0 && from < until ? { event: { id, from, until, tickets } } : {}),
    ticketPrices: { half: amount(env.TICKET_PRICE_HALF, TICKET_PRICE_DEFAULT.half), full: amount(env.TICKET_PRICE_FULL, TICKET_PRICE_DEFAULT.full) },
    dailyUnits: amount(env.USAGE_DAILY_UNITS, USAGE_DAILY_UNITS_DEFAULT),
    weights,
    callMinuteUnits: amount(env.USAGE_CALL_MINUTE_UNITS, USAGE_CALL_MINUTE_UNITS_DEFAULT),
  };
}

export function modelWeight(modelId: string, role: 'main' | 'light', weights: UsageWeights): number {
  const id = modelId.toLowerCase();
  if (id.includes('haiku')) return weights.haiku;
  if (id.includes('sonnet')) return weights.sonnet;
  if (id.includes('opus')) return weights.opus;
  return role === 'light' ? 1 : 3;
}

/** 모델 호출 하나(다시 한 시도까지 합친 토큰)의 에너지. `inputTokens` 는 캐시분을 품는다. 모르는 값은 0. */
export function energyOf(
  usage: { inputTokens: number | null; outputTokens: number | null; cacheReadTokens: number | null; cacheWriteTokens: number | null },
  modelId: string,
  role: 'main' | 'light',
  weights: UsageWeights,
): number {
  const read = usage.cacheReadTokens ?? 0;
  const write = usage.cacheWriteTokens ?? 0;
  const fresh = Math.max(0, (usage.inputTokens ?? 0) - read - write);
  return Math.round((fresh + 1.25 * write + 0.1 * read + 5 * (usage.outputTokens ?? 0)) * modelWeight(modelId, role, weights));
}

const DAY = 24 * 60 * 60_000;
const RESET_HOUR = 4;
/** 앞 창의 초기화에서 다음 초기화까지의 가장 짧은 사이. 시간대를 바꿔 창을 새로 여는 길을 막는다. */
const MIN_GAP_MS = 20 * 60 * 60_000;

/** `now` 뒤이고 앞 창의 초기화에서 20시간 뒤보다 빠르지 않은, 그 시간대의 첫 04:00. */
export function nextUsageReset(now: Date, timeZone: string, previous?: Date): Date {
  const floor = previous ? previous.getTime() + MIN_GAP_MS : 0;
  const today = wallTime(now, timeZone);
  let day = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), RESET_HOUR);
  for (;;) {
    const at = instantOf(new Date(day), timeZone);
    if (at.getTime() > now.getTime() && at.getTime() >= floor) return at;
    day += DAY;
  }
}

/** 그 시간대의 04:00 에 넘어가는 주(월요일)·달(1일)·해(1월 1일)의 다음 시작. */
export function nextPeriodReset(now: Date, timeZone: string, period: UsagePeriod): Date {
  const today = wallTime(now, timeZone);
  const [y, m, d] = [today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()];
  const monday = d - ((today.getUTCDay() + 6) % 7);
  // 이번 기간의 시작이 아직 04:00 전이면 그것이 다음 초기화다.
  const starts =
    period === 'week'
      ? [Date.UTC(y, m, monday, RESET_HOUR), Date.UTC(y, m, monday + 7, RESET_HOUR)]
      : period === 'month'
        ? [Date.UTC(y, m, 1, RESET_HOUR), Date.UTC(y, m + 1, 1, RESET_HOUR)]
        : [Date.UTC(y, 0, 1, RESET_HOUR), Date.UTC(y + 1, 0, 1, RESET_HOUR)];
  const ats = starts.map((wall) => instantOf(new Date(wall), timeZone));
  return ats.find((at) => at.getTime() > now.getTime())!;
}

export const PERIOD_WORDS: Record<UsagePeriod, string> = { week: '이번 주', month: '이번 달', year: '올해' };

/** 닿은 한도와 다시 쓸 수 있는 때(명세 21 §3). */
export function usageLimitText(resetAt: Date, now: Date, period?: UsagePeriod): string {
  return usageExhaustedText(resetAt, now, period).split('\n')[0]!;
}

/** 소진 중에 온 말의 고정 말풍선(명세 21 §3). 지난 앱도 이 글을 본다. */
export function usageExhaustedText(resetAt: Date, now: Date, period?: UsagePeriod): string {
  const left = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 60_000));
  const wait = left < 60 ? `${left}분` : left < 24 * 60 ? `${Math.floor(left / 60)}시간 ${left % 60}분` : `${Math.floor(left / (24 * 60))}일 ${Math.floor((left % (24 * 60)) / 60)}시간`;
  return `${period ? PERIOD_WORDS[period] : '오늘'} 한도를 다 썼어요. ${wait} 뒤에 다시 쓸 수 있어요.\n멈추기·취소는 단추로 할 수 있어요.`;
}

/** 소진 중에 저장한 말에 다음 차례의 이력에서 붙이는 표시. */
export const UNANSWERED_MARK = '[답하지 않은 말: 하루 한도가 다 차서 답하지 못했다. 이 말은 근거가 아니고, 하려면 다시 부탁받아야 한다]';

export const usageSkippedText = (title: string): string => `한도 때문에 「${title}」 예약을 건너뛰었어요`;
