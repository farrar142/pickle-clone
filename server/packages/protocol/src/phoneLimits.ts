// 실제 전화의 밤·과금 기간·분 계산과 한도 문구(명세 14 §10·§11). 시각은 모두 `Asia/Seoul` 로 센다.
import { REAL_PHONE_LIMITS } from './calls.js';
import { phoneBlockedText, type PhoneBlockReason } from './phoneNumber.js';
import { instantOf, wallTime } from './scheduleRule.js';

const PHONE_TIME_ZONE = 'Asia/Seoul';
const NIGHT_FROM = 21;
const NIGHT_TO = 8;
const DAY = 24 * 60 * 60_000;

/** 21:00~08:00 에는 걸지 않는다. */
export function isPhoneNight(now: Date): boolean {
  const hour = wallTime(now, PHONE_TIME_ZONE).getUTCHours();
  return hour >= NIGHT_FROM || hour < NIGHT_TO;
}

/** 다음 08:00. 「아침 8시에 걸기」의 `scheduled_at`. */
export function nextPhoneMorning(now: Date): Date {
  const wall = wallTime(now, PHONE_TIME_ZONE).getTime();
  let morning = Math.floor(wall / DAY) * DAY + NIGHT_TO * 60 * 60_000;
  if (morning <= wall) morning += DAY;
  return instantOf(new Date(morning), PHONE_TIME_ZONE);
}

/** 하루 통수를 새로 세는 0시. */
export function realPhoneDayStart(now: Date): Date {
  return instantOf(new Date(Math.floor(wallTime(now, PHONE_TIME_ZONE).getTime() / DAY) * DAY), PHONE_TIME_ZONE);
}

/**
 * [at] 이 든 과금 기간 `[start, end)`. [anchor](업체 구독 시작 시각)에서 한 달씩이고 그 달에 같은 날이 없으면 말일이다.
 * 없으면 매월 1일 0시부터다.
 */
export function phoneBillingPeriod(at: Date, anchor: Date | null): { start: Date; end: Date } {
  const from = anchor ? wallTime(anchor, PHONE_TIME_ZONE) : new Date(Date.UTC(2000, 0, 1));
  const wall = wallTime(at, PHONE_TIME_ZONE);
  const startOf = (months: number): Date => {
    const y = from.getUTCFullYear();
    const m = from.getUTCMonth() + months;
    const day = Math.min(from.getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate());
    return instantOf(new Date(Date.UTC(y, m, day, from.getUTCHours(), from.getUTCMinutes(), from.getUTCSeconds())), PHONE_TIME_ZONE);
  };
  let k = (wall.getUTCFullYear() - from.getUTCFullYear()) * 12 + wall.getUTCMonth() - from.getUTCMonth();
  if (startOf(k) > at) k -= 1;
  return { start: startOf(k), end: startOf(k + 1) };
}

/** 응답 초를 분으로 올린다. 응답이 없으면 0. */
export const billedMinutes = (answeredSeconds: number): number => Math.ceil(Math.max(0, answeredSeconds) / 60);

/** 남은 분에서 이번 통화에 잡을 분. 2분 미만이면 걸지 않는다(null). */
export const reserveMinutes = (left: number): number | null => (left < REAL_PHONE_LIMITS.minReserveMinutes ? null : Math.min(REAL_PHONE_LIMITS.maxMinutes, left));

/** 걸지 못하는 까닭. `busy` 는 지금 잡힌 분이 정산되기를 기다리는 것이고 `night` 는 새 카드로 다시 묻는다. */
export type RealPhoneRefusal =
  | { reason: 'number'; block: PhoneBlockReason; number: string | null }
  | { reason: 'opted_out' | 'user_day' | 'number_day' }
  | { reason: 'busy' }
  | { reason: 'night' }
  | { reason: 'month'; until: Date };

export const PHONE_NIGHT_CARD_TEXT = '지금은 밤이라 바로 걸지 않아요. 카드에서 「아침 8시에 걸기」를 누르면 그때 걸게요';
export const PHONE_NIGHT_CANCELLED_TEXT = '밤 9시가 넘어 걸지 않았어요. 아침에 다시 부탁해 주세요.';
export const PHONE_NOT_CONNECTED_TEXT = '전화가 연결되지 않았어요. 잠시 뒤 다시 부탁해 주세요.';
export const PHONE_UNAVAILABLE_TEXT = '지금은 전화를 걸 수 없어요.';

export function realPhoneRefusalText(refusal: Exclude<RealPhoneRefusal, { reason: 'busy' | 'night' }>, perDay: number): string {
  switch (refusal.reason) {
    case 'number':
      return phoneBlockedText(refusal.block, refusal.number);
    case 'opted_out':
      return phoneBlockedText('opted_out');
    case 'user_day':
      return `실제 전화는 하루 ${perDay}통까지예요. 내일 다시 부탁해 주세요.`;
    case 'number_day':
      return '이 번호에는 오늘 더 걸 수 없어요.';
    case 'month': {
      const wall = wallTime(refusal.until, PHONE_TIME_ZONE);
      return `이번 달 실제 전화 시간을 다 썼어요. ${wall.getUTCMonth() + 1}월 ${wall.getUTCDate()}일부터 다시 걸 수 있어요.`;
    }
  }
}

/** 남은 분이 5분보다 짧을 때 카드에 보이는 말. 넉넉하면 null. */
export function shortCallText(reserved: number): string | null {
  return reserved < REAL_PHONE_LIMITS.maxMinutes ? `이번 달 남은 시간이 얼마 없어 통화가 ${reserved}분으로 짧아져요.` : null;
}
