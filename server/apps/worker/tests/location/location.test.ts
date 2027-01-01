// 지금 위치(명세 21 §16.29). 휴대폰은 `device.request` 를 듣고 답하는 가짜다. 업체는 부르지 않는다.
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { devices, messages, phoneDataDevices, sessions, userLocations, users } from '@pickle/db';
import { answerDeviceRequest, disablePhoneData, eventChannel } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { loadChatTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { currentLocation, LOCATION_FRESH_MS, LOCATION_STALE_MS } from '@pickle/core/location/current.js';
import { reportLocation } from '@pickle/core/location/report.js';
import { createTravelFeature } from '@pickle/core/travel/feature.js';
import { stubMap, stubPlace, stubRoute, stubWeather } from '@pickle/core/travel/services.js';
import { MemoryStore } from '@pickle/storage';
import { runNoticeJob } from '../../src/notify/notice.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let deps: FeatureDeps;
let listener: Redis;
let clock = new Date('2027-01-01T03:00:00Z');
let asked = 0;
let answers = true;
const here = { lat: 37.497912, lng: 127.027619, accuracy: 20 };

beforeAll(async () => {
  e = await createEnv();
  const connect = { ...loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic' }), deviceWaitMs: 2_000 };
  deps = { db: e.t.db, redis: e.redis, store: new MemoryStore(), now: () => clock, connect, push: undefined } as never;
  listener = e.redis.duplicate();
  listener.on('pmessage', (_p, channel: string, raw: string) => {
    const env = JSON.parse(raw) as { type: string; payload: { requestId: string; deviceId: string } };
    if (env.type !== 'device.request') return;
    asked += 1;
    const { requestId, deviceId } = env.payload;
    const userId = channel.split(':').at(-1)!;
    const reply = answers ? { ok: true, result: here } : { ok: false, result: { reason: 'unavailable' } };
    void answerDeviceRequest(e.t.db, e.redis, { userId, deviceId, requestId, ...reply, now: clock });
  });
  await listener.psubscribe(eventChannel('*'));
});
afterAll(async () => {
  listener.disconnect();
  await e.close();
});
beforeEach(() => {
  asked = 0;
  answers = true;
});

async function user(on: boolean): Promise<{ userId: string; deviceId: string }> {
  const userId = await newSettingUser(e);
  const deviceId = crypto.randomUUID();
  await e.t.db.insert(devices).values({ id: deviceId, userId });
  await e.t.db.insert(sessions).values({ userId, deviceId, refreshHash: deviceId, expiresAt: new Date(Date.now() + 86_400_000) });
  if (on) await e.t.db.insert(phoneDataDevices).values({ deviceId, userId, kind: 'location' });
  return { userId, deviceId };
}
const stored = (userId: string) => e.t.db.select().from(userLocations).where(eq(userLocations.userId, userId));
const later = (ms: number) => {
  clock = new Date(clock.getTime() + ms);
};

describe('지금 위치', () => {
  it('켠 사람만 읽고 가장 최근 것 하나만 두며, 끄면 바로 지운다', async () => {
    const off = await user(false);
    expect(await currentLocation(deps, off.userId)).toBeNull();
    expect(asked).toBe(0);

    const { userId, deviceId } = await user(true);
    expect(await currentLocation(deps, userId)).toMatchObject(here);
    expect(await currentLocation(deps, userId)).toMatchObject(here);
    expect(asked).toBe(1);
    // 오래되면 다시 묻고, 휴대폰이 답하지 않으면 한 시간까지만 쓴다.
    answers = false;
    later(LOCATION_FRESH_MS + 1);
    expect(await currentLocation(deps, userId)).toMatchObject(here);
    later(LOCATION_STALE_MS);
    expect(await currentLocation(deps, userId)).toBeNull();
    expect(await stored(userId)).toHaveLength(1);

    await disablePhoneData(e.t.db, userId, deviceId, 'location');
    expect(await stored(userId)).toEqual([]);
  });

  it('켠 사람에게만 위치 도구를 주고, 길 찾기 출발지로 좌표만 넘긴다', async () => {
    const froms: unknown[] = [];
    const route = stubRoute();
    const features: Features = {
      list: [createTravelFeature({ weather: stubWeather(), map: stubMap(), place: stubPlace(), route: { ...route, route: (from, ...rest) => (froms.push(from), route.route(from, ...rest)) } })],
      deps,
    };
    const ctx = (userId: string) => ({ userId, messageId: 'm', userText: '근처' });
    const off = await user(false);
    expect(Object.keys((await loadChatTools(features, ctx(off.userId))).tools)).not.toContain('get_my_location');

    const { userId } = await user(true);
    const talk = await loadChatTools(features, ctx(userId));
    expect(Object.keys(talk.tools)).toContain('get_my_location');
    const [mine, found] = await talk.run([
      { id: '1', name: 'get_my_location', input: {} },
      { id: '2', name: 'find_route', input: { to: '강남역' } },
    ]);
    expect(mine).toMatchObject({ ok: true, text: '지금 위치: 시험시 시험로 1' });
    expect(found!.text).toContain('현재 위치 → 강남역');
    expect(froms).toEqual([{ lat: here.lat, lng: here.lng }]);
  });
});

describe('장소에 따른 말', () => {
  it('켠 사람에게만 말을 걸고, 조용한 시간에는 알림을 보내지 않는다', async () => {
    const { userId, deviceId } = await user(true);
    await e.t.db.update(users).set({ timezone: 'Asia/Seoul' }).where(eq(users.id, userId));
    const pushed: string[] = [];
    const o = { db: e.t.db, redis: e.redis, push: { sendNotice: async (_to: string, data: { type: string }) => void pushed.push(data.type) } as never };
    const said = async () => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text: string }).text);
    // 낮 12시
    const day = { kind: 'location', userId, event: 'arrive', at: '2027-01-01T03:00:00.000Z' } as const;
    await runNoticeJob(o, day);
    expect(await said()).toEqual([]);

    await e.t.db.insert(phoneDataDevices).values({ deviceId, userId, kind: 'location_background' });
    await runNoticeJob(o, day);
    await runNoticeJob(o, day);
    expect(await said()).toEqual(['도착했네요. 근처에서 필요한 게 있으면 말해 주세요.']);
    expect(pushed).toEqual(['nearby']);
    // 새벽 2시
    await runNoticeJob(o, { ...day, event: 'leave', at: '2027-01-01T17:00:00.000Z' });
    expect(await said()).toHaveLength(2);
    expect(pushed).toEqual(['nearby']);
  });

  it('먼 이동은 조금씩 옮겨 가도 처음 곳에서 30km 를 넘으면 한 번 말한다', async () => {
    const { userId, deviceId } = await user(true);
    const spoke: unknown[] = [];
    for (const km of [0, 11, 22, 33, 44]) {
      spoke.push(await reportLocation(e.t.db, userId, deviceId, new Date('2027-01-01T03:00:00Z'), { lat: 36 + km / 111, lng: 127 }, 'move'));
    }
    expect(spoke).toEqual([null, null, null, 'move', null]);
  });
});

