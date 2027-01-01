// 앱 안 통화의 시간(명세 21 §3): 최대 길이는 남은 사용량이고, 1분마다 셈을 더한다.
import { errorKind } from '@pickle/agent';
import type { Db } from '@pickle/db';
import { chargeUsage, ensureUsage, readUsage, readWindow } from '@pickle/events';
import type { UsageSettings } from '@pickle/protocol';
import type { Redis } from 'ioredis';
import type { Clock } from './conversation.js';

const MINUTE = 60_000;
/** 남은 사용량이 많아도 이보다 길어지지 않는다. */
export const CALL_MAX_MS = 120 * MINUTE;

export interface CallMeter {
  db: Db;
  redis: Redis;
  clock: Clock;
  now: () => Date;
  userId: string;
  settings: UsageSettings;
  /** 끊기 1분 전. */
  warn: () => void;
  /** 사용량이 다했다. */
  exhausted: () => void;
  /** 2시간이 됐다. */
  maxed: () => void;
}

/** 통화가 시작될 때 부른다. 돌려준 함수는 통화가 끝날 때 남은 시간을 셈에 더한다. */
export function meterCall(o: CallMeter): () => Promise<void> {
  const { db, redis, clock, userId, settings } = o;
  const perMinute = settings.callMinuteUnits;
  const startedAt = clock.now();
  let chargedUntil = startedAt;
  let warned = false;
  let done = false;
  let lane: Promise<void> = Promise.resolve();
  let stopTick = () => {};
  let stopWarn = () => {};
  let stopEnd = () => {};

  const cancel = () => {
    stopTick();
    stopWarn();
    stopEnd();
  };
  const run = (step: () => Promise<void>) => {
    lane = lane.then(async () => void (done || (await step()))).catch((e) => console.warn('[voice] 통화 시간 셈 실패', errorKind(e)));
  };

  const charge = async () => {
    // 1분 미만은 올린다. 미리 셈한 분 안에서는 더하지 않는다.
    const minutes = Math.max(0, Math.ceil((clock.now() - chargedUntil) / MINUTE));
    chargedUntil += minutes * MINUTE;
    if (minutes > 0) await chargeUsage(db, redis, userId, minutes * perMinute, o.now(), settings);
  };

  const warn = async (byUsage: boolean) => {
    if (warned) return;
    // 자동 사용이 켜진 티켓이 있으면 끊기지 않는다.
    if (byUsage) {
      const usage = await readUsage(db, userId, o.now(), settings);
      if (usage.auto && usage.tickets > 0) return;
    }
    warned = true;
    o.warn();
  };

  const plan = async () => {
    stopWarn();
    stopEnd();
    const usageLeft = perMinute > 0 ? (Math.max(0, settings.dailyUnits - (await readWindow(db, userId, o.now())).used) / perMinute) * MINUTE : Infinity;
    const capLeft = startedAt + CALL_MAX_MS - clock.now();
    const byUsage = usageLeft < capLeft;
    const left = Math.max(0, Math.min(usageLeft, capLeft));
    if (left > MINUTE) {
      warned = false;
      stopWarn = clock.after(left - MINUTE, () => run(() => warn(byUsage)));
    } else if (left > 0) await warn(byUsage);
    if (left === 0) await end(byUsage);
    else stopEnd = clock.after(left, () => run(() => end(byUsage)));
  };

  const end = async (byUsage: boolean) => {
    if (byUsage) {
      await charge();
      if (await ensureUsage(db, redis, userId, o.now(), settings)) return plan();
    }
    done = true;
    cancel();
    (byUsage ? o.exhausted : o.maxed)();
  };

  const tick = () => {
    stopTick = clock.after(MINUTE, () => {
      run(async () => {
        await charge();
        await plan();
      });
      tick();
    });
  };

  tick();
  run(plan);

  return async () => {
    cancel();
    await lane;
    done = true;
    cancel();
    await charge().catch((e) => console.warn('[voice] 통화 시간 셈 실패', errorKind(e)));
  };
}
