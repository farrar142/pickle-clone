// 이름·생년월일·사용 국가의 규칙(명세 16 §6). 가입과 계정 화면이 같이 쓴다.
import type { FastifyRequest } from 'fastify';
import { isTimeZone, localDay } from '@pickle/protocol';
import { ApiError } from './http.js';

export const invalid = (message: string) => new ApiError(400, 'invalid_request', message);

/** 불쾌한 표현. 한국어와 다른 낱말 속에 나오지 않는 영어는 어디에 있어도, 이름에도 섞여 나오는 것은 낱말 하나일 때만 막는다. */
const BLOCKED_ANYWHERE = ['씨발', '시발놈', '씨팔', 'ㅅㅂ', '병신', 'ㅂㅅ', '개새끼', '개새기', '좆', '존나', '지랄', '느금마', '니애미', '애미뒤', 'fuck', 'cunt', 'nigger', 'faggot', 'bitch'];
const BLOCKED_WORDS = new Set(['shit', 'asshole', 'whore', 'slut']);

export function isOffensive(value: string): boolean {
  const lower = value.normalize('NFC').toLowerCase();
  const joined = lower.replace(/[\s\p{P}_]/gu, '');
  return BLOCKED_ANYWHERE.some((w) => joined.includes(w)) || lower.split(/[^a-z]+/).some((w) => BLOCKED_WORDS.has(w));
}

/** 앞뒤를 자른 한 줄. 길이가 벗어나면 `message` 로, 불쾌한 말이면 `offensive` 로 거절한다. */
export function cleanName(v: unknown, max: number, message: string): string {
  const t = typeof v === 'string' ? v.trim() : '';
  if (!t || t.length > max || /[\r\n\u0085\u2028\u2029]/.test(t)) throw invalid(message);
  if (isOffensive(t)) throw new ApiError(400, 'offensive', '쓸 수 없는 표현이에요.');
  return t;
}

/** ISO 3166-1 두 글자. */
export function cleanCountry(v: unknown): string {
  if (typeof v !== 'string' || !/^[A-Z]{2}$/.test(v)) throw invalid('사용 국가를 확인해 주세요.');
  return v;
}

/** 요청이 알려 준 시간대, 없거나 모르는 값이면 저장한 것. */
export function zoneOf(req: FastifyRequest, stored: string): string {
  const zone = req.headers['x-time-zone'];
  return isTimeZone(zone) ? zone : stored;
}

/** 사용 국가가 없는 계정(16 앞의 가입, 옛 앱)은 시간대로 고른다. */
export function countryOf(country: string | null, zone: string): string | null {
  return country ?? (zone === 'Asia/Seoul' ? 'KR' : zone === 'Asia/Tokyo' ? 'JP' : null);
}

export const minAge = (country: string | null): number => (country === 'KR' || country === 'JP' ? 16 : 18);

/** `YYYY-MM-DD` 두 개의 만 나이. */
export function ageOn(birthDate: string, today: string): number {
  return Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (today.slice(5) < birthDate.slice(5) ? 1 : 0);
}

/** 추천과 생일의 처음 값을 가르는 성인(명세 21 §16.16). 생년월일이 없으면 null. */
export function isAdult(birthDate: string | null, country: string | null, today: string): boolean | null {
  return birthDate === null ? null : ageOn(birthDate, today) >= (country === 'KR' ? 19 : 18);
}

/** YYYY-MM-DD 이고 실제 있는 날짜이며 오늘 이전일 때만. */
export function cleanBirthDate(v: unknown, nowMs: number, zone: string): string {
  const bad = () => invalid('생년월일(YYYY-MM-DD)을 확인해 주세요.');
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad();
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad();
  if (d.getUTCFullYear() < 1900 || v > localDay(nowMs, zone)) throw bad();
  return v;
}

export function assertOldEnough(birthDate: string, country: string | null, nowMs: number, zone: string): void {
  const min = minAge(country);
  if (ageOn(birthDate, localDay(nowMs, zone)) < min) throw new ApiError(400, 'underage', `만 ${min}세부터 쓸 수 있어요`, { minAge: min });
}

/** 한국의 만 19세 미만으로 등록한 계정은 생년월일과 사용 국가를 바꾸지 못한다. 나라는 저장한 것만, 오늘은 저장한 시간대로 본다. */
export function birthLocked(birthDate: string | null, country: string | null, nowMs: number, stored: string): boolean {
  return birthDate !== null && country === 'KR' && ageOn(birthDate, localDay(nowMs, stored)) < 19;
}
