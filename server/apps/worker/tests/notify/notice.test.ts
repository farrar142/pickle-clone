import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { contacts, friendRequests, users, vaultKeys } from '@pickle/db';
import { transferKey, transferTakenKey } from '@pickle/events';
import { startNoticeMailWorker } from '@pickle/queues';
import { runNoticeJob, sweepBirthdays } from '../../src/notify/notice.js';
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

it('친구 알림은 스위치를 보고, 아직 기다리는 요청과 남아 있는 연락처만 알린다', async () => {
  const [me, peer] = [await newSettingUser(e), await newSettingUser(e)];
  await e.t.db.update(users).set({ name: '민수' }).where(eq(users.id, peer));
  const sentTo: unknown[] = [];
  const run = (what: 'request' | 'accept') =>
    runNoticeJob(
      { db: e.t.db, redis: e.redis, push: { ...push(), sendNotice: async (_to: string, data: unknown) => void sentTo.push(data) } },
      { kind: 'friend', what, userId: me, peerId: peer },
    );
  await run('request');
  await run('accept');
  expect(sentTo).toEqual([]);
  await e.t.db.insert(friendRequests).values({ fromUserId: peer, toUserId: me });
  await e.t.db.insert(contacts).values({ userId: peer, peerUserId: me, alias: '지은' });
  await run('request');
  await e.t.db.insert(contacts).values({ userId: me, peerUserId: peer, alias: '단짝' });
  await run('accept');
  expect(sentTo).toEqual([
    { type: 'friend_request', title: '민수 님이 친구가 되고 싶어 해요' },
    { type: 'friend_accept', title: '단짝 님이 친구 요청을 수락했어요' },
  ]);
  await e.t.db.update(users).set({ notifyFriendAccept: false }).where(eq(users.id, me));
  await run('accept');
  expect(sentTo).toHaveLength(2);
});

it('친구 생일은 그날 그 시간대의 아침부터 한 번만 알린다', async () => {
  const [me, peer] = [await newSettingUser(e), await newSettingUser(e)];
  await e.t.db.update(users).set({ timezone: 'Asia/Seoul' }).where(eq(users.id, me));
  await e.t.db.update(users).set({ birthDate: '1990-03-14' }).where(eq(users.id, peer));
  await e.t.db.insert(contacts).values([{ userId: me, peerUserId: peer, alias: '단짝' }, { userId: peer, peerUserId: me, alias: '지은' }]);
  const got: unknown[] = [];
  const o = { db: e.t.db, redis: e.redis, push: { ...push(), sendNotice: async (to: string, data: unknown) => void (to === me && got.push(data)) } };
  // 서울 3월 14일 8시, 9시, 10시.
  await sweepBirthdays(o, new Date('2027-03-13T23:00:00Z'));
  expect(got).toEqual([]);
  await sweepBirthdays(o, new Date('2027-03-14T00:00:00Z'));
  await sweepBirthdays(o, new Date('2027-03-14T01:00:00Z'));
  expect(got).toEqual([{ type: 'friend_birthday', title: '오늘은 단짝 님의 생일이에요' }]);
  // 그 사람 알림을 끄면 다음 해에는 보내지 않는다.
  await e.t.db.update(contacts).set({ muted: true }).where(and(eq(contacts.userId, me), eq(contacts.peerUserId, peer)));
  await sweepBirthdays(o, new Date('2028-03-14T00:00:00Z'));
  expect(got).toHaveLength(1);
  // 2월 29일생은 평년에는 2월 28일에 알린다.
  await e.t.db.update(contacts).set({ muted: false }).where(and(eq(contacts.userId, me), eq(contacts.peerUserId, peer)));
  await e.t.db.update(users).set({ birthDate: '1992-02-29' }).where(eq(users.id, peer));
  await sweepBirthdays(o, new Date('2029-02-28T00:00:00Z'));
  expect(got).toHaveLength(2);
});

it('한 사람의 실패나 모르는 시간대 이름이 다른 사람의 생일 알림을 막지 않는다', async () => {
  const [a, b, peer] = [await newSettingUser(e), await newSettingUser(e), await newSettingUser(e)];
  await e.t.db.update(users).set({ timezone: 'Mars/Olympus' }).where(eq(users.id, a));
  await e.t.db.update(users).set({ birthDate: '1990-07-07' }).where(eq(users.id, peer));
  for (const me of [a, b]) await e.t.db.insert(contacts).values([{ userId: me, peerUserId: peer, alias: '단짝' }, { userId: peer, peerUserId: me, alias: '지은' }]);
  const got: string[] = [];
  let broken = true;
  // 먼저 받는 사람의 푸시가 한 번 실패한다.
  const send = async (to: string): Promise<void> => {
    if (broken && (to === a || to === b)) {
      broken = false;
      throw new Error('push_down');
    }
    got.push(to);
  };
  const o = { db: e.t.db, redis: e.redis, push: { ...push(), sendNotice: send } };
  const now = new Date('2031-07-07T03:00:00Z');
  await expect(sweepBirthdays(o, now)).rejects.toThrow('push_down');
  expect(got.filter((to) => to === a || to === b)).toHaveLength(1);
  await sweepBirthdays(o, now);
  expect(got.filter((to) => to === a || to === b).sort()).toEqual([a, b].sort());
});
