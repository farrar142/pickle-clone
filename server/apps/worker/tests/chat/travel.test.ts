/** 날씨·길 찾기·교통(명세 21 §16.37): 전용 도구, 지도 말풍선, 출처와 조회 시각, 실패와 값 없음. 업체는 부르지 않는다. */
import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, messages, users } from '@pickle/db';
import { loadChatTools, loadTaskTools, type Features } from '@pickle/core/base/feature.js';
import { createTravelFeature, type Here } from '@pickle/core/travel/feature.js';
import { googleRoute, googleWeather, loadTravel, stubMap, stubRoute, stubWeather, type RouteService, type TravelServices } from '@pickle/core/travel/services.js';
import { koreaRoute, tmapRoute } from '@pickle/core/travel/tmap.js';
import { sweepAttachments } from '@pickle/events';
import { MemoryStore } from '@pickle/storage';
import { seedTask } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const NOBODY = '00000000-0000-0000-0000-000000000000';
const store = new MemoryStore();
const NOW = new Date('2027-01-01T05:05:00Z');
const stubs: TravelServices = { weather: stubWeather(), route: stubRoute(), map: stubMap() };
const features = (services: TravelServices, here?: Here): Features => ({ list: [createTravelFeature(services, here)], deps: { db: e.t.db, redis: e.redis, store, now: () => NOW } as never });
const maps = (userId: string) => e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.kind, 'file'))).orderBy(asc(messages.seq));

describe('날씨·길 찾기·교통', () => {
  it('값이 없으면 도구가 없다. stub 과 키 있는 google 만 켠다', async () => {
    const off = features(loadTravel({ WEATHER_PROVIDER: 'google', ROUTE_PROVIDER: 'other' }));
    expect(Object.keys((await loadChatTools(off, { userId: NOBODY, messageId: 'm', userText: '날씨' })).tools)).toEqual([]);
    expect(Object.keys((await loadTaskTools(off, { userId: NOBODY, taskId: 't' })).tools)).toEqual([]);
    const on = features(loadTravel({ WEATHER_PROVIDER: 'stub', ROUTE_PROVIDER: 'google', GOOGLE_MAPS_API_KEY: 'k' }));
    expect(Object.keys((await loadChatTools(on, { userId: NOBODY, messageId: 'm', userText: '날씨' })).tools)).toEqual(['get_weather', 'find_route', 'get_traffic']);
  });

  it('작업에서 찾으면 출처와 조회 시각을 붙이고 지도를 대화에 한 번만 올린다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId);
    const task = await loadTaskTools(features(stubs), { userId, taskId });
    const weather = await task.run({ id: 'w', name: 'get_weather', input: { place: '부산' } });
    expect(weather).toMatchObject({ ok: true, label: '날씨를 확인했어요' });
    expect(weather.text).toContain('부산\n지금: 맑음 21°C, 체감 20°C');
    expect(weather.text).toContain('출처: 시험용 · 조회 시각 14:05\n지도는 대화에 올렸다.');
    const route = await task.run({ id: 'r', name: 'find_route', input: { from: '서울역', to: '강남역' } });
    expect(route.text).toContain('서울역 → 강남역 (대중교통)\n거리 8.7 km · 32분\n시험 1호선');
    const traffic = await task.run({ id: 't', name: 'get_traffic', input: { from: '서울역', to: '강남역' } });
    expect(traffic.text).toContain('지금 25분');
    expect(traffic.text).toContain('교통 때문에 5분 더 걸린다.');
    await task.run({ id: 'w2', name: 'get_weather', input: { place: '부산' } });

    const posted = await maps(userId);
    expect(posted).toHaveLength(3);
    expect(posted[0]!.body).toMatchObject({ name: '지도.png', mime: 'image/png', map: true, source: '시험용 · 14:05' });
    const files = await e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId));
    expect(files.map((f) => [f.taskId, !!f.messageId])).toEqual([[taskId, true], [taskId, true], [taskId, true]]);
    expect(await store.get(files[0]!.objectKey)).toBeTruthy();
  });

  it('대화에서는 언어를 따르고, 출발지를 말하지 않으면 받은 현재 위치를 쓰거나 묻는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ locale: 'ja' }).where(eq(users.id, userId));
    const ctx = { userId, messageId: 'm1', userText: '渋谷まで' };
    const call = { id: 'c', name: 'find_route', input: { to: '渋谷駅', mode: 'walk' } };
    const [asked] = await (await loadChatTools(features(stubs), ctx)).run([call]);
    expect(asked).toMatchObject({ ok: false });
    expect(asked!.text).toContain('어디서 출발하는지');
    expect(await maps(userId)).toEqual([]);
    const [found] = await (await loadChatTools(features(stubs, async () => ({ lat: 35.68, lng: 139.76 })), ctx)).run([call]);
    expect(found!.text).toContain('현재 위치 → 渋谷駅 (걷기)');
    expect((await maps(userId))[0]!.body).toMatchObject({ name: '地図.png' });
  });

  it('조회가 실패하거나 없으면 지어내지 않게 알리고 지도를 올리지 않는다. 지도만 실패하면 글로 답한다', async () => {
    const userId = await newSettingUser(e);
    const ctx = { userId, messageId: 'm2', userText: '' };
    const down = { source: 'x', route: async () => null };
    const broken = { source: 'x', read: async () => Promise.reject(new Error('travel_503')) };
    const talk = await loadChatTools(features({ weather: broken, route: down, map: stubMap() }), ctx);
    const results = await talk.run([
      { id: '1', name: 'get_weather', input: { place: '부산' } },
      { id: '2', name: 'find_route', input: { from: 'a', to: 'b', mode: 'drive' } },
    ]);
    for (const r of results) {
      expect(r.ok).toBe(false);
      expect(r.text).toContain('지어내지 않는다');
    }
    const noMap = await loadChatTools(features({ ...stubs, map: { draw: async () => Promise.reject(new Error('travel_500')) } }), ctx);
    const [told] = await noMap.run([{ id: '3', name: 'get_weather', input: { place: '부산' } }]);
    expect(told!.ok).toBe(true);
    expect(told!.text).not.toContain('지도는');
    expect(await maps(userId)).toEqual([]);
  });

  it('업체 어댑터는 업체의 응답을 읽는다(가짜 응답)', async () => {
    const sent: Array<{ url: string; body?: string }> = [];
    const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    const send = (async (url: string, init?: RequestInit) => {
      sent.push({ url, ...(init?.body ? { body: String(init.body) } : {}) });
      if (url.includes('geocode')) return reply({ results: [{ formatted_address: '부산광역시', geometry: { location: { lat: 35.1, lng: 129 } } }] });
      if (url.includes('currentConditions')) return reply({ weatherCondition: { description: { text: '흐림' } }, temperature: { degrees: 3.5 }, precipitation: { probability: { percent: 20 } } });
      if (url.includes('forecast')) return reply({ forecastDays: [{ displayDate: { year: 2027, month: 1, day: 2 }, minTemperature: { degrees: -1 }, maxTemperature: { degrees: 6 } }] });
      const at = (latitude: number) => ({ latLng: { latitude, longitude: 127 } });
      return reply({ routes: [{ distanceMeters: 1200, duration: '600s', staticDuration: '480s', polyline: { encodedPolyline: 'abc' }, legs: [{ startLocation: at(37), endLocation: at(36), steps: [{}, { transitDetails: { transitLine: { nameShort: '2' }, stopDetails: { departureStop: { name: '갑' }, arrivalStop: { name: '을' } }, stopCount: 3 } }] }] }] });
    }) as typeof fetch;

    expect(await googleWeather('k', send).read('부산', 'ko')).toEqual({
      place: '부산광역시',
      at: { lat: 35.1, lng: 129 },
      now: { sky: '흐림', celsius: 3.5, feelsLike: null, humidity: null, rainPercent: 20 },
      days: [{ date: '2027-01-02', sky: '', low: -1, high: 6, rainPercent: null }],
    });
    expect(await googleRoute('k', send).route({ lat: 37, lng: 127 }, '을역', 'drive', 'ko')).toMatchObject({ meters: 1200, seconds: 600, freeSeconds: 480, rides: ['2 · 갑 → 을 · 3정거장'], line: 'abc', ends: [{ lat: 37 }, { lat: 36 }] });
    expect(JSON.parse(sent.at(-1)!.body!)).toMatchObject({ origin: { location: { latLng: { latitude: 37, longitude: 127 } } }, destination: { address: '을역' }, travelMode: 'DRIVE' });
    expect(await googleRoute('k', (async () => reply({})) as typeof fetch).route('a', 'b', 'walk', 'ko')).toBeNull();
  });

  it('TMAP 은 키를 헤더로, 좌표만 보내고 차·걷기·대중교통의 답을 읽는다', async () => {
    const sent: Array<{ url: string; key: string | undefined; body: Record<string, unknown> | null }> = [];
    const send = (async (url: string, init: RequestInit) => {
      sent.push({ url, key: (init.headers as Record<string, string>).appKey, body: init.body ? JSON.parse(init.body as string) : null });
      if (url.includes('/tmap/pois')) return url.includes('nowhere') ? new Response(null, { status: 204 }) : Response.json({ searchPoiInfo: { pois: { poi: [{ noorLat: '37.50', noorLon: '127.03' }] } } });
      if (url.includes('/transit/')) return Response.json({ metaData: { plan: { itineraries: [{ totalTime: 1900, totalDistance: 9000, legs: [{ mode: 'WALK' }, { mode: 'SUBWAY', route: '2호선', start: { name: '갑' }, end: { name: '을' }, passStopList: { stationList: [{}, {}, {}] } }] }] } } });
      return Response.json({ features: [{ properties: { totalDistance: 1200, totalTime: 600 }, geometry: { type: 'Point', coordinates: [-120.2, 38.5] } }, { geometry: { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] } }] });
    }) as typeof fetch;
    const tmap = tmapRoute('tk', send);
    const here = { lat: 37.56, lng: 126.97 };
    expect(await tmap.route(here, '을역', 'drive', 'ko')).toMatchObject({ meters: 1200, seconds: 600, freeSeconds: null, line: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', temporary: true, ends: [here, { lat: 37.5, lng: 127.03 }] });
    expect(sent.at(-1)!.body).toEqual({ startX: 126.97, startY: 37.56, endX: 127.03, endY: 37.5, reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO' });
    await tmap.route(here, here, 'walk', 'ko');
    expect(sent.at(-1)!.url).toContain('/tmap/routes/pedestrian');
    expect(await tmap.route(here, here, 'transit', 'ko')).toMatchObject({ seconds: 1900, rides: ['2호선 · 갑 → 을 · 2정거장'] });
    expect(await tmap.route(here, 'nowhere', 'drive', 'ko')).toBeNull();
    expect(sent.every((s) => s.key === 'tk' && !s.url.includes('tk'))).toBe(true);
  });

  it('한국 안의 길만 국내 업체로 찾고, 밖이거나 국내에서 못 찾으면 다른 업체로 찾는다', async () => {
    const named = (source: string, found = true): RouteService => ({ source, route: async (from, to, mode, lang) => (found ? stubRoute().route(from, to, mode, lang) : null) });
    const places: Record<string, { lat: number; lng: number }> = { 서울역: { lat: 37.55, lng: 126.97 }, 도쿄역: { lat: 35.68, lng: 139.76 }, 이즈하라: { lat: 34.2, lng: 129.29 }, 하카타역: { lat: 33.59, lng: 130.42 } };
    const by = (domestic: RouteService) => koreaRoute(domestic, named('밖'), async (name) => places[name] ?? null);
    const source = async (route: RouteService, from: string, to: string) => {
      const found = await route.route(from, to, 'drive', 'ko');
      return found?.source ?? route.source;
    };
    expect(await source(by(named('국내')), '서울역', '서울역')).toBe('국내');
    expect(await source(by(named('국내')), '서울역', '도쿄역')).toBe('밖');
    expect(await source(by(named('국내')), '이즈하라', '이즈하라')).toBe('밖');
    expect(await source(by(named('국내')), '하카타역', '하카타역')).toBe('밖');
    expect(await source(by(named('국내')), '서울역', '모르는 곳')).toBe('밖');
    expect(await source(by(named('국내', false)), '서울역', '서울역')).toBe('밖');
    expect(loadTravel({ ROUTE_PROVIDER: 'tmap', TMAP_APP_KEY: 'k' }).route?.source).toBe('TMAP');
    expect(loadTravel({ ROUTE_PROVIDER: 'tmap' }).route).toBeNull();
  });
});


it('하루만 둘 수 있는 지도 그림은 하루 안에 지운다', async () => {
  const userId = await newSettingUser(e);
  const { taskId } = await seedTask(e, userId);
  const kept: RouteService = { source: '국내', route: async (from, to, mode, lang) => ({ ...(await stubRoute().route(from, to, mode, lang))!, line: 'abc', temporary: true }) };
  const { run } = await loadTaskTools(features({ ...stubs, route: kept }), { userId, taskId });
  await run({ id: 'c1', name: 'find_route', input: { from: '갑', to: '을' } });
  const left = async () => (await e.t.db.select().from(artifacts).where(and(eq(artifacts.userId, userId), isNull(artifacts.deletedAt)))).length;
  const made = (await e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId)))[0]!.createdAt.getTime();
  const sweep = (hours: number) => sweepAttachments({ db: e.t.db, redis: e.redis, store }, new Date(made + hours * 60 * 60_000));
  await sweep(22);
  expect(await left()).toBe(1);
  await sweep(23.5);
  expect(await left()).toBe(0);
});
