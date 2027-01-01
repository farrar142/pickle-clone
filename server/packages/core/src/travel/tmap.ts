// 국내 길 찾기(명세 21 §16.37): TMAP 공개 API. 키 하나(`appKey` 헤더)로 차·걷기·대중교통을 읽는다.
// 조회에 필요한 좌표만 보낸다. 업체 자료는 24시간 넘게 쓸 수 없어, 선을 그린 지도는 그 안에 지운다.
import type { LatLng, Route, RouteMode, RouteService, Spot } from './services.js';

const BASE = 'https://apis.openapi.sk.com';
const TIMEOUT_MS = 10_000;

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

interface Pois {
  searchPoiInfo?: { pois?: { poi?: Array<{ noorLat?: string; noorLon?: string }> } };
}

interface Path {
  features?: Array<{ properties?: { totalDistance?: number; totalTime?: number }; geometry?: { type?: string; coordinates?: unknown[] } }>;
}

interface Stop {
  name?: string;
}

interface Transit {
  metaData?: {
    plan?: {
      itineraries?: Array<{
        totalTime?: number;
        totalDistance?: number;
        legs?: Array<{ mode?: string; route?: string; start?: Stop; end?: Stop; passShape?: { linestring?: string }; steps?: Array<{ linestring?: string }>; passStopList?: { stationList?: unknown[]; stations?: unknown[] } }>;
      }>;
    };
  };
}

/** 지도 그림의 주소에 실을 수 있게 줄인 점의 수. */
const LINE_POINTS = 200;

/** `[경도, 위도]` 점들을 Google 의 인코딩 경로선으로. 점이 둘이 안 되면 null. */
function encodeLine(all: Array<[number, number]>): string | null {
  const step = Math.max(Math.ceil((all.length - 1) / (LINE_POINTS - 1)), 1);
  const points = all.filter((_, i) => i % step === 0 || i === all.length - 1);
  if (points.length < 2) return null;
  let out = '';
  const push = (delta: number) => {
    let v = delta < 0 ? ~(delta << 1) : delta << 1;
    for (; v >= 0x20; v >>= 5) out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    out += String.fromCharCode(v + 63);
  };
  let last = [0, 0];
  for (const [lng, lat] of points) {
    const at = [Math.round(lat * 1e5), Math.round(lng * 1e5)];
    push(at[0]! - last[0]!);
    push(at[1]! - last[1]!);
    last = at;
  }
  return out;
}

/** 대중교통 구간의 선은 `경도,위도 경도,위도` 글이다. */
const linePoints = (text: string | undefined): Array<[number, number]> =>
  (text ?? '').split(' ').map((p) => p.split(',').map(Number)).filter((p): p is [number, number] => p.length === 2 && p.every(Number.isFinite));

export function tmapRoute(key: string, send: typeof fetch = fetch): RouteService {
  /** 결과가 없으면(204) null. */
  const call = async <T>(path: string, body?: Record<string, unknown>): Promise<T | null> => {
    const res = await send(`${BASE}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { appKey: key, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 204) return null;
    if (!res.ok) throw new Error(`travel_${res.status}`);
    return (await res.json()) as T;
  };
  const locate = async (spot: Spot): Promise<LatLng | null> => {
    if (typeof spot !== 'string') return spot;
    const q = new URLSearchParams({ version: '1', searchKeyword: spot, count: '1', resCoordType: 'WGS84GEO' });
    const found = (await call<Pois>(`/tmap/pois?${q}`))?.searchPoiInfo?.pois?.poi?.[0];
    const lat = num(found?.noorLat);
    const lng = num(found?.noorLon);
    return lat === null || lng === null ? null : { lat, lng };
  };
  const path = async (a: LatLng, b: LatLng, mode: RouteMode): Promise<Pick<Route, 'meters' | 'seconds' | 'rides' | 'line'> | null> => {
    const ends = { startX: a.lng, startY: a.lat, endX: b.lng, endY: b.lat };
    if (mode === 'transit') {
      const best = (await call<Transit>('/transit/routes', { ...ends, count: 1, format: 'json' }))?.metaData?.plan?.itineraries?.[0];
      const seconds = num(best?.totalTime);
      if (!best || seconds === null) return null;
      const rides = (best.legs ?? []).filter((l) => l.mode !== 'WALK').map((l) => {
        const stops = (l.passStopList?.stationList ?? l.passStopList?.stations)?.length ?? 0;
        return [l.route ?? '', `${l.start?.name ?? ''} → ${l.end?.name ?? ''}`, stops > 1 ? `${stops - 1}정거장` : ''].filter(Boolean).join(' · ');
      });
      const shape = (best.legs ?? []).flatMap((l) => (l.passShape ? linePoints(l.passShape.linestring) : (l.steps ?? []).flatMap((s) => linePoints(s.linestring))));
      return { meters: num(best.totalDistance) ?? 0, seconds, rides, line: encodeLine(shape) };
    }
    const coords = { ...ends, reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO' };
    // 걷기는 두 끝의 이름을 요구한다. 장소 이름 대신 고정한 말을 보낸다.
    const found = await call<Path>(
      mode === 'walk' ? '/tmap/routes/pedestrian?version=1' : '/tmap/routes?version=1',
      mode === 'walk' ? { ...coords, startName: encodeURIComponent('출발'), endName: encodeURIComponent('도착') } : coords,
    );
    const total = found?.features?.[0]?.properties;
    const seconds = num(total?.totalTime);
    const shape = (found?.features ?? []).flatMap((f) => (f.geometry?.type === 'LineString' ? (f.geometry.coordinates as Array<[number, number]>) : []));
    return seconds === null ? null : { meters: num(total?.totalDistance) ?? 0, seconds, rides: [], line: encodeLine(shape) };
  };
  return {
    source: 'TMAP',
    async route(from, to, mode) {
      const [a, b] = [await locate(from), await locate(to)];
      if (!a || !b) return null;
      const found = await path(a, b, mode);
      return found && { ...found, ends: [a, b], freeSeconds: null, temporary: true };
    },
  };
}

/** 한국의 좌표인지. 남해 건너의 대마도·규슈·혼슈 서쪽 끝은 뺀다. */
export const inKorea = ({ lat, lng }: LatLng): boolean => lat >= 33 && lat <= 38.7 && lng >= 124.5 && lng <= 132 && !(lat < 34.95 && lng > 129);

/** 두 곳이 한국이면 `domestic`, 아니거나 거기서 못 찾으면 `other`. `locate` 는 장소 이름의 좌표를 읽는다. */
export function koreaRoute(domestic: RouteService, other: RouteService, locate: (spot: string) => Promise<LatLng | null>): RouteService {
  return {
    source: other.source,
    async route(from, to, mode, lang) {
      const at = await Promise.all([from, to].map((s) => (typeof s === 'string' ? locate(s).catch(() => null) : s)));
      const [a, b] = at;
      // 한쪽이라도 어디인지 모르면 국내 검색이 다른 곳을 잡을 수 있어 보내지 않는다.
      if (a && b && inKorea(a) && inKorea(b)) {
        const found = await domestic.route(a, b, mode, lang).catch(() => null);
        if (found) return { ...found, source: domestic.source };
      }
      return other.route(from, to, mode, lang);
    },
  };
}
