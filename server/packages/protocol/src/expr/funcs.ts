import { ExprTypeError, type Value } from './ast.js';

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** ISO 8601 UTC 문자열 → 밀리초. 꼴이 틀리면 타입 오류. */
export function parseTime(v: Value, fn: string): number {
  if (typeof v !== 'string' || !ISO.test(v)) throw new ExprTypeError(`${fn}: ISO 8601 UTC 시간이 아니다`);
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) throw new ExprTypeError(`${fn}: 없는 시각이다`);
  return ms;
}

const two = (n: number) => String(n).padStart(2, '0');

/** 0:23 · 1:02:03. 음수는 0:00. */
function fmtElapsed(from: Value, to: Value): Value {
  if (from === null || to === null) return '';
  const secs = Math.max(0, Math.floor((parseTime(to, 'fmtElapsed') - parseTime(from, 'fmtElapsed')) / 1000));
  const h = Math.floor(secs / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  return h > 0 ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** 방금 · N분 전 · N시간 전 · N일 전. 미래는 방금. */
function fmtAgo(time: Value, now: Value): Value {
  if (time === null || now === null) return '';
  const secs = Math.floor((parseTime(now, 'fmtAgo') - parseTime(time, 'fmtAgo')) / 1000);
  if (secs < 60) return '방금';
  if (secs < 3600) return `${Math.floor(secs / 60)}분 전`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}시간 전`;
  return `${Math.floor(secs / 86400)}일 전`;
}

/** 512 B · 1.5 KB · 2.0 MB(1024 단위, 소수 한 자리). */
function fmtBytes(n: Value): Value {
  if (n === null) return '';
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) throw new ExprTypeError('fmtBytes: 0 이상의 숫자가 아니다');
  if (n < 1024) return `${Math.floor(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v.toFixed(1)} ${units[u]}`;
}

function count(a: Value): Value {
  if (a === null) return 0;
  if (!Array.isArray(a)) throw new ExprTypeError('count: 배열이 아니다');
  return a.length;
}

function last(a: Value): Value {
  if (a === null) return null;
  if (!Array.isArray(a)) throw new ExprTypeError('last: 배열이 아니다');
  return a.length === 0 ? null : (a[a.length - 1] as Value);
}

export const FUNCTIONS: Record<string, (...args: Value[]) => Value> = {
  count: (a) => count(a as Value),
  last: (a) => last(a as Value),
  fmtElapsed: (a, b) => fmtElapsed(a as Value, b as Value),
  fmtAgo: (a, b) => fmtAgo(a as Value, b as Value),
  fmtBytes: (a) => fmtBytes(a as Value),
};
