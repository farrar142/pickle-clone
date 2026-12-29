import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { vaultKeys } from '@pickle/db';
import { transferKey, transferTakenKey } from '@pickle/events';
import { startNoticeMailWorker } from '@pickle/queues';
import { runNoticeJob } from '../../src/notify/notice.js';
import { startWorkers, type Workers } from '../../src/workers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let workers: Workers;
let userId: string;
const pushed: unknown[] = [];
let sent: () => void;
beforeAll(async () => {
  e = await createEnv();
  userId = await newSettingUser(e);
  await e.t.db.insert(vaultKeys).values({ userId, keyId: 'k1', signPk: 's', logPk: 'l', createdAt: new Date() });
  workers = startWorkers({
    db: e.t.db,
    redis: e.redis,
    prefix: e.prefix,
    push: { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (to, data) => (pushed.push({ to, ...data }), sent?.()) },
  });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const takenAt = Date.parse('2026-12-28T00:00:00Z');
const row = async () => (await e.t.db.select().from(vaultKeys).where(eq(vaultKeys.userId, userId)))[0]!;
const push = () => ({ sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (to: string) => void pushed.push(to) });

it('아직 꺼내지 않았으면 다시 하고, 꺼내지 않고 끝났으면 보내지 않는다', async () => {
  const requestId = randomUUID();
  const run = () => runNoticeJob({ db: e.t.db, redis: e.redis, push: push() }, { kind: 'push', userId, requestId });
  await e.redis.set(transferKey(userId), JSON.stringify({ id: requestId }), 'EX', 60);
  await expect(run()).rejects.toThrow('transfer_pending');
  await e.redis.del(transferKey(userId));
  await run();
  expect(pushed).toEqual([]);
});

it('꺼냈으면 푸시와 금고 줄을 따로 처리하고, 같은 jobId 는 한 번만 보낸다', async () => {
  const requestId = randomUUID();
  await e.redis.set(transferTakenKey(requestId), String(takenAt), 'EX', 60);
  // 금고 줄이 실패해도(NUL 은 DB 가 받지 않는다) 푸시는 간다.
  await expect(runNoticeJob({ db: e.t.db, redis: e.redis }, { kind: 'record', userId, requestId, keyId: 'k1', model: 'x\u0000' })).rejects.toThrow();
  const first = new Promise<void>((r) => (sent = r));
  const add = () => e.queues.notice.add('push', { kind: 'push', userId, requestId }, { jobId: `push-${requestId}` });
  await add();
  await first;
  await add();
  // 뒤에 넣은 job 이 끝나면 그 앞의 것도 처리된 것이다(한 번에 하나, 차례대로).
  const next = randomUUID();
  await e.redis.set(transferTakenKey(next), String(takenAt), 'EX', 60);
  const second = new Promise<void>((r) => (sent = r));
  await e.queues.notice.add('push', { kind: 'push', userId, requestId: next }, { jobId: `push-${next}` });
  await second;
  expect(pushed).toEqual([1, 2].map(() => ({ to: userId, type: 'vault_transfer', title: '새 기기가 보관함 키를 가져갔어요' })));

  const record = (model: string) => runNoticeJob({ db: e.t.db, redis: e.redis }, { kind: 'record', userId, requestId, keyId: 'k1', model });
  await record('iPhone 15');
  expect(await row()).toMatchObject({ takenByModel: 'iPhone 15', takenAt: new Date(takenAt) });
});

it('api 의 알림 메일 큐를 처리한다', async () => {
  let got!: (job: unknown) => void;
  const handled = new Promise((r) => (got = r));
  const consumer = startNoticeMailWorker(e.redis, async (job) => got(job), { prefix: e.prefix });
  await e.queues.noticeMail.add('mail', { userId, requestId: 'r' });
  expect(await handled).toEqual({ userId, requestId: 'r' });
  await consumer.close();
});
