import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';

const query = readFileSync(new URL('../../../../deploy/check-task-engine.sql', import.meta.url), 'utf8');

describe('deploy/check-task-engine.sh 의 질의', () => {
  let t: TestDb;
  beforeAll(async () => {
    t = await createTestDb();
  });
  afterAll(async () => {
    await t.drop();
  });

  it('엔진별 상태 수와 §11 의 건수를 센다', async () => {
    const [user] = (await t.pool.query('insert into users default values returning id')).rows;
    const task = async (engine: string | null, status: string, errorCode: string | null = null, resume: string | null = null) =>
      (await t.pool.query('insert into tasks (user_id, engine, status, error_code, resume) values ($1, $2, $3, $4, $5) returning id', [user.id, engine, status, errorCode, resume])).rows[0].id as string;
    const card = (taskId: string, answeredBy: string) =>
      t.pool.query(
        `insert into permission_requests (user_id, task_id, call_id, emoji, title, rows, options, hold_until, status, answered_by, answered_at)
         values ($1, $2, 'c', 'e', 't', '[]', '[]', now(), 'answered', $3, now())`,
        [user.id, taskId, answeredBy],
      );

    const answered = await task('graph', 'succeeded');
    await card(answered, 'button');
    await card(answered, 'chat');
    await card(await task('graph', 'succeeded'), 'expired');
    await task('graph', 'succeeded');
    // 하지 못하고 닫은 것과 loop 작업은 「graph 로 끝난 작업」이 아니다.
    await card(await task('graph', 'succeeded', 'stalled'), 'button');
    await card(await task('loop', 'succeeded'), 'button');
    await task('graph', 'failed', 'error');
    await task('graph', 'failed', 'engine_mismatch');
    await task(null, 'failed', 'engine_unsupported');
    const kept = await task('graph', 'awaiting_permission');
    await t.pool.query(`insert into checkpoints (thread_id, checkpoint_id, checkpoint) values ($1, '1', '{}')`, [kept]);
    await task('graph', 'awaiting_permission', null, '{}');
    await task('graph', 'awaiting_permission');

    const rows = (await t.pool.query(query)).rows.map((r) => `${r.key} ${r.a} ${r.b} ${r.n}`);

    expect(rows).toEqual([
      'card - - 1',
      'done - - 3',
      'engine graph awaiting_permission 3',
      'engine graph failed 2',
      'engine graph succeeded 4',
      'engine loop succeeded 1',
      'engine none failed 1',
      'engine_fail engine_mismatch - 1',
      'engine_fail engine_unsupported - 1',
      'fail engine_mismatch - 1',
      'fail error - 1',
      'no_checkpoint - - 1',
    ]);
  });
});
