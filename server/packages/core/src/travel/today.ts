// 브리핑의 날씨 줄(명세 22 §8). 모델 없이 만든다.
import { userLocale } from '@pickle/events';
import { wallTime } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { currentLocation } from '../location/current.js';
import type { WeatherService } from './services.js';

/** 지금 위치의 [at] 날 하늘과 최저·최고 한 줄. 위치를 모르거나 조회가 실패하면 null. */
export async function todayWeather(deps: FeatureDeps, userId: string, service: WeatherService, at: Date, timeZone: string): Promise<string | null> {
  try {
    const here = await currentLocation(deps, userId);
    if (!here) return null;
    // 조회에는 좌표만 넘긴다.
    const found = await service.read({ lat: here.lat, lng: here.lng }, await userLocale(deps.db, userId));
    const today = wallTime(at, timeZone).toISOString().slice(0, 10);
    const day = found?.days.find((d) => d.date === today) ?? found?.days[0];
    return day ? `${day.sky.replace(/\s+/g, ' ').slice(0, 40)} · 최저 ${Math.round(day.low)}°C 최고 ${Math.round(day.high)}°C` : null;
  } catch (e) {
    console.warn('[worker] 브리핑 날씨 실패', { userId, error: (e as Error).name });
    return null;
  }
}
