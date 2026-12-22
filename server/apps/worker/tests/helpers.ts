import { randomBytes } from 'node:crypto';
import { Redis } from 'ioredis';
import { pickles, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { Subscriber, type Envelope } from '@pickle/events';
import { createQueues, type Queues } from '@pickle/queues';

export interface Env {
  t: TestDb;
  redis: Redis;
  prefix: string;
  queues: Queues;
  subscriber: Subscriber;
  close(): Promise<void>;
}

/** 시험 파일마다 새 DB·BullMQ 접두사를 쓴다(다른 시험·다른 패키지와 안 섞인다). */
export async function createEnv(): Promise<Env> {
  const t = await createTestDb();
  const redis = new Redis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379', { maxRetriesPerRequest: null });
  const prefix = `t${randomBytes(4).toString('hex')}`;
  const queues = createQueues(redis, { prefix });
  const subscriber = new Subscriber(redis.duplicate());
  return {
    t,
    redis,
    prefix,
    queues,
    subscriber,
    async close() {
      await queues.close();
      await subscriber.close();
      redis.disconnect();
      await t.drop();
    },
  };
}

/** 세팅 단계에 있는 사용자와 그 피클. */
export async function newSettingUser(e: Env, name = '지은'): Promise<string> {
  const [u] = await e.t.db.insert(users).values({ name, onboardingStep: 'setting' }).returning({ id: users.id });
  await e.t.db.insert(pickles).values({ userId: u!.id, name: '피클이' });
  return u!.id;
}

/** 사용자의 이벤트를 모으고, 조건에 맞는 것이 올 때까지 사건으로 기다린다. */
export async function collectEvents(e: Env, userId: string) {
  const got: Envelope[] = [];
  let waiters: Array<() => void> = [];
  await e.subscriber.subscribe(userId, (env) => {
    got.push(env);
    const w = waiters;
    waiters = [];
    for (const f of w) f();
  });
  return {
    got,
    async until<T>(check: () => T | undefined | false): Promise<T> {
      for (;;) {
        const v = check();
        if (v) return v;
        await new Promise<void>((r) => waiters.push(r));
      }
    },
  };
}

/** 호출 맨 끝의 「[지금]」 줄을 뗀 모델 입력. 시각이 관심이 아닌 시험이 마지막 사용자 말을 그대로 본다. */
export const withoutNow = <T extends { role: string; content: unknown }>(prompt: T[]): T[] => (JSON.stringify(prompt.at(-1)?.content).includes('[지금] ') ? prompt.slice(0, -1) : prompt);
