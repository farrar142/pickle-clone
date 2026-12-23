// 개발용 받는 화면 `/__dev/phone`(명세 07 §8, #520). 스테이징에서만 경로가 생긴다(`ctx.calls.phoneStubToken`).
// 로그인한 사용자가 아니라 토큰으로 들어오고, 스테이징의 모든 연습 전화를 받는다. 토큰·쿠키는 로그에 남기지 않는다.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { and, asc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { phoneCalls, users } from '@pickle/db';
import { closeCall, publishEvent } from '@pickle/events';
import { CALL_LIMITS } from '@pickle/protocol';
import { userIdentity } from '@pickle/voice';
import type { AppContext } from '../app.js';
import { DEV_PHONE_HTML, DEV_PHONE_SCRIPT } from '../devPhonePage.js';
import { ApiError, sendError } from '../http.js';
import { answerRing, phoneEnded } from '../phoneRing.js';
import { RateLimiter } from '../rateLimit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COOKIE = 'dev_phone';
const COOKIE_SECONDS = 12 * 60 * 60;
const WINDOW_MS = 10 * 60_000;
export const DEV_PHONE_TRIES_PER_IP = 10;
/** `X-Forwarded-For` 를 바꿔 가며 넣어도 넘지 못하는 합계. */
export const DEV_PHONE_TRIES_TOTAL = 50;

const LIVEKIT_CLIENT = createRequire(import.meta.url).resolve('livekit-client');

// 앱의 `/v1/phone-calls/{id}/script` 와 같은 약속(#519): 전화당 한 번, 음성 에이전트가 `phone.changed` 에 읽는다.
const SCRIPTS = ['accept', 'other_time', 'deposit', 'unknown', 'hangup'];
const scriptKey = (phoneCallId: string) => `pickle:phone-script:${phoneCallId}`;
const SCRIPT_TTL_SECONDS = 10 * 60;

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const locked = () => new ApiError(401, 'unauthorized', '토큰을 넣어 주세요.');

const digest = (value: string) => createHash('sha256').update(value).digest();
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export function registerDevPhoneRoutes(app: FastifyInstance, ctx: AppContext): void {
  const secret = ctx.calls.phoneStubToken;
  const { db, redis, now, rooms, calls } = ctx;
  // 운영에는 토큰이 없어 경로가 하나도 생기지 않는다.
  if (!secret || !rooms || !calls.livekit) return;
  const livekit = calls.livekit.publicUrl;
  const media = new URL(livekit);
  const secure = media.protocol === 'wss:' || media.protocol === 'https:';
  const csp = [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'unsafe-inline'",
    `connect-src 'self' ${secure ? 'wss' : 'ws'}://${media.host} ${secure ? 'https' : 'http'}://${media.host}`,
    "media-src 'self' blob: mediastream:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

  const perIp = new RateLimiter(DEV_PHONE_TRIES_PER_IP, WINDOW_MS, now);
  const total = new RateLimiter(DEV_PHONE_TRIES_TOTAL, WINDOW_MS, now);

  const sign = (expires: number) => createHmac('sha256', secret).update(`dev-phone:${expires}`).digest('base64url');

  function signedIn(req: FastifyRequest): boolean {
    const value = (req.headers.cookie ?? '')
      .split(';')
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${COOKIE}=`))
      ?.slice(COOKIE.length + 1);
    const [expires, mac] = (value ?? '').split('.');
    return !!expires && !!mac && Number(expires) > now() && same(mac, sign(Number(expires)));
  }

  const headers = (reply: FastifyReply) => reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').header('x-content-type-options', 'nosniff');

  app.get('/__dev/phone', async (_req, reply) => headers(reply).header('content-security-policy', csp).type('text/html; charset=utf-8').send(DEV_PHONE_HTML));
  app.get('/__dev/phone/app.js', async (_req, reply) => headers(reply).type('text/javascript; charset=utf-8').send(DEV_PHONE_SCRIPT));
  app.get('/__dev/phone/livekit.js', async (_req, reply) => headers(reply).type('text/javascript; charset=utf-8').send(await readFile(LIVEKIT_CLIENT)));

  type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  function route(method: 'GET' | 'POST', url: string, handle: Handler): void {
    app.route({
      method,
      url,
      handler: async (req, reply) => {
        headers(reply);
        try {
          // 다른 출처의 페이지는 이 머리글을 붙이지 못한다(같은 호스트의 다른 포트도).
          if (method === 'POST' && req.headers['x-dev-phone'] !== '1') throw notFound();
          return await handle(req, reply);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });
  }

  route('POST', '/__dev/phone/login', async (req, reply) => {
    const key = `ip:${req.ip}`;
    const wait = perIp.peek(key) ?? total.peek('all');
    if (wait !== null) throw new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });
    const token = (req.body as { token?: unknown } | null)?.token;
    if (typeof token !== 'string' || !same(token.trim(), secret)) {
      perIp.hit(key);
      total.hit('all');
      throw new ApiError(401, 'unauthorized', '토큰이 달라요.');
    }
    const expires = now() + COOKIE_SECONDS * 1000;
    const cookie = `${COOKIE}=${expires}.${sign(expires)}; Path=/__dev/phone; Max-Age=${COOKIE_SECONDS}; HttpOnly; SameSite=Strict${req.protocol === 'https' ? '; Secure' : ''}`;
    return reply.header('set-cookie', cookie).status(204).send();
  });

  route('GET', '/__dev/phone/calls', async (req) => {
    if (!signedIn(req)) throw locked();
    const rows = await db
      .select({ id: phoneCalls.id, label: phoneCalls.label, purpose: phoneCalls.purpose, status: phoneCalls.status, owner: users.name })
      .from(phoneCalls)
      .innerJoin(users, eq(users.id, phoneCalls.userId))
      .where(
        and(
          isNull(phoneCalls.deletedAt),
          or(inArray(phoneCalls.status, ['active', 'waiting_owner']), and(eq(phoneCalls.status, 'calling'), gt(phoneCalls.calledAt, new Date(now() - CALL_LIMITS.phoneRingMs)))),
        ),
      )
      .orderBy(asc(phoneCalls.createdAt));
    return { calls: rows };
  });

  type Phone = Pick<typeof phoneCalls.$inferSelect, 'id' | 'userId' | 'status' | 'callId'>;
  function action(name: string, handle: (phone: Phone, req: FastifyRequest, reply: FastifyReply) => Promise<unknown>): void {
    route('POST', `/__dev/phone/calls/:id/${name}`, async (req, reply) => {
      if (!signedIn(req)) throw locked();
      const { id } = req.params as { id: string };
      const [phone] = UUID.test(id)
        ? await db
            .select({ id: phoneCalls.id, userId: phoneCalls.userId, status: phoneCalls.status, callId: phoneCalls.callId })
            .from(phoneCalls)
            .where(and(eq(phoneCalls.id, id), isNull(phoneCalls.deletedAt)))
        : [];
      if (!phone) throw notFound();
      return handle(phone, req, reply);
    });
  }

  action('pick-up', async (phone) => {
    const callId = await answerRing(ctx, phone.userId, phone.id, 'active');
    return { callId, url: livekit, token: await rooms.token(callId, userIdentity(phone.userId)) };
  });

  // 거는 중인 전화를 끝낸다. 통화를 닫는 까닭은 거절·무응답은 앱과 같게, 연결 실패는 말소리 장애로.
  for (const [name, status, reason] of [
    ['decline', 'declined', 'user'],
    ['no-answer', 'no_answer', 'not_joined'],
    ['fail', 'failed', 'voice_unavailable'],
  ] as const) {
    action(name, async (phone, _req, reply) => {
      const callId = await answerRing(ctx, phone.userId, phone.id, status);
      await closeCall({ db, redis, rooms }, callId, reason, now());
      return reply.status(204).send();
    });
  }

  action('script', async (phone, req, reply) => {
    const script = (req.body as { script?: unknown } | null)?.script;
    if (typeof script !== 'string' || !SCRIPTS.includes(script)) throw new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
    if (phone.status !== 'active' && phone.status !== 'waiting_owner') throw phoneEnded();
    if (!(await redis.set(scriptKey(phone.id), script, 'EX', SCRIPT_TTL_SECONDS, 'NX'))) throw new ApiError(409, 'script_chosen', '대본을 이미 골랐어요');
    await publishEvent(db, redis, phone.userId, 'phone.changed', { phoneCallId: phone.id, status: phone.status });
    return reply.status(204).send();
  });

  action('end', async (phone, _req, reply) => {
    if ((phone.status !== 'active' && phone.status !== 'waiting_owner') || !phone.callId) throw phoneEnded();
    await closeCall({ db, redis, rooms }, phone.callId, 'user', now());
    return reply.status(204).send();
  });
}
