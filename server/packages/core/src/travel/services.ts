// 날씨·길 찾기·지도 그림의 어댑터(명세 21 §16.37). 환경값으로 고르고, 고르지 않은 것은 없다.
// 지도 그림은 서버가 받아 앱에 준다. 업체 키는 서버 밖으로 나가지 않는다.
import type { Locale } from '@pickle/protocol';
import { imageStub } from '../media/providers/imageStub.js';
import { koreaRoute, tmapRoute } from './tmap.js';

export interface LatLng {
  lat: number;
  lng: number;
}

/** 장소 이름·주소, 또는 좌표(현재 위치). */
export type Spot = string | LatLng;

export type Lang = Locale;
/** Google 이 받는 언어 코드. 번체는 지역으로 적는다. */
const googleLang = (lang: Lang): string => (lang === 'zh-Hant' ? 'zh-TW' : lang);

export interface Weather {
  place: string;
  at: LatLng;
  now: { sky: string; celsius: number; feelsLike: number | null; humidity: number | null; rainPercent: number | null };
  days: Array<{ date: string; sky: string; low: number; high: number; rainPercent: number | null }>;
}

export const ROUTE_MODES = ['walk', 'transit', 'drive'] as const;
export type RouteMode = (typeof ROUTE_MODES)[number];

export interface Route {
  ends: [LatLng, LatLng];
  meters: number;
  seconds: number;
  /** 차: 막히지 않을 때 걸리는 시간. 모르면 null. */
  freeSeconds: number | null;
  /** 대중교통: 타는 것마다 한 줄. */
  rides: string[];
  /** 지도 업체가 읽는 경로선. */
  line: string | null;
  /** 업체 조건으로 하루 안에 지워야 하는 결과. */
  temporary?: boolean;
  /** 어댑터의 `source` 와 다른 업체가 답했을 때 그 이름. */
  source?: string;
}

export interface WeatherService {
  source: string;
  /** 장소를 못 찾았거나 그곳의 날씨가 없으면 null. */
  read(spot: Spot, lang: Lang): Promise<Weather | null>;
}

export interface RouteService {
  source: string;
  /** 경로가 없으면 null. */
  route(from: Spot, to: Spot, mode: RouteMode, lang: Lang): Promise<Route | null>;
}

export interface MapDrawing {
  markers: LatLng[];
  line?: string | null;
}

export interface MapService {
  draw(drawing: MapDrawing, lang: Lang): Promise<{ bytes: Uint8Array; mime: string }>;
}

/** `area` 는 시·구까지의 대략의 장소, `address` 는 주소. */
export type PlacePrecision = 'area' | 'address';

export interface PlaceService {
  source: string;
  /** 좌표의 이름. 알 수 없으면 null. */
  name(at: LatLng, precision: PlacePrecision, lang: Lang): Promise<string | null>;
}

export interface TravelServices {
  weather: WeatherService | null;
  route: RouteService | null;
  map: MapService | null;
  place?: PlaceService | null;
}

const TIMEOUT_MS = 10_000;
/** 받는 지도 그림의 크기 상한. */
const MAP_BYTES = 5 * 1024 * 1024;
const DAYS = 3;

export const STUB_SOURCE = '시험용';

const STUB_AT: [LatLng, LatLng] = [{ lat: 37.5665, lng: 126.978 }, { lat: 37.4979, lng: 127.0276 }];

/** 업체처럼 하늘 상태는 사용자의 말로 답한다. */
const STUB_SKY: Record<Lang, string> = { ko: '맑음', en: 'Sunny', ja: '晴れ', 'zh-Hant': '晴朗', tr: 'Güneşli' };

export const stubWeather = (): WeatherService => ({
  source: STUB_SOURCE,
  read: async (spot, lang) => ({
    place: typeof spot === 'string' ? spot : '현재 위치',
    at: typeof spot === 'string' ? STUB_AT[0] : spot,
    now: { sky: STUB_SKY[lang], celsius: 21, feelsLike: 20, humidity: 40, rainPercent: 10 },
    days: [{ date: '2026-01-01', sky: STUB_SKY[lang], low: 15, high: 24, rainPercent: 10 }],
  }),
});

export const stubRoute = (): RouteService => ({
  source: STUB_SOURCE,
  route: async (from, to, mode) => ({
    ends: [typeof from === 'string' ? STUB_AT[0] : from, typeof to === 'string' ? STUB_AT[1] : to],
    meters: 8700,
    seconds: mode === 'walk' ? 7800 : mode === 'transit' ? 1920 : 1500,
    freeSeconds: mode === 'drive' ? 1200 : null,
    rides: mode === 'transit' ? ['시험 1호선 · 시험역 → 도착역 · 5정거장'] : [],
    line: null,
  }),
});

export const stubMap = (): MapService => ({ draw: () => imageStub().generate({ prompt: '' }) });

export const stubPlace = (): PlaceService => ({
  source: STUB_SOURCE,
  name: async (_at, precision) => (precision === 'area' ? '시험동' : '시험시 시험로 1'),
});

// Google Maps Platform: Geocoding·Weather·Routes·Static Maps. 키 하나를 쓴다.

type Send = typeof fetch;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function json<T>(send: Send, url: string, init: RequestInit = {}): Promise<T> {
  // 주소에 키가 실리므로 오류 글에는 상태만 남긴다.
  const res = await send(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) throw new Error(`travel_${res.status}`);
  return (await res.json()) as T;
}

interface Geocoded {
  status?: string;
  results?: Array<{ formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }>;
}

interface Degrees {
  degrees?: number;
}

interface Sky {
  weatherCondition?: { description?: { text?: string } };
  precipitation?: { probability?: { percent?: number } };
}

interface Current extends Sky {
  temperature?: Degrees;
  feelsLikeTemperature?: Degrees;
  relativeHumidity?: number;
}

interface Forecast {
  forecastDays?: Array<{ displayDate?: { year: number; month: number; day: number }; maxTemperature?: Degrees; minTemperature?: Degrees; daytimeForecast?: Sky }>;
}

/** 장소 이름·주소의 좌표. 못 찾으면 null. */
async function googleFind(key: string, send: Send, name: string, lang: Lang): Promise<{ place: string; at: LatLng } | null> {
  const q = new URLSearchParams({ address: name, language: googleLang(lang), key });
  const found = (await json<Geocoded>(send, `https://maps.googleapis.com/maps/api/geocode/json?${q}`)).results?.[0];
  const lat = num(found?.geometry?.location?.lat);
  const lng = num(found?.geometry?.location?.lng);
  return lat === null || lng === null ? null : { place: found?.formatted_address ?? name, at: { lat, lng } };
}

export function googleWeather(key: string, send: Send = fetch): WeatherService {
  const find = async (spot: Spot, lang: Lang) => (typeof spot !== 'string' ? { place: '현재 위치', at: spot } : googleFind(key, send, spot, lang));
  return {
    source: 'Google',
    async read(spot, lang) {
      const found = await find(spot, lang);
      if (!found) return null;
      const q = () => new URLSearchParams({ key, 'location.latitude': String(found.at.lat), 'location.longitude': String(found.at.lng), languageCode: googleLang(lang) });
      const days = q();
      days.set('days', String(DAYS));
      const [now, forecast] = await Promise.all([
        json<Current>(send, `https://weather.googleapis.com/v1/currentConditions:lookup?${q()}`),
        json<Forecast>(send, `https://weather.googleapis.com/v1/forecast/days:lookup?${days}`),
      ]);
      const celsius = num(now.temperature?.degrees);
      if (celsius === null) return null;
      return {
        ...found,
        now: { sky: now.weatherCondition?.description?.text ?? '', celsius, feelsLike: num(now.feelsLikeTemperature?.degrees), humidity: num(now.relativeHumidity), rainPercent: num(now.precipitation?.probability?.percent) },
        days: (forecast.forecastDays ?? []).flatMap((d) => {
          const low = num(d.minTemperature?.degrees);
          const high = num(d.maxTemperature?.degrees);
          if (!d.displayDate || low === null || high === null) return [];
          const { year, month, day } = d.displayDate;
          return [{ date: `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`, sky: d.daytimeForecast?.weatherCondition?.description?.text ?? '', low, high, rainPercent: num(d.daytimeForecast?.precipitation?.probability?.percent) }];
        }),
      };
    },
  };
}

interface Located {
  latLng?: { latitude?: number; longitude?: number };
}

interface Computed {
  routes?: Array<{
    distanceMeters?: number;
    duration?: string;
    staticDuration?: string;
    polyline?: { encodedPolyline?: string };
    legs?: Array<{
      startLocation?: Located;
      endLocation?: Located;
      steps?: Array<{ transitDetails?: { stopDetails?: { departureStop?: { name?: string }; arrivalStop?: { name?: string } }; transitLine?: { name?: string; nameShort?: string }; stopCount?: number } }>;
    }>;
  }>;
}

const FIELDS = ['distanceMeters', 'duration', 'staticDuration', 'polyline.encodedPolyline', 'legs.startLocation', 'legs.endLocation', 'legs.steps.transitDetails'].map((f) => `routes.${f}`).join(',');
const TRAVEL_MODE: Record<RouteMode, string> = { walk: 'WALK', transit: 'TRANSIT', drive: 'DRIVE' };

const secondsOf = (v: string | undefined): number | null => {
  const n = /^(\d+(?:\.\d+)?)s$/.exec(v ?? '');
  return n ? Math.round(Number(n[1])) : null;
};

const latLngOf = (v: Located | undefined): LatLng | null => {
  const lat = num(v?.latLng?.latitude);
  const lng = num(v?.latLng?.longitude);
  return lat === null || lng === null ? null : { lat, lng };
};

const waypoint = (spot: Spot) => (typeof spot === 'string' ? { address: spot } : { location: { latLng: { latitude: spot.lat, longitude: spot.lng } } });

export function googleRoute(key: string, send: Send = fetch): RouteService {
  return {
    source: 'Google',
    async route(from, to, mode, lang) {
      const body = { origin: waypoint(from), destination: waypoint(to), travelMode: TRAVEL_MODE[mode], languageCode: googleLang(lang), ...(mode === 'drive' ? { routingPreference: 'TRAFFIC_AWARE' } : {}) };
      const found = (
        await json<Computed>(send, 'https://routes.googleapis.com/directions/v2:computeRoutes', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key, 'x-goog-fieldmask': FIELDS },
          body: JSON.stringify(body),
        })
      ).routes?.[0];
      const legs = found?.legs ?? [];
      const start = latLngOf(legs[0]?.startLocation);
      const end = latLngOf(legs.at(-1)?.endLocation);
      const seconds = secondsOf(found?.duration);
      if (!found || !start || !end || seconds === null) return null;
      return {
        ends: [start, end],
        meters: num(found.distanceMeters) ?? 0,
        seconds,
        freeSeconds: mode === 'drive' ? secondsOf(found.staticDuration) : null,
        rides: legs.flatMap((leg) => leg.steps ?? []).flatMap(({ transitDetails: t }) => {
          if (!t) return [];
          const line = t.transitLine?.nameShort ?? t.transitLine?.name ?? '';
          const stops = `${t.stopDetails?.departureStop?.name ?? ''} → ${t.stopDetails?.arrivalStop?.name ?? ''}`;
          return [[line, stops, t.stopCount ? `${t.stopCount}정거장` : ''].filter(Boolean).join(' · ')];
        }),
        line: found.polyline?.encodedPolyline ?? null,
      };
    },
  };
}

export function googleMap(key: string, send: Send = fetch): MapService {
  return {
    async draw({ markers, line }, lang) {
      const q = new URLSearchParams({ size: '640x400', scale: '2', language: googleLang(lang), key });
      for (const [i, m] of markers.entries()) q.append('markers', `label:${String.fromCharCode(65 + i)}|${m.lat},${m.lng}`);
      if (line) q.set('path', `weight:5|enc:${line}`);
      if (markers.length === 1) q.set('zoom', '12');
      const res = await send(`https://maps.googleapis.com/maps/api/staticmap?${q}`, { redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
      const mime = res.headers.get('content-type')?.split(';')[0] ?? '';
      if (!res.ok || !mime.startsWith('image/')) throw new Error(`travel_${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.byteLength > MAP_BYTES) throw new Error('travel_too_large');
      return { bytes, mime };
    },
  };
}

/** 대략의 장소는 동·구 단위까지만 읽는다. */
export function googlePlace(key: string, send: Send = fetch): PlaceService {
  return {
    source: 'Google',
    async name(at, precision, lang) {
      const q = new URLSearchParams({ latlng: `${at.lat},${at.lng}`, language: googleLang(lang), key });
      if (precision === 'area') q.set('result_type', 'sublocality_level_1|locality');
      const found = (await json<Geocoded>(send, `https://maps.googleapis.com/maps/api/geocode/json?${q}`)).results?.[0];
      return found?.formatted_address ?? null;
    },
  };
}

const pick = <T>(name: string | undefined, env: NodeJS.ProcessEnv, stub: () => T, google: (key: string) => T): T | null => {
  const value = name?.trim();
  if (value === 'stub') return stub();
  const key = env.GOOGLE_MAPS_API_KEY?.trim();
  return value === 'google' && key ? google(key) : null;
};

/** `tmap` 은 국내만. `google` 에 `TMAP_APP_KEY` 가 있으면 한국 안의 길만 TMAP 으로 찾는다. */
function pickRoute(env: NodeJS.ProcessEnv): RouteService | null {
  const tmapKey = env.TMAP_APP_KEY?.trim();
  if (env.ROUTE_PROVIDER?.trim() === 'tmap') return tmapKey ? tmapRoute(tmapKey) : null;
  const picked = pick(env.ROUTE_PROVIDER, env, stubRoute, googleRoute);
  const googleKey = env.GOOGLE_MAPS_API_KEY?.trim();
  if (!picked || !tmapKey || !googleKey || env.ROUTE_PROVIDER?.trim() !== 'google') return picked;
  return koreaRoute(tmapRoute(tmapKey), picked, async (name) => (await googleFind(googleKey, fetch, name, 'ko'))?.at ?? null);
}

/** `WEATHER_PROVIDER`·`ROUTE_PROVIDER`·`MAP_PROVIDER`·`PLACE_PROVIDER`(`stub`·`google`, 길 찾기는 `tmap` 도). 없거나 모르는 값이면 null. */
export const loadTravel = (env: NodeJS.ProcessEnv): TravelServices => ({
  weather: pick(env.WEATHER_PROVIDER, env, stubWeather, googleWeather),
  route: pickRoute(env),
  map: pick(env.MAP_PROVIDER, env, stubMap, googleMap),
  place: pick(env.PLACE_PROVIDER, env, stubPlace, googlePlace),
});
