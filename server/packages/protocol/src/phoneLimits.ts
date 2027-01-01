// 실제 전화의 과금 기간·분 계산과 한도 문구(명세 14 §10·§11). 밤은 `phoneNight.ts`. 시각은 모두 `Asia/Seoul` 로 센다.
import { REAL_PHONE_LIMITS, type PhoneTerms } from './calls.js';
import { phoneBlockedText, type PhoneBlockReason } from './phoneNumber.js';
import { instantOf, wallTime } from './scheduleRule.js';

const PHONE_TIME_ZONE = 'Asia/Seoul';
const DAY = 24 * 60 * 60_000;

/** 남아 있는 걸어 온 전화 기록의 보관(명세 14 §18.1). */
export const INBOUND_LIMITS = {
  /** 누구의 것인지 모르는 기록을 남기는 시간. */
  keepUnownedMs: 30 * 24 * 60 * 60_000,
};

/** 사용자 하루 통수를 새로 세는 새벽 4시(명세 21 §3). 실제·연습 전화가 같다. */
export function phoneDayStart(now: Date): Date {
  const shift = 4 * 60 * 60_000;
  return instantOf(new Date(Math.floor((wallTime(now, PHONE_TIME_ZONE).getTime() - shift) / DAY) * DAY + shift), PHONE_TIME_ZONE);
}

/** 같은 번호의 하루 상한을 새로 세는 0시. */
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
  | { reason: 'opted_out' | 'user_day' | 'number_day' | 'past_date' }
  | { reason: 'busy' }
  | { reason: 'night' }
  | { reason: 'month'; until: Date };

export const PHONE_NIGHT_CARD_TEXT = '지금은 밤이에요. 카드에서 「아침 8시에 걸기」를 누르면 그때 걸고, 「지금 걸기」를 누르면 바로 걸게요';
/** 승인한 뒤 걸기 전에 「내 전화번호」가 바뀌어 새 카드로 다시 물을 때. */
export const PHONE_NUMBER_CHANGED_CARD_TEXT = '내 전화번호가 바뀌어서 걸지 않았어요. 카드에서 번호를 확인하고 다시 눌러 주세요';
export const REAL_CARD_TEXT = '전화 카드를 올렸어요. 「걸기」를 누르면 걸게요';
export const REAL_CALL_CARD_TEXT = '전화 카드를 올렸어요. 「걸기」를 누르면 통화를 마친 뒤에 걸게요';
export const SAME_CARD_TEXT = '이미 올린 카드가 있어요. 「걸기」를 눌러 주세요';
export const PRACTICE_CARD_TEXT = '연습 전화 카드를 올렸어요. 「연습 전화 걸기」를 누르면 걸게요';
export const PRACTICE_CALL_CARD_TEXT = '연습 전화 카드를 띄웠어요. 누르면 통화를 마친 뒤에 걸게요';
/** 카드를 누르라고 말한 글. 카드가 걸지 않고 닫히면 [PHONE_CARD_CLOSED_TEXT] 로 바뀐다. */
export const PHONE_PRESS_TEXTS: readonly string[] = [REAL_CARD_TEXT, REAL_CALL_CARD_TEXT, SAME_CARD_TEXT, PHONE_NIGHT_CARD_TEXT, PHONE_NUMBER_CHANGED_CARD_TEXT, PRACTICE_CARD_TEXT, PRACTICE_CALL_CARD_TEXT];
export const PHONE_CARD_CLOSED_TEXT = '전화 카드를 닫았어요. 전화는 걸지 않았어요';
export const PHONE_NOT_CONNECTED_TEXT = '전화가 연결되지 않았어요. 잠시 뒤 다시 부탁해 주세요.';
export const PHONE_UNAVAILABLE_TEXT = '지금은 전화를 걸 수 없어요.';

/** 전화 기준(한국 시간)의 오늘 `YYYY-MM-DD`. */
export const phoneToday = (now: Date): string => wallTime(now, PHONE_TIME_ZONE).toISOString().slice(0, 10);

export const PHONE_PAST_DATE_TEXT = '지난 날짜예요. 언제로 할까요?';

/**
 * 예약의 날짜 가운데 지난 것(한국 시간 오늘 전). `all` 은 지금 예약이 지났거나 새 날짜 후보가 다 지난 것이라 걸지 않고,
 * `some` 은 후보에 지난 날이 섞인 것이라 카드를 만들지 않는다.
 */
export function passedDates(terms: PhoneTerms, existing: { date?: string } | null, now: Date): 'none' | 'some' | 'all' {
  const today = phoneToday(now);
  const asked = [...(terms.date ? [terms.date] : []), ...(terms.dates ?? [])];
  const past = asked.filter((d) => d < today).length;
  if ((existing?.date && existing.date < today) || (asked.length > 0 && past === asked.length)) return 'all';
  return past > 0 ? 'some' : 'none';
}

export function realPhoneRefusalText(refusal: Exclude<RealPhoneRefusal, { reason: 'busy' | 'night' }>, perDay: number): string {
  switch (refusal.reason) {
    case 'past_date':
      return PHONE_PAST_DATE_TEXT;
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
