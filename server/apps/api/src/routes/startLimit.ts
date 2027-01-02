// 외부 로그인 시작의 IP 당 횟수. 앱(`/auth/start`)과 관리자 로그인이 함께 센다.
import type { AppContext } from '../app.js';
import { RateLimiter } from '../rateLimit.js';

const START_MAX_PER_WINDOW = 60;
const START_WINDOW_MS = 10 * 60 * 1000;

const limiters = new WeakMap<AppContext, RateLimiter>();

export function startLimiterOf(ctx: AppContext): RateLimiter {
  const limiter = limiters.get(ctx) ?? new RateLimiter(START_MAX_PER_WINDOW, START_WINDOW_MS, ctx.now);
  limiters.set(ctx, limiter);
  return limiter;
}
