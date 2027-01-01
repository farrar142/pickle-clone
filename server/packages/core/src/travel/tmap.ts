// 국내 길 찾기(명세 21 §16.37): TMAP 공개 API. 키 하나(`appKey` 헤더)로 차·걷기·대중교통을 읽는다.
// 조회에 필요한 좌표만 보낸다. 업체 자료는 오래 두지 않아야 해서 경로선은 지도에 싣지 않는다.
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
  features?: Array<{ properties?: { totalDistance?: number; totalTime?: number } }>;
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
        legs?: Array<{ mode?: string; route?: string; start?: Stop; end?: Stop; passStopList?: { stationList?: unknown[]; stations?: unknown[] } }>;
      }>;
    };
  };
}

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
  const path = async (a: LatLng, b: LatLng, mode: RouteMode): Promise<Pick<Route, 'meters' | 'seconds' | 'rides'> | null> => {
    const ends = { startX: a.lng, startY: a.lat, endX: b.lng, endY: b.lat };
    if (mode === 'transit') {
      const best = (await call<Transit>('/transit/routes', { ...ends, count: 1, format: 'json' }))?.metaData?.plan?.itineraries?.[0];
      const seconds = num(best?.totalTime);
      if (!best || seconds === null) return null;
      const rides = (best.legs ?? []).filter((l) => l.mode !== 'WALK').map((l) => {
        const stops = (l.passStopList?.stationList ?? l.passStopList?.stations)?.length ?? 0;
        return [l.route ?? '', `${l.start?.name ?? ''} → ${l.end?.name ?? ''}`, stops > 1 ? `${stops - 1}정거장` : ''].filter(Boolean).join(' · ');
      });
      return { meters: num(best.totalDistance) ?? 0, seconds, rides };
    }
    const coords = { ...ends, reqCoordType: 'WGS84GEO', resCoordType: 'WGS84GEO' };
    // 걷기는 두 끝의 이름을 요구한다. 장소 이름 대신 고정한 말을 보낸다.
    const found = await call<Path>(
      mode === 'walk' ? '/tmap/routes/pedestrian?version=1' : '/tmap/routes?version=1',
      mode === 'walk' ? { ...coords, startName: encodeURIComponent('출발'), endName: encodeURIComponent('도착') } : coords,
    );
    const total = found?.features?.[0]?.properties;
    const seconds = num(total?.totalTime);
    return seconds === null ? null : { meters: num(total?.totalDistance) ?? 0, seconds, rides: [] };
  };
  return {
    source: 'TMAP',
    async route(from, to, mode) {
      const [a, b] = [await locate(from), await locate(to)];
      if (!a || !b) return null;
      const found = await path(a, b, mode);
      return found && { ...found, ends: [a, b], freeSeconds: null, line: null };
    },
  };
}

/** 한국의 좌표인지. 바다 건너 가까운 대마도는 뺀다. */
export const inKorea = ({ lat, lng }: LatLng): boolean =>
  lat >= 33 && lat <= 38.7 && lng >= 124.5 && lng <= 132 && !(lat >= 34 && lat <= 34.75 && lng >= 129.1 && lng <= 129.55);

/** 두 곳이 한국이면 `domestic`, 아니거나 거기서 못 찾으면 `other`. `locate` 는 장소 이름의 좌표를 읽는다. */
export function koreaRoute(domestic: RouteService, other: RouteService, locate: (spot: string) => Promise<LatLng | null>): RouteService {
  return {
    source: other.source,
    async route(from, to, mode, lang) {
      const at = await Promise.all([from, to].map((s) => (typeof s === 'string' ? locate(s).catch(() => null) : s)));
      const known = at.filter((p) => p !== null);
      if (known.length && known.every(inKorea)) {
        const found = await domestic.route(at[0] ?? from, at[1] ?? to, mode, lang).catch(() => null);
        if (found) return { ...found, source: domestic.source };
      }
      return other.route(from, to, mode, lang);
    },
  };
}
