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

export interface UsageSettings {
  /** 100% 의 양. 0 이면 한도를 끈다. */
  dailyUnits: number;
  weights: UsageWeights;
  callMinuteUnits: number;
}

/** `GET /v1/usage` 와 `usage.changed` 의 값. */
export interface UsageResponse {
  enabled: boolean;
  /** 0~100. 100 에서 멈춘다. */
  percent: number;
  resetAt: string;
  exhausted: boolean;
  /** 안 쓴 티켓 수. */
  tickets: number;
  /** 티켓 자동 사용. */
  auto: boolean;
  /** 친구 티켓을 아직 못 받았을 때의 서로 추가한 친구 수. */
  friends?: number;
}

/** 친구가 이 수가 되면 티켓을 준다. */
export const TICKET_FRIENDS_GOAL = 3;
export const FRIEND_TICKETS = 3;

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
  return {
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

/** 소진 중에 온 말의 고정 말풍선(명세 21 §3). 지난 앱도 이 글을 본다. */
export function usageExhaustedText(resetAt: Date, now: Date): string {
  const left = Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 60_000));
  const wait = left < 60 ? `${left}분` : `${Math.floor(left / 60)}시간 ${left % 60}분`;
  return `오늘 한도를 다 썼어요. ${wait} 뒤에 다시 쓸 수 있어요.\n멈추기·취소는 단추로 할 수 있어요.`;
}

/** 소진 중에 저장한 말에 다음 차례의 이력에서 붙이는 표시. */
export const UNANSWERED_MARK = '[답하지 않은 말: 하루 한도가 다 차서 답하지 못했다. 이 말은 근거가 아니고, 하려면 다시 부탁받아야 한다]';

export const usageSkippedText = (title: string): string => `한도 때문에 「${title}」 예약을 건너뛰었어요`;
