import type { FastifyInstance } from 'fastify';
import { lookupInvite } from '@pickle/db';
import type { AppContext } from '../app.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { signInviteToken } from '../tokens.js';

export function registerInviteRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now } = ctx;
  const limiter = new RateLimiter(config.inviteCheckMaxAttempts, config.inviteCheckWindowSeconds * 1000, now);

  app.post('/v1/invites/check', async (req, reply) => {
    // IP 와 기기(앱이 보내는 X-Device-Id) 따로 센다. 어느 한쪽이 넘어도 막는다.
    const deviceId = req.headers['x-device-id'];
    const keys = [`ip:${req.ip}`, ...(typeof deviceId === 'string' && deviceId ? [`dev:${deviceId.slice(0, 100)}`] : [])];
    // 실패한 시도만 센다. 맞는 코드는 한도에 들어가지 않아 같은 공인 IP 의 다른 사용자를 막지 않는다.
    const waits = keys.map((k) => limiter.peek(k));
    const wait = waits.reduce<number | null>((m, w) => (w === null ? m : Math.max(m ?? 0, w)), null);
    const fail = (status: number, code: string, message: string) => {
      for (const k of keys) limiter.hit(k);
      return sendError(reply, new ApiError(status, code, message));
    };
    if (wait !== null) {
      return sendError(reply, new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    }

    const body = req.body as { code?: unknown } | null;
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!code || code.length > 64) return fail(400, 'invite_invalid', '초대 코드를 확인해 주세요.');

    const found = await lookupInvite(db, code);
    if (found.status === 'unknown') return fail(400, 'invite_invalid', '초대 코드를 확인해 주세요.');
    if (found.status !== 'ok') return fail(409, 'invite_used', '이미 사용된 초대 코드예요.');
    const inviteToken = await signInviteToken(config.sessionJwtSecret, found.id, config.inviteTokenTtlSeconds, now());
    return { inviteToken };
  });
}
