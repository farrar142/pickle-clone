// 날씨·길 찾기·교통의 도구(명세 21 §16.37). 대화·작업·통화가 같은 도구를 쓴다.
// 답에는 출처와 조회 시각을 붙이고, 지도 그림은 대화에 말풍선으로 올린다.
import { createHash } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { jsonSchema, tool, type ToolSet } from 'ai';
import type { AgentCall } from '@pickle/agent';
import { artifacts, messages, users } from '@pickle/db';
import { TEMPORARY_MAP, postMessage, recordArtifact, userLocale } from '@pickle/events';
import { DEFAULT_TIME_ZONE } from '@pickle/protocol';
import { artifactKey } from '@pickle/storage';
import type { FeatureDeps, WorkerFeature } from '../base/feature.js';
import { currentLocation, locationDevice } from '../location/current.js';
import { loadTravel, ROUTE_MODES, type Lang, type LatLng, type MapDrawing, type Route, type RouteMode, type Spot, type TravelServices, type Weather } from './services.js';

export const GET_WEATHER = 'get_weather';
export const FIND_ROUTE = 'find_route';
export const GET_TRAFFIC = 'get_traffic';
export const GET_MY_LOCATION = 'get_my_location';
export const TRAVEL_TOOLS: readonly string[] = [GET_WEATHER, FIND_ROUTE, GET_TRAFFIC, GET_MY_LOCATION];

/** 장소를 말하지 않았을 때 쓸 현재 위치. 알 수 없으면 null. */
export type Here = (deps: FeatureDeps, userId: string) => Promise<LatLng | null>;

const MODE_NAME: Record<RouteMode, string> = { walk: '걷기', transit: '대중교통', drive: '차' };
const FILE_NAME: Record<Lang, string> = { ko: '지도', en: 'map', ja: '地図', 'zh-Hant': '地圖', tr: 'harita' };

const NOT_FOUND = '찾지 못했다. 수치나 경로를 지어내지 않는다. 웹에서 찾을 수 있으면 컴퓨터 도구로 찾고, 아니면 못 찾았다고 말한다.';
/** 조회에는 좌표만 넘긴다. */
const deviceHere: Here = async (deps, userId) => {
  const found = await currentLocation(deps, userId);
  return found && { lat: found.lat, lng: found.lng };
};

const NO_PLACE = '장소를 모른다. 어디인지(길 찾기는 어디서 출발하는지) 묻는다. 짐작하지 않는다.';

const spotText = (v: unknown): string => (typeof v === 'string' ? v.trim().slice(0, 200) : '');

const length = (meters: number): string => (meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`);
const duration = (seconds: number): string => {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? `${minutes}분` : `${Math.floor(minutes / 60)}시간 ${minutes % 60}분`;
};

const percent = (label: string, v: number | null): string => (v === null ? '' : `, ${label} ${v}%`);

const weatherText = (w: Weather): string =>
  [
    w.place,
    `지금: ${w.now.sky} ${w.now.celsius}°C${w.now.feelsLike === null ? '' : `, 체감 ${w.now.feelsLike}°C`}${percent('습도', w.now.humidity)}${percent('강수확률', w.now.rainPercent)}`,
    ...w.days.map((d) => `${d.date}: ${d.sky}, ${d.low}~${d.high}°C${percent('강수확률', d.rainPercent)}`),
  ].join('\n');

const routeText = (from: string, to: string, mode: RouteMode, r: Route): string =>
  [`${from} → ${to} (${MODE_NAME[mode]})`, `거리 ${length(r.meters)} · ${duration(r.seconds)}`, ...r.rides].join('\n');

const trafficText = (from: string, to: string, r: Route): string => {
  const head = `${from} → ${to} (차) 지금 ${duration(r.seconds)}, 거리 ${length(r.meters)}`;
  if (r.freeSeconds === null) return `${head}\n막히지 않을 때의 시간은 모른다.`;
  const late = Math.round((r.seconds - r.freeSeconds) / 60);
  return `${head}\n막히지 않으면 ${duration(r.freeSeconds)}. ${late > 0 ? `교통 때문에 ${late}분 더 걸린다.` : '막히지 않는다.'}`;
};

interface Answer {
  ok: boolean;
  label: string;
  text: string;
}

const LABEL: Record<string, [done: string, failed: string]> = {
  [GET_WEATHER]: ['날씨를 확인했어요', '날씨를 확인하지 못했어요'],
  [FIND_ROUTE]: ['길을 찾았어요', '길을 찾지 못했어요'],
  [GET_TRAFFIC]: ['교통을 확인했어요', '교통을 확인하지 못했어요'],
  [GET_MY_LOCATION]: ['지금 위치를 확인했어요', '지금 위치를 확인하지 못했어요'],
};

const LOCATION_TOOLS: ToolSet = {
  [GET_MY_LOCATION]: tool({ description: '사용자가 지금 있는 곳을 본다.', inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }) }),
};
const LOCATION_GUIDE = `「근처」처럼 지금 있는 곳을 알아야 하는 물음에는 먼저 ${GET_MY_LOCATION} 을 부르고 그 위치로 찾는다. 사용자가 묻지 않았으면 좌표를 답에 적지 않는다.`;

export function createTravelFeature(services: TravelServices, here: Here = deviceHere): WorkerFeature {
  const place = { type: 'string' as const, description: '장소 이름이나 주소' };
  const from = { ...place, description: '출발지. 말하지 않았으면 비운다' };
  const tools: ToolSet = {
    ...(services.weather
      ? { [GET_WEATHER]: tool({ description: '지금 날씨와 며칠 예보를 본다.', inputSchema: jsonSchema({ type: 'object', properties: { place: { ...place, description: '장소. 말하지 않았으면 비운다' } }, additionalProperties: false }) }) }
      : {}),
    ...(services.route
      ? {
          [FIND_ROUTE]: tool({
            description: '두 곳 사이의 걷기·대중교통·차 경로를 찾는다.',
            inputSchema: jsonSchema({ type: 'object', properties: { from, to: place, mode: { type: 'string', enum: [...ROUTE_MODES], description: '말하지 않았으면 transit' } }, required: ['to'], additionalProperties: false }),
          }),
          [GET_TRAFFIC]: tool({
            description: '두 곳 사이를 차로 갈 때의 지금 교통을 본다.',
            inputSchema: jsonSchema({ type: 'object', properties: { from, to: place }, required: ['to'], additionalProperties: false }),
          }),
        }
      : {}),
  };
  const names = Object.keys(tools);
  const guide = `날씨·길·교통 가운데 도구가 있는 것(${names.join('·')})은 컴퓨터 도구로 검색하지 않고 먼저 그 도구를 부른다. 결과가 찾지 못했다고 할 때만 웹에서 찾는다. 답 끝에 결과의 출처와 조회 시각을 붙인다. 찾지 못한 수치나 경로는 지어내지 않는다.`;

  /** 지도를 대화에 올린다. 못 올려도 글 답은 그대로다. */
  async function postMap(deps: FeatureDeps, o: { userId: string; key: string; taskId?: string }, drawing: MapDrawing, lang: Lang, source: string, temporary: boolean): Promise<boolean> {
    const { db, redis, store } = deps;
    if (!services.map || !store) return false;
    const clientId = `map:${o.key}`;
    try {
      // rewound-ok: 같은 clientId 는 되돌린 말이어도 다시 올릴 수 없다
      const [had] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, o.userId), eq(messages.clientId, clientId))).limit(1);
      if (had) return true;
      const image = await services.map.draw(drawing, lang);
      const name = `${FILE_NAME[lang]}.${image.mime.split('/')[1] ?? 'png'}`;
      const objectKey = artifactKey(o.userId, `${temporary ? TEMPORARY_MAP : 'map'}-${createHash('sha256').update(o.key).digest('hex').slice(0, 24)}`, name);
      await store.put(objectKey, image.bytes, image.mime);
      const art = await recordArtifact(db, redis, { userId: o.userId, taskId: o.taskId ?? null, name, mime: image.mime, size: image.bytes.byteLength, objectKey, data: image.bytes });
      const { message } = await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'file', body: { artifactId: art.id, name: art.name, mime: art.mime, size: art.size, map: true, source }, clientId });
      // 말풍선에 붙은 첨부여야 앱이 열 수 있다. rewound-ok: 방금 쓴 말풍선이다
      await db.update(artifacts).set({ messageId: message.id }).where(and(eq(artifacts.id, art.id), eq(artifacts.userId, o.userId)));
      return true;
    } catch (e) {
      console.warn(JSON.stringify({ level: 'warn', event: 'map_not_posted', error: e instanceof Error ? e.name : typeof e }));
      return false;
    }
  }

  async function answer(deps: FeatureDeps, o: { userId: string; key: string; taskId?: string }, call: AgentCall): Promise<Answer> {
    const [done, fail] = LABEL[call.name]!;
    const failed = (text: string): Answer => ({ ok: false, label: fail, text });
    const input = (call.input ?? {}) as { place?: unknown; from?: unknown; to?: unknown; mode?: unknown };
    const lang = await userLocale(deps.db, o.userId);
    if (call.name === GET_MY_LOCATION) {
      const at = await here(deps, o.userId);
      if (!at) return failed('지금 위치를 알 수 없다. 어디인지 묻는다. 짐작하지 않는다.');
      // 이름을 못 찾으면 좌표로 찾는다. 소수 넷째 자리는 10m 안팎이다.
      const name = await services.place?.name(at, 'address', lang).catch(() => null);
      return { ok: true, label: done, text: name ? `지금 위치: ${name}` : `지금 위치 좌표: ${at.lat.toFixed(4)}, ${at.lng.toFixed(4)}` };
    }
    const asked = spotText(call.name === GET_WEATHER ? input.place : input.from);
    const origin: Spot | null = asked || (await here(deps, o.userId));
    if (!origin) return failed(NO_PLACE);
    const originName = typeof origin === 'string' ? origin : '현재 위치';
    let text: string;
    let source: string;
    let drawing: MapDrawing;
    let temporary = false;
    try {
      if (call.name === GET_WEATHER) {
        const found = await services.weather!.read(origin, lang);
        if (!found) return failed(NOT_FOUND);
        text = weatherText(found);
        source = services.weather!.source;
        drawing = { markers: [found.at] };
      } else {
        const to = spotText(input.to);
        if (!to) return failed(NO_PLACE);
        const mode: RouteMode = call.name === GET_TRAFFIC ? 'drive' : (ROUTE_MODES.find((m) => m === input.mode) ?? 'transit');
        const found = await services.route!.route(origin, to, mode, lang);
        if (!found) return failed(NOT_FOUND);
        text = call.name === GET_TRAFFIC ? trafficText(originName, to, found) : routeText(originName, to, mode, found);
        source = found.source ?? services.route!.source;
        drawing = { markers: found.ends, line: found.line };
        temporary = !!found.temporary && !!found.line;
      }
    } catch (e) {
      console.warn(JSON.stringify({ level: 'warn', event: 'travel_lookup_failed', tool: call.name, error: e instanceof Error ? e.message.slice(0, 40) : typeof e }));
      return failed(NOT_FOUND);
    }
    const [user] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, o.userId)).limit(1);
    const time = new Intl.DateTimeFormat('en-GB', { timeZone: user?.timezone ?? DEFAULT_TIME_ZONE, hour: '2-digit', minute: '2-digit' }).format(deps.now());
    const shown = await postMap(deps, o, drawing, lang, `${source} · ${time}`, temporary);
    return { ok: true, label: done, text: `${text}\n출처: ${source} · 조회 시각 ${time}${shown ? '\n지도는 대화에 올렸다.' : ''}` };
  }

  /** 같은 부탁을 다시 돌려도 지도가 겹치지 않게 하는 열쇠. */
  const keyOf = (scope: string, call: AgentCall): string => `${scope}:${createHash('sha256').update(JSON.stringify([call.name, call.input])).digest('hex').slice(0, 24)}`;

  /** 위치를 켠 사람에게만 위치 도구를 준다. */
  async function offered(deps: FeatureDeps, userId: string): Promise<{ tools: ToolSet; guides: string[] } | null> {
    const located = !!(await locationDevice(deps.db, userId));
    if (!names.length && !located) return null;
    return {
      tools: { ...tools, ...(located ? LOCATION_TOOLS : {}) },
      guides: [...(names.length ? [guide] : []), ...(located ? [LOCATION_GUIDE] : [])],
    };
  }

  return {
    name: 'travel',
    async chatTools(deps, ctx) {
      const mine = await offered(deps, ctx.userId);
      if (!mine) return null;
      return {
        ...mine,
        plain: true,
        async run(calls) {
          const out = [];
          for (const call of calls) {
            const { ok, text } = await answer(deps, { userId: ctx.userId, key: keyOf(ctx.messageId, call) }, call);
            out.push({ call, ok, text });
          }
          return out;
        },
      };
    },
    async taskTools(deps, { userId, taskId }) {
      const mine = await offered(deps, userId);
      if (!mine) return null;
      return { ...mine, plain: true, run: (call) => answer(deps, { userId, taskId, key: keyOf(taskId, call) }, call) };
    },
  };
}

export const travelFeature = createTravelFeature(loadTravel(process.env));
