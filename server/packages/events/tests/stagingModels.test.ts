import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/bus.js';
import { openStagingModels, STAGING_MODEL_HOURS, type StagingModels } from '../src/stagingModels.js';

const redis = createRedis(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
const opened: StagingModels[] = [];
afterAll(async () => {
  await Promise.all(opened.map((s) => s.close()));
  redis.disconnect();
});

const STAGING = { DEV_CLOCK_ALLOW: '1', DEV_LLM_ALLOW: '1' };
const open = async (env: Record<string, string> = {}, now?: () => number) => {
  const made = (await openStagingModels({ ...STAGING, ...env }, redis, now))!;
  opened.push(made);
  return made;
};

describe('스테이징의 진짜 모델 선택', () => {
  it('시험용 경로와 연습용 모델이 둘 다 열린 배포에서만 만든다(운영은 null)', async () => {
    for (const env of [{}, { DEV_CLOCK_ALLOW: '1' }, { DEV_LLM_ALLOW: '1' }]) expect(await openStagingModels(env, redis)).toBeNull();
  });

  it('다른 프로세스에 바로 알려지고, 시간이 지나면 저절로 꺼진다', async () => {
    let time = Date.now();
    const api = await open();
    const worker = await open({}, () => time);
    const userId = randomUUID();
    const heard = new Promise<void>((resolve) => {
      const sub = redis.duplicate();
      void sub.subscribe('staging-model:changed').then(async () => {
        await api.set(userId, 'sonnet');
      });
      sub.on('message', () => {
        sub.disconnect();
        setImmediate(resolve);
      });
    });
    await heard;
    await expect.poll(() => worker.choice(userId), { interval: 5 }).toBe('sonnet');
    // 나중에 뜬 프로세스도 읽는다.
    expect((await open()).choice(userId)).toBe('sonnet');
    time += STAGING_MODEL_HOURS * 3_600_000 + 1_000;
    expect(worker.choice(userId)).toBeUndefined();
    await api.set(userId, null);
    expect((await open()).choice(userId)).toBeUndefined();
  });

  it('하루 부르는 수의 위를 넘으면 false, 날이 바뀌면 다시 센다', async () => {
    // 다른 실행과 겹치지 않는 날짜.
    let time = Date.UTC(3000, 0, 1) + Math.floor(Math.random() * 100_000) * 86_400_000;
    const s = await open({ STAGING_REAL_MODEL_DAILY_CALLS: '2' }, () => time);
    expect([await s.countCall(), await s.countCall(), await s.countCall()]).toEqual([true, true, false]);
    time += 86_400_000;
    expect(await s.countCall()).toBe(true);
  });
});
