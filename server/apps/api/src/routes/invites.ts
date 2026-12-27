import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { lookupInvite, normalizeInviteCode, pickles } from '@pickle/db';
import type { AppContext } from '../app.js';
import { appHref, browserPlatform } from '../appLinks.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { signInviteToken } from '../tokens.js';
import { escapeHtml, noAppLink, openAppPage } from './appTicket.js';

const JOIN_MAX = 30;
const JOIN_WINDOW_MS = 10 * 60 * 1000;
/** 발급하는 코드의 꼴(`generateInviteCode`). 꼴이 아니면 DB 를 읽지 않는다. */
const CODE_SHAPE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/;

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

    const found = await lookupInvite(db, code, new Date(now()));
    if (found.status !== 'ok') {
      if (found.status === 'used') return fail(409, 'invite_used', '이미 사용된 초대 코드예요.');
      if (found.status === 'closed') return fail(409, 'invite_closed', '쓸 수 없는 초대예요.');
      return fail(400, 'invite_invalid', '초대 코드를 확인해 주세요.');
    }
    const inviteToken = await signInviteToken(config.sessionJwtSecret, found.id, config.inviteTokenTtlSeconds, now());
    const [inviter] = found.inviterUserId ? await db.select({ contactId: pickles.contactId }).from(pickles).where(eq(pickles.userId, found.inviterUserId)) : [];
    return { inviteToken, ...(inviter?.contactId ? { inviterContactId: inviter.contactId } : {}) };
  });

  const joinLimiter = new RateLimiter(JOIN_MAX, JOIN_WINDOW_MS, now);

  // 초대 링크를 브라우저로 연 사람의 페이지(명세 05 §12). 앱이 있으면 App Link 가 먼저 잡는다.
  app.get('/join/:code', async (req, reply) => {
    const wait = joinLimiter.hit(`ip:${req.ip}`);
    if (wait !== null) return sendError(reply, new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) }));
    const code = normalizeInviteCode((req.params as { code: string }).code);
    const usable = CODE_SHAPE.test(code) && (await lookupInvite(db, code, new Date(now()))).status === 'ok';
    let page: string;
    if (usable) {
      const platform = browserPlatform(req);
      const href = appHref(config, platform, `/join/${code}`);
      // APK 는 아이폰에 깔 수 없다.
      const download = platform === 'ios' ? '' : `<a href="${escapeHtml(config.appDownloadUrl)}">앱 받기</a>`;
      const shown = code.match(/.{4}/g)!.join('-');
      page = openAppPage(href, platform ? '' : noAppLink(platform), `${download}<p>초대 코드<br><code>${shown}</code></p>`);
    } else {
      page = openAppPage(null, '쓸 수 없는 초대예요');
    }
    return reply
      .code(usable ? 200 : 404)
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
      .type('text/html; charset=utf-8')
      .send(page);
  });
}
