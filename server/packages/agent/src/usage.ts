// 모델 호출이 「누구의 하루 사용량에서 깎이나」의 문맥(명세 21 §3). 셈은 `modelCall.ts` 의 감싸개 한 곳이 한다.
// 모든 호출은 `withUsageCharge`(쓴다)나 `withoutUsage`(안 쓴다) 안에서 시작한다.
import { AsyncLocalStorage } from 'node:async_hooks';

/** 사용량에서 깎지 않는 쓰임. 여기 없는 것은 깎는다. */
export const FREE_USAGE = [
  /** 아침 브리핑. */
  'briefing',
  /** 「함께한 추억」 일기. */
  'diary',
  /** 둘러보기 제안. */
  'explore',
  /** 연결의 첫 읽기·따라잡기. */
  'connect_read',
  /** 먼저 말하기의 새것 판정(명세 22 §8). */
  'proactive',
  /** 남이 시작한 용건의 말하기·판정·요약. */
  'peer_incoming',
  /** 전화 대행의 통화 중 모델(통수로 센다). */
  'phone_call',
] as const;
export type FreeUsage = (typeof FREE_USAGE)[number];

/** 에너지를 사용자의 창에 더한다. */
export type UsageCharge = (units: number) => Promise<void>;

const usageContext = new AsyncLocalStorage<{ charge: UsageCharge | null }>();

/** [run] 안의 모델 호출을 [charge] 에 더한다. 안쪽에서 다시 정하면 안쪽 값이다. */
export const withUsageCharge = <T>(charge: UsageCharge, run: () => T): T => usageContext.run({ charge }, run);

/** [run] 안의 모델 호출은 깎지 않는다. */
export const withoutUsage = <T>(_reason: FreeUsage, run: () => T): T => usageContext.run({ charge: null }, run);

let unmetered: (purpose: string | null) => void = (purpose) => console.warn(JSON.stringify({ level: 'warn', event: 'model_call_unmetered', purpose }));

/** 문맥 없는 모델 호출을 받는 자리(시험이 실패로 바꾼다). 앞의 것을 돌려준다. */
export function onUnmeteredCall(handler: (purpose: string | null) => void): (purpose: string | null) => void {
  const before = unmetered;
  unmetered = handler;
  return before;
}

/** 지금 호출이 쓸 셈. 안 깎는 호출은 null. 흘려받는 호출은 끝이 문맥 밖이라 시작할 때 읽어 둔다. */
export function currentCharge(purpose: string | null): UsageCharge | null {
  const scope = usageContext.getStore();
  if (!scope) unmetered(purpose);
  return scope?.charge ?? null;
}
