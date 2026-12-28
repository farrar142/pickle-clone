// 스테이징의 리뷰용: 계정이 스스로 켠 「진짜 모델」. api 가 적고 api·worker·voice 가 읽는다.
import type { Redis } from 'ioredis';
import { subscriberConnection } from './bus.js';

export type StagingModel = 'haiku' | 'sonnet';
export const STAGING_MODEL_HOURS = 4;
export const STAGING_DAILY_CALLS = 1500;

const KEY = 'staging-model';
const CHANNEL = 'staging-model:changed';

export interface StagingModels {
  /** 다리 주소와 내부 토큰이 있다. */
  bridge: boolean;
  choice(userId: string): StagingModel | undefined;
  /** 이 계정이 켜 둔 것과 꺼지는 시각. */
  current(userId: string): { model: StagingModel; until: number } | undefined;
  set(userId: string, model: StagingModel | null): Promise<void>;
  countCall(): Promise<boolean>;
  close(): Promise<void>;
}

/** 시험용 경로(`/__dev/*`)를 여는 배포이고 연습용 모델을 쓰는 곳(스테이징)에서만 만든다. 운영은 null 이라 경로도 판정도 없다. */
export async function openStagingModels(env: Record<string, string | undefined>, redis: Redis, now: () => number = Date.now): Promise<StagingModels | null> {
  if (env.DEV_CLOCK_ALLOW !== '1' || env.DEV_LLM_ALLOW !== '1') return null;
  const cap = /^\d+$/.test(env.STAGING_REAL_MODEL_DAILY_CALLS ?? '') ? Number(env.STAGING_REAL_MODEL_DAILY_CALLS) : STAGING_DAILY_CALLS;
  const on = new Map<string, { model: StagingModel; until: number }>();
  const apply = (userId: string, value: string) => {
    const [model, until] = value.split(':');
    if (model === 'haiku' || model === 'sonnet') on.set(userId, { model, until: Number(until) });
    else on.delete(userId);
  };
  const load = async () => {
    const all = await redis.hgetall(KEY);
    on.clear();
    for (const [userId, value] of Object.entries(all)) apply(userId, value);
  };
  const sub = subscriberConnection(redis);
  sub.on('message', (_channel: string, message: string) => {
    const [userId, value] = message.split(' ');
    apply(userId!, value ?? '');
  });
  await sub.subscribe(CHANNEL);
  await load();
  // 끊겼다가 붙으면 그 사이의 알림을 놓쳤을 수 있다.
  sub.on('ready', () => void load().catch(() => {}));
  const current = (userId: string) => {
    const found = on.get(userId);
    return found && found.until > now() ? found : undefined;
  };
  return {
    bridge: Boolean(env.MODEL_BRIDGE_URL?.trim() && env.MODEL_BRIDGE_TOKEN?.trim()),
    choice: (userId) => current(userId)?.model,
    current,
    set: async (userId, model) => {
      const value = model ? `${model}:${now() + STAGING_MODEL_HOURS * 3_600_000}` : '';
      const tx = redis.multi();
      if (model) tx.hset(KEY, userId, value).expire(KEY, STAGING_MODEL_HOURS * 3600);
      else tx.hdel(KEY, userId);
      await tx.publish(CHANNEL, `${userId} ${value}`).exec();
      apply(userId, value);
    },
    countCall: async () => {
      const key = `${KEY}:calls:${new Date(now()).toISOString().slice(0, 10)}`;
      const results = await redis.multi().incr(key).expire(key, 2 * 86_400).exec();
      return Number(results?.[0]?.[1]) <= cap;
    },
    close: async () => void sub.disconnect(),
  };
}
