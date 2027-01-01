// 브리핑이 한 시각에 몰려도 보내는 일의 양은 남은 수에 따라 늘지 않는다. 벽시계가 아니라 질의 수로 본다.
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, pickles, scheduleRuns, schedules, users, type DbHandle } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { briefingFeature } from '../../src/schedule/briefing.js';
import { createEnv, type Env } from '../helpers.js';

/** 이만큼 보낼 때마다 다음 정리가 돈다: 30초 정리가 밀린 것을 보내는 동안 다시 도는 모양을 시계 없이 만든다. */
const SENT_PER_SWEEP = 4;

let e: Env;
let counted: DbHandle;
let deps: FeatureDeps;
let queries = 0;
let sent = 0;
const sweeps: Promise<void>[] = [];
const clock = new Date();

beforeAll(async () => {
  e = await createEnv();
  counted = createDb(e.t.url, { max: 10 });
  counted.pool.on('connect', (client) => {
    const query = client.query.bind(client);
    client.query = ((...args: unknown[]) => {
      queries++;
      return (query as (...a: unknown[]) => unknown)(...args);
    }) as typeof client.query;
  });
  deps = {
    db: counted.db,
    redis: e.redis,
    now: () => clock,
    router: {} as never,
    connect: { personalDataProviders: [] } as never,
    queues: e.queues,
    push: {
      sendTaskDone: async () => {},
      sendPermissionRequest: async () => {},
      sendNotice: async () => {
        if (++sent % SENT_PER_SWEEP === 0) sweeps.push(briefingFeature.sweep!(deps));
      },
    },
  };
});
afterAll(async () => {
  await counted.close();
  await e.close();
});

/** 보낼 때가 1분 지난 브리핑 [n]건을 정리가 모두 보내기까지의, 한 건당 질의 수. */
async function queriesPerRun(n: number): Promise<number> {
  const deliverAt = new Date(clock.getTime() - 60_000);
  const us = await e.t.db.insert(users).values(Array.from({ length: n }, (_, i) => ({ name: `몰림${i}`, onboardingStep: 'done', briefingState: 'created' as const }))).returning({ id: users.id });
  await e.t.db.insert(pickles).values(us.map((u) => ({ userId: u.id, name: '피클이' })));
  const ss = await e.t.db
    .insert(schedules)
    .values(us.map((u) => ({ userId: u.id, kind: 'briefing' as const, madeBy: 'user' as const, title: '아침 브리핑', rule: { every: 'daily', time: '08:00' }, nextAt: new Date(clock.getTime() + 23 * 3_600_000) })))
    .returning({ id: schedules.id });
  const runs = await e.t.db.insert(scheduleRuns).values(ss.map((s) => ({ scheduleId: s.id, slot: deliverAt, status: 'delivering' as const, deliverAt, heartbeatAt: deliverAt }))).returning({ id: scheduleRuns.id });

  const before = queries;
  sent = 0;
  sweeps.push(briefingFeature.sweep!(deps));
  while (sweeps.length > 0) await sweeps.shift();
  const done = await e.t.db.select({ id: scheduleRuns.id }).from(scheduleRuns).where(and(inArray(scheduleRuns.id, runs.map((r) => r.id)), eq(scheduleRuns.status, 'succeeded')));
  expect(done).toHaveLength(n);
  expect(sent).toBe(n);
  return (queries - before) / n;
}

it('밀린 브리핑이 많아도 한 건을 보내는 질의 수는 같다', async () => {
  const few = await queriesPerRun(2 * SENT_PER_SWEEP);
  const many = await queriesPerRun(8 * SENT_PER_SWEEP);
  expect(many).toBeLessThan(few * 1.2);
});

it('카드가 쌓여 있어도 보낼 때 카드 표를 통째로 훑지 않는다', async () => {
  await e.t.db.execute(sql`insert into schedule_runs (schedule_id, slot, status) select s.id, now() - g * interval '1 day', 'succeeded' from (select id from schedules limit 1) s, generate_series(1, 5000) g`);
  await e.t.db.execute(sql`insert into cards (user_id, briefing_run_id, bundle_ref, state) select s.user_id, r.id, 'briefing-card@1', '{}' from schedule_runs r join schedules s on s.id = r.schedule_id where r.slot < now() - interval '12 hours'`);
  await e.t.db.execute(sql`analyze cards`);
  // `deliverBriefing` 이 실행마다 하는 조회.
  const plan = await e.t.db.execute(sql`explain select id from cards where briefing_run_id = ${crypto.randomUUID()} limit 1`);
  expect(plan.rows.map((r) => Object.values(r)[0]).join('\n')).not.toContain('Seq Scan');
});
