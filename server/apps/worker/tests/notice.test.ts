import { afterAll, expect, it } from 'vitest';
import { startWorkers, type Workers } from '../src/workers.js';
import { createEnv, type Env } from './helpers.js';

let e: Env;
let workers: Workers;
afterAll(async () => {
  await workers.close();
  await e.close();
});

it('보관함 키를 가져갔다는 알림 job 을 계정의 기기로 보낸다', async () => {
  e = await createEnv();
  let sent!: (value: unknown) => void;
  const pushed = new Promise((resolve) => (sent = resolve));
  workers = startWorkers({
    db: e.t.db,
    redis: e.redis,
    prefix: e.prefix,
    push: { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId, data) => sent({ userId, ...data }) },
  });
  await e.queues.notice.add('vault_transfer', { kind: 'vault_transfer', userId: 'user-1' });
  expect(await pushed).toEqual({ userId: 'user-1', type: 'vault_transfer', title: '새 기기가 보관함 키를 가져갔어요' });
});
