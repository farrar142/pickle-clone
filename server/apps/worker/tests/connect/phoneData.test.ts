// 휴대폰 데이터와 알람(명세 21 §16.31). 휴대폰은 `device.request` 를 듣고 답하는 가짜다.
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { artifacts, calendarDevices, cards, devices, messages, pendingActions, phoneDataDevices, sessions, phoneShares } from '@pickle/db';
import { answerDeviceRequest, disablePhoneData, eventChannel } from '@pickle/events';
import { loadConnectSettings, type PhoneKind } from '@pickle/protocol';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { joinPeerApps, peerPhoneData } from '@pickle/core/peer/phoneData.js';
import { searchConnections } from '../../src/connect/lookUp.js';
import { phoneToolsFeature, runClock, runPhotos } from '../../src/chat/phoneTools.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let deps: FeatureDeps;
let listener: Redis;
const clock = new Date('2027-01-01T03:00:00Z');
const asked: Array<{ kind: string; params: Record<string, unknown> }> = [];
let answer: (kind: string, params: Record<string, unknown>, userId: string) => Promise<{ ok: boolean; result: Record<string, unknown> }>;

beforeAll(async () => {
  e = await createEnv();
  const connect = { ...loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic' }), deviceWaitMs: 2_000 };
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scriptedRouter(() => textReply('네')).router, connect, queues: e.queues, vault: undefined as never, push: undefined as never, phonebook: false };
  listener = e.redis.duplicate();
  listener.on('pmessage', (_p, channel: string, raw: string) => {
    const env = JSON.parse(raw) as { type: string; payload: { requestId: string; deviceId: string; kind: string; params: Record<string, unknown> } };
    if (env.type !== 'device.request') return;
    const { requestId, deviceId, kind, params } = env.payload;
    const userId = channel.split(':').at(-1)!;
    asked.push({ kind, params });
    void answer(kind, params, userId).then((a) => answerDeviceRequest(e.t.db, e.redis, { userId, deviceId, requestId, ...a, now: clock }));
  });
  await listener.psubscribe(eventChannel('*'));
});
afterAll(async () => {
  listener.disconnect();
  await e.close();
});
beforeEach(() => {
  asked.length = 0;
  answer = async () => ({ ok: true, result: { items: [{ title: '우유 사기', at: '2027-01-02' }] } });
});

async function phone(...kinds: PhoneKind[]): Promise<{ userId: string; deviceId: string }> {
  const userId = await newSettingUser(e);
  const deviceId = crypto.randomUUID();
  await e.t.db.insert(devices).values({ id: deviceId, userId });
  await e.t.db.insert(sessions).values({ userId, deviceId, refreshHash: deviceId, expiresAt: new Date(Date.now() + 86_400_000) });
  for (const kind of kinds) await e.t.db.insert(phoneDataDevices).values({ deviceId, userId, kind });
  return { userId, deviceId };
}

describe('휴대폰 데이터 읽기', () => {
  it('켠 종류만 휴대폰에서 읽고, 끄면 더 묻지 않는다', async () => {
    const { userId, deviceId } = await phone('reminders');
    const lines = await searchConnections(deps, userId, { kind: 'reminders' }, 'Asia/Seoul');
    expect(lines).toEqual(['- [미리 알림] 2027-01-02 「우유 사기」']);
    expect(asked).toEqual([{ kind: 'phone.read', params: { kind: 'reminders', limit: 100 } }]);
    await expect(searchConnections(deps, userId, { kind: 'music' }, 'Asia/Seoul')).rejects.toMatchObject({ reason: 'no_device', phone: true });
    await disablePhoneData(e.t.db, userId, deviceId, 'reminders');
    await expect(searchConnections(deps, userId, { kind: 'reminders' }, 'Asia/Seoul')).rejects.toMatchObject({ reason: 'no_device' });
    expect(asked).toHaveLength(1);
  });
});

describe('알람·타이머', () => {
  it('맞추고 끄고 타이머를 휴대폰에 시킨다', async () => {
    const { userId } = await phone('alarm');
    answer = async () => ({ ok: true, result: {} });
    expect(await runClock(deps, userId, { action: 'set_alarm', time: '7:30' })).toEqual({ ok: true, text: '알람을 맞췄다.' });
    expect(await runClock(deps, userId, { action: 'cancel_alarm' })).toMatchObject({ ok: true });
    expect(await runClock(deps, userId, { action: 'start_timer', minutes: 3 })).toMatchObject({ ok: true });
    expect(asked.map((a) => a.params)).toEqual([{ action: 'set_alarm', hour: 7, minute: 30 }, { action: 'cancel_alarm' }, { action: 'start_timer', seconds: 180 }]);
  });

  it('값이 빠지면 시키지 않고, 켜지 않은 사람에게는 알람·사진 도구가 없다', async () => {
    const { userId } = await phone('alarm');
    expect((await runClock(deps, userId, { action: 'set_alarm' })).ok).toBe(false);
    expect(asked).toHaveLength(0);
    const other = await phone('music');
    const tools = await phoneToolsFeature.chatTools!(deps, { userId: other.userId, messageId: 'm', userText: '' });
    expect(Object.keys(tools!.tools)).toEqual(['request_phone_access']);
  });
});

describe('켜지 않은 종류', () => {
  it('그 휴대폰에 있고 꺼진 종류만 허용을 부탁하고, 휴대폰이 없으면 도구가 없다', async () => {
    const { userId } = await phone('music', 'location');
    const [m] = await e.t.db.insert(messages).values({ userId, role: 'user', kind: 'text', body: { text: '오늘 몇 걸음 걸었어?' }, clientId: 'q', seq: 1 }).returning();
    const tools = (await phoneToolsFeature.chatTools!(deps, { userId, messageId: m!.id, userText: '' }))!;
    const offered = (tools.tools.request_phone_access!.inputSchema as unknown as { jsonSchema: { properties: { kind: { enum: string[] } } } }).jsonSchema.properties.kind.enum;
    // 안드로이드에는 미리 알림이 없다.
    expect(offered).toEqual(['alarm', 'photos', 'steps', 'screen_time']);
    expect(await tools.run([{ id: '1', name: 'request_phone_access', input: { kind: 'steps' } }] as never)).toMatchObject([{ ok: true, endsTurn: true, noticed: true }]);
    const [card] = await e.t.db.select().from(cards).where(eq(cards.userId, userId));
    expect(card!.state).toMatchObject({ provider: 'phone:steps', title: '휴대폰의 걸음 수 접근을 허용해 주세요', status: 'open' });
    const [action] = await e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
    expect(action!.payload).toEqual({ provider: 'phone:steps', resumeUntil: '2027-01-02T03:00:00.000Z' });

    const none = await newSettingUser(e);
    expect(await phoneToolsFeature.chatTools!(deps, { userId: none, messageId: 'm', userText: '' })).toBeNull();
  });
});

describe('사진', () => {
  it('목록에서 고른 것만 올리게 해 채팅에 붙인다', async () => {
    const { userId } = await phone('photos');
    answer = async (kind, _params, owner) => {
      if (kind === 'phone.read') return { ok: true, result: { items: [{ id: 'A/1', title: 'IMG_1.jpg', at: '2026-12-31T10:00:00Z' }] } };
      const [file] = await e.t.db.insert(artifacts).values({ userId: owner, name: 'IMG_1.jpg', mime: 'image/jpeg', size: 3, objectKey: 'k', clientId: crypto.randomUUID() }).returning();
      return { ok: true, result: { artifactIds: [file!.id] } };
    };
    const list = await runPhotos(deps, userId, 'm1', { action: 'list', from: '2026-12-31', to: '2026-12-31' });
    // 시각은 주인의 시간대로 보인다.
    expect(list.text).toContain('2026-12-31 19:00');
    expect(list.text).toContain('(id: A/1)');
    const got = await runPhotos(deps, userId, 'm1', { action: 'bring', ids: ['A/1', 'B', 'C'] }, { PHONE_PHOTO_LIMIT: '2' });
    expect(asked.at(-1)).toEqual({ kind: 'phone.photos', params: { ids: ['A/1', 'B'] } });
    const [file] = await e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId));
    expect(got.text).toContain(`[첨부] 「IMG_1.jpg」 (${file!.id})`);
    expect(file).toMatchObject({ tainted: true, messageId: expect.any(String) });
    const [bubble] = await e.t.db.select().from(messages).where(eq(messages.id, file!.messageId!));
    expect(bubble).toMatchObject({ role: 'pickle', kind: 'file', tainted: true });
  });
});

describe('피클끼리 대화', () => {
  it('「공개 범위에 따라」로 둔 휴대폰 데이터만 읽고, 걸음 수는 건강 분류다', async () => {
    const { userId } = await phone('reminders', 'steps');
    const apps = joinPeerApps(peerPhoneData(deps));
    expect(await apps.list(userId)).toEqual([]);
    expect(await apps.call(userId, 'mcp__phone__reminders', {}, [])).toBeNull();
    await e.t.db.insert(phoneShares).values([{ userId, kind: 'reminders' }, { userId, kind: 'steps' }]);
    expect((await apps.list(userId)).map((a) => [a.name, a.category])).toEqual([['미리 알림', undefined], ['걸음 수', 'health']]);
    expect(await apps.call(userId, 'mcp__phone__reminders', {}, [])).toContain('우유 사기');
    await e.t.db.delete(phoneShares).where(eq(phoneShares.userId, userId));
    expect(await apps.call(userId, 'mcp__phone__reminders', {}, [])).toBeNull();
    expect(asked).toHaveLength(1);
  });

  it('휴대폰 일정은 공개 범위에 따라로 둔 때만 읽는다', async () => {
    const { userId, deviceId } = await phone();
    await e.t.db.insert(calendarDevices).values({ deviceId, userId });
    answer = async () => ({ ok: true, result: { events: [{ id: '1', calendarId: '1', calendar: 'c', title: '치과', start: '2027-01-02T06:00:00Z', end: '2027-01-02T07:00:00Z', allDay: false, location: null, hasAttendees: false, recurring: false, writable: true }], calendars: [], truncated: false } });
    const read = () => searchConnections(deps, userId, { kind: 'calendar' }, 'Asia/Seoul', undefined, [], true);
    await expect(read()).rejects.toMatchObject({ reason: 'gone' });
    await e.t.db.insert(phoneShares).values({ userId, kind: 'calendar' });
    expect((await read()).join('\n')).toContain('치과');
  });
});
