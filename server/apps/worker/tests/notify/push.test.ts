import { generateKeyPairSync } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { devices, liveActivities, users } from '@pickle/db';
import { createPush, dataOf, FcmPush, IosSocketPush, noopPush, oneLine, parseServiceAccount, permissionDataOf, type PermissionPush, type PushSender, type TaskDonePush } from '@pickle/core/notify/push.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

describe('순수', () => {
  it('결과 한 줄: 첫 줄만, 길면 자른다', () => {
    expect(oneLine('첫 줄\n둘째 줄')).toBe('첫 줄');
    expect(oneLine('## **주문**했어요 · `A-1` [가게](http://x.test) *꼭* 확인 (3*4, file_name)')).toBe('주문했어요 · A-1 가게 꼭 확인 (3*4, file_name)');
    expect(oneLine('---\n- **컵** 1개')).toBe('컵 1개');
    expect(oneLine('가'.repeat(100), 10)).toBe(`${'가'.repeat(9)}…`);
  });
  it('데이터 메시지 값은 모두 문자열이고 채팅 이동 정보를 담는다', () => {
    const d = dataOf({ userId: 'u', taskId: 't', cardId: 'c', title: '제목', ok: false, summary: 's' });
    expect(d).toEqual({ type: 'task_done', taskId: 't', cardId: 'c', title: '제목', status: 'failed', summary: 's' });
  });
  it('허락 요청 데이터는 요청·작업·카드·제목이고 값은 모두 문자열', () => {
    expect(permissionDataOf({ userId: 'u', requestId: 'r', taskId: 't', cardId: 'c', title: '주문할까요?' })).toEqual({ type: 'permission_request', requestId: 'r', taskId: 't', cardId: 'c', title: '주문할까요?' });
  });
  it('서비스 계정이 없거나 깨졌으면 null, env 가 없으면 아무것도 안 하는 발송기', () => {
    expect(parseServiceAccount(undefined)).toBeNull();
    expect(parseServiceAccount('')).toBeNull();
    expect(parseServiceAccount('{깨짐')).toBeNull();
    expect(createPush(null as never, {})).toBe(noopPush);
  });
});

describe('WebSocket 알림', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());

  it('서비스 계정이 없으면 사용자 채널에 FCM 과 같은 데이터를 보내고, 작업 끝 알림을 끈 사용자에게는 보내지 않는다', async () => {
    const userId = await newSettingUser(e);
    const sent: Array<[string, { type: string; id?: number; payload: { data: Record<string, string> } }]> = [];
    const redis = { publish: async (channel: string, raw: string) => sent.push([channel, JSON.parse(raw)]) } as never;
    const push = createPush(e.t.db, {}, redis);
    const p: TaskDonePush = { userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' };
    await push.sendTaskDone(p);
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toBe(`pickle:events:${userId}`);
    expect(sent[0]![1]).toMatchObject({ type: 'push', payload: { data: dataOf(p) } });
    expect(sent[0]![1].id).toBeUndefined();
    await e.t.db.update(users).set({ notifyTaskDone: false }).where(eq(users.id, userId));
    await push.sendTaskDone(p);
    expect(sent).toHaveLength(1);
  });

  it('대화 알림을 끄면 작업 끝은 보내지 않고 허락 카드는 보낸다', async () => {
    const userId = await newSettingUser(e);
    const sent: Array<{ payload: { data: { type: string } } }> = [];
    const redis = { publish: async (_: string, raw: string) => sent.push(JSON.parse(raw)) } as never;
    const push = createPush(e.t.db, {}, redis);
    const both = async () => {
      sent.length = 0;
      await push.sendTaskDone({ userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' });
      await push.sendPermissionRequest({ userId, requestId: 'r', taskId: 't', cardId: 'c', title: '할까요?' });
      return sent.map((m) => m.payload.data.type);
    };
    expect(await both()).toEqual(['task_done', 'permission_request']);
    await e.t.db.update(users).set({ notifyChat: false }).where(eq(users.id, userId));
    expect(await both()).toEqual(['permission_request']);
  });

  it('「모든 알림」을 끄면 어느 것도 보내지 않고, 진행 중 알림을 지우는 것만 보낸다', async () => {
    const userId = await newSettingUser(e);
    const sent: Array<{ payload: { data: { type: string; ended?: string } } }> = [];
    const redis = { publish: async (_: string, raw: string) => sent.push(JSON.parse(raw)) } as never;
    const push = createPush(e.t.db, {}, redis);
    await e.t.db.update(users).set({ notifyAll: false }).where(eq(users.id, userId));
    await push.sendTaskDone({ userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' });
    await push.sendPermissionRequest({ userId, requestId: 'r', taskId: 't', cardId: 'c', title: '할까요?' });
    await push.sendPeer!({ userId, errandId: 'e', cardId: '', kind: 'result', title: '제목', body: '본문' });
    await push.sendNotice!(userId, { type: 'briefing', title: '브리핑' });
    expect(sent).toHaveLength(0);
    await push.sendNotice!(userId, { type: 'phone_live', phoneCallId: 'p', title: '통화', ended: '1' });
    expect(sent.map((m) => m.payload.data.ended)).toEqual(['1']);
  });
});

describe('FCM 발송(가짜 fetch)', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const account = { project_id: 'proj', client_email: 'sa@proj.iam', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
  const p = (userId: string): TaskDonePush => ({ userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' });

  it('토큰 있는 기기마다 한 번 보내고, 등록이 풀린 토큰(404)은 지운다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values([{ userId, fcmToken: 'good' }, { userId, fcmToken: 'dead' }, { userId }]);
    const calls: Array<{ url: string; body: { message: { token: string; data: unknown } } }> = [];
    const fetchFn = (async (url: string, init: { body: string }) => {
      if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      const body = JSON.parse(init.body);
      calls.push({ url: String(url), body });
      return new Response('{}', { status: body.message.token === 'dead' ? 404 : 200 });
    }) as unknown as typeof fetch;
    await new FcmPush({ db: e.t.db, account, fetchFn }).sendTaskDone(p(userId));
    expect(calls.map((c) => c.body.message.token).sort()).toEqual(['dead', 'good']);
    expect(calls[0]!.url).toBe('https://fcm.googleapis.com/v1/projects/proj/messages:send');
    expect(calls[0]!.body.message.data).toMatchObject({ type: 'task_done', cardId: 'c' });
    const left = await e.t.db.select({ t: devices.fcmToken }).from(devices).where(eq(devices.userId, userId));
    expect(left.map((r) => r.t).filter(Boolean)).toEqual(['good']);
  });

  it('시한이 있는 알림만 `android.ttl` 을 싣고, 데이터에는 넣지 않는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, fcmToken: `ttl-${userId}` });
    const sent: Array<{ data: object; android: object }> = [];
    const fetchFn = (async (url: string, init: { body: string }) => {
      if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      sent.push(JSON.parse(init.body).message);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const push = new FcmPush({ db: e.t.db, account, fetchFn });
    await push.sendNotice(userId, { type: 'phone', phoneCallId: 'x', title: '연습 전화' }, { ttlMs: 60_000 });
    await push.sendNotice(userId, { type: 'phone', phoneCallId: 'x', title: '연습 전화' });
    await push.sendPermissionRequest({ userId, requestId: 'r', taskId: 't', cardId: 'c', title: '제목', ttlMs: 119_900 });
    await push.sendTaskDone(p(userId));
    expect(sent.map((m) => m.android)).toEqual([{ priority: 'HIGH', ttl: '60s' }, { priority: 'HIGH' }, { priority: 'HIGH', ttl: '119s' }, { priority: 'HIGH' }]);
    expect(sent.filter((m) => 'ttlMs' in m.data)).toEqual([]);
  });

  it('작업 끝을 끈 사용자에게는 작업 끝만 안 보내고, 다시 켜면 다음 것부터 보낸다. 허락 요청은 거르지 않는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, fcmToken: `t-${userId}` });
    const types: string[] = [];
    const fetchFn = (async (url: string, init: { body: string }) => {
      if (String(url).includes('oauth2')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      types.push(JSON.parse(init.body).message.data.type);
      return new Response('{}');
    }) as unknown as typeof fetch;
    const push = new FcmPush({ db: e.t.db, account, fetchFn });
    const set = (on: boolean) => e.t.db.update(users).set({ notifyTaskDone: on }).where(eq(users.id, userId));
    await set(false);
    await push.sendTaskDone(p(userId));
    await push.sendPermissionRequest({ userId, requestId: 'r', taskId: 't', cardId: 'c', title: '제목' });
    expect(types).toEqual(['permission_request']);
    await set(true);
    await push.sendTaskDone(p(userId));
    expect(types).toEqual(['permission_request', 'task_done']);
  });

  it('보내다 던져도 밖으로 안 던진다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, fcmToken: 'x' });
    const fetchFn = (async () => { throw new Error('망'); }) as unknown as typeof fetch;
    await expect(new FcmPush({ db: e.t.db, account, fetchFn, sleep: async () => {} }).sendTaskDone(p(userId))).resolves.toBeUndefined();
  });

  it('연결 실패·5xx 는 다시 보내 알림이 사라지지 않는다(#269)', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, fcmToken: `r-${userId}` });
    let token = 0;
    let send = 0;
    const waited: number[] = [];
    const fetchFn = (async (url: string) => {
      if (String(url).includes('oauth2')) {
        if ((token += 1) === 1) throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
        return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }));
      }
      return new Response('{}', { status: (send += 1) === 1 ? 503 : 200 });
    }) as unknown as typeof fetch;
    await new FcmPush({ db: e.t.db, account, fetchFn, sleep: async (ms) => void waited.push(ms) }).sendTaskDone(p(userId));
    expect([token, send]).toEqual([2, 2]);
    expect(waited).toEqual([500, 500]);
  });
});

describe('작업 끝에 발송기가 정확히 한 번', () => {
  let e: Env;
  const computer = new FakeComputer();
  let handler: (n: number) => unknown = () => textReply('기본');
  const scripted = scriptedRouter((_p, n) => handler(n));
  const sent: TaskDonePush[] = [];
  const asked: PermissionPush[] = [];
  const push: PushSender = { sendTaskDone: async (x) => void sent.push(x), sendPermissionRequest: async (x) => void asked.push(x) };
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());
  const run = (taskId: string) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, push }, taskId);
  const ready = async () => {
    const id = await newSettingUser(e, '지은');
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, id));
    return id;
  };

  it('성공', async () => {
    const userId = await ready();
    const { taskId, cardId } = await seedTask(e, userId);
    handler = () => textReply('식당 세 곳을 찾았어요.\n자세한 건 아래에.');
    sent.length = 0;
    await run(taskId);
    expect(sent).toEqual([{ userId, taskId, cardId, title: '맛집 조사', ok: true, summary: '식당 세 곳을 찾았어요.' }]);
  });

  it('실패', async () => {
    const userId = await ready();
    const { taskId, cardId } = await seedTask(e, userId);
    computer.openError = new Error('열 수 없음');
    sent.length = 0;
    await run(taskId);
    computer.openError = null;
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ userId, taskId, cardId, ok: false });
  });

  it('이미 끝난 작업을 다시 돌려도 더 보내지 않는다', async () => {
    const userId = await ready();
    const { taskId } = await seedTask(e, userId);
    handler = () => textReply('끝');
    sent.length = 0;
    await run(taskId);
    await run(taskId);
    expect(sent).toHaveLength(1);
  });
});

describe('아이폰 푸시와 잠금 화면 현황', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());

  const account = { project_id: 'p', client_email: 'x@p', private_key: generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey };

  async function sender() {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values([
      { userId, fcmToken: `a-${userId}`, taskProgress: true },
      { userId, fcmToken: `i-${userId}`, platform: 'ios' },
    ]);
    const [phone] = await e.t.db.select({ id: devices.id }).from(devices).where(eq(devices.fcmToken, `i-${userId}`));
    const sent: Array<{ token: string; data?: Record<string, string>; android?: unknown; apns?: Record<string, never> & { live_activity_token?: string; headers: Record<string, string>; payload: { aps: Record<string, unknown> } } }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
      sent.push(JSON.parse(String(init.body)).message);
      return new Response('{}');
    }) as typeof fetch;
    return { userId, deviceId: phone!.id, sent, push: new FcmPush({ db: e.t.db, account, fetchFn, now: () => 1_000_000 }) };
  }

  it('아이폰에는 고정 문구 알림에 데이터를 얹고 안드로이드에는 데이터만 보낸다', async () => {
    const { userId, sent, push } = await sender();
    await push.sendPermissionRequest({ userId, requestId: 'r', taskId: 't', cardId: 'c', title: '주문할까요?', ttlMs: 60_000 });
    const ios = sent.find((m) => m.token.startsWith('i-'))!;
    expect(ios.android).toBeUndefined();
    expect(ios.data).toMatchObject({ type: 'permission_request', title: '주문할까요?' });
    expect(ios.apns!.headers).toEqual({ 'apns-priority': '10', 'apns-collapse-id': 'r', 'apns-expiration': '1060' });
    expect(ios.apns!.payload.aps).toEqual({ alert: { 'loc-key': 'push_new' }, 'mutable-content': 1, sound: 'default' });
    expect(sent.find((m) => m.token.startsWith('a-'))!.apns).toBeUndefined();
  });

  it('작업 진행은 알림 대신 등록한 잠금 화면 현황을 고치고, 끝나면 토큰을 지운다', async () => {
    const { userId, deviceId, sent, push } = await sender();
    await e.t.db.insert(liveActivities).values({ deviceId, userId, key: 't', token: 'ab' });
    const data = { type: 'task_progress' as const, userId, taskId: 't', cardId: 'c', seq: '1', state: 'running' as const, title: '제목', body: '하는 중' };
    await push.progress({ ...data, segments: '50,50', done: '1' }, { priority: 'NORMAL' });
    expect(sent.map((m) => m.token.slice(0, 2)).sort()).toEqual(['a-', 'i-']);
    expect(sent.find((m) => m.token.startsWith('i-'))!.apns).toMatchObject({ live_activity_token: 'ab', payload: { aps: { event: 'update', 'content-state': { state: 'running', title: '제목', body: '하는 중', segments: [50, 50], done: 1 } } } });
    await push.progress({ ...data, seq: '2', state: 'done', ended: '1' }, { priority: 'NORMAL' });
    expect(sent.filter((m) => m.apns).at(-1)!.apns!.payload.aps.event).toBe('end');
    expect(await e.t.db.select().from(liveActivities).where(eq(liveActivities.userId, userId))).toEqual([]);
  });

  it('토큰 없는 아이폰 빌드를 쓰는 사람에게는 WebSocket 으로도 알린다', async () => {
    const userId = await newSettingUser(e);
    const published: string[] = [];
    const redis = { publish: async (_: string, raw: string) => published.push(raw) } as never;
    const push = new IosSocketPush(e.t.db, redis);
    await push.sendTaskDone({ userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' });
    expect(published).toHaveLength(0);
    await e.t.db.insert(devices).values({ userId, platform: 'ios' });
    await push.sendTaskDone({ userId, taskId: 't', cardId: 'c', title: '제목', ok: true, summary: '끝' });
    expect(published).toHaveLength(1);
  });

  it('「작업 진행」을 끄면 이미 띄운 작업의 갱신은 보내지 않고 끝만 보낸다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, platform: 'ios' });
    const published: string[] = [];
    const redis = { publish: async (_: string, raw: string) => published.push(raw) } as never;
    const push = new IosSocketPush(e.t.db, redis);
    const data = { type: 'task_progress' as const, userId, taskId: 't', cardId: 'c', seq: '1', state: 'running' as const, title: '제목', body: '' };
    await e.t.db.update(users).set({ notifyProgress: false }).where(eq(users.id, userId));
    expect(await push.progress(data, { priority: 'NORMAL' })).toBe(false);
    expect(published).toHaveLength(0);
    expect(await push.progress({ ...data, seq: '2', state: 'done', ended: '1' }, { priority: 'NORMAL' })).toBe(true);
    expect(published).toHaveLength(1);
  });

  it('통화 진행은 토큰 있는 아이폰에도 WebSocket 으로 보내 현황을 만들게 한다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.insert(devices).values({ userId, platform: 'ios', fcmToken: `i-${userId}` });
    const published: string[] = [];
    const redis = { publish: async (_: string, raw: string) => published.push(raw) } as never;
    const push = new IosSocketPush(e.t.db, redis);
    await push.sendNotice(userId, { type: 'phone_live', phoneCallId: 'p', title: '통화' });
    expect(published).toHaveLength(1);
  });

  it('끝난 현황의 토큰이 거절되면 현황만 지우고 기기의 푸시 토큰은 둔다', async () => {
    const userId = await newSettingUser(e);
    const [phone] = await e.t.db.insert(devices).values({ userId, platform: 'ios', fcmToken: `i-${userId}` }).returning();
    await e.t.db.insert(liveActivities).values({ deviceId: phone!.id, userId, key: 't', token: 'ab' });
    const fetchFn = (async (url: string) => (url.includes('oauth2') ? new Response(JSON.stringify({ access_token: 't', expires_in: 3600 })) : new Response('{}', { status: 404 }))) as typeof fetch;
    const push = new FcmPush({ db: e.t.db, account, fetchFn });
    await push.progress({ type: 'task_progress', userId, taskId: 't', cardId: 'c', seq: '1', state: 'running', title: '제목', body: '' }, { priority: 'NORMAL' });
    expect(await e.t.db.select().from(liveActivities).where(eq(liveActivities.userId, userId))).toEqual([]);
    expect((await e.t.db.select().from(devices).where(eq(devices.userId, userId)))[0]!.fcmToken).toBe(`i-${userId}`);
  });
});
