import { wasDeleted } from '@pickle/events';
import { ACCOUNT_DELETED, ACCOUNT_SUSPENDED, localeOf, LOCALES } from '@pickle/protocol';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sessions, users } from '@pickle/db';
import type { AppContext } from './app.js';
import { ApiError, sendError } from './http.js';
import { verifyAccessToken } from './session.js';

export interface AuthInfo {
  userId: string;
  sessionId: string;
  /** 액세스 토큰이 만료되는 시각(ms). WebSocket 이 이때 4401 로 닫는다. */
  expiresAtMs: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthInfo;
  }
}

/** 정지한 동안에도 되는 것: 정지 상태 읽기, 로그아웃, 계정 삭제. */
const OPEN_WHILE_SUSPENDED = new Set(['GET /v1/account/suspension', 'POST /v1/auth/logout', 'GET /v1/me/deletion', 'DELETE /v1/me']);

/** Bearer 토큰을 검증하고(서명·만료) 세션이 아직 살아 있는지 본다. 로그아웃한 세션의 토큰은 만료 전이어도 거부된다. */
export async function authenticate(ctx: AppContext, req: FastifyRequest): Promise<AuthInfo> {
  const header = req.headers.authorization;
  const m = header ? /^Bearer (\S+)$/.exec(header) : null;
  if (!m) throw new ApiError(401, 'unauthorized', '로그인이 필요해요.');
  const check = await verifyAccessToken(ctx.config, m[1]!, ctx.now());
  if (!check.ok) throw new ApiError(401, check.reason === 'expired' ? 'token_expired' : 'unauthorized', '로그인이 필요해요.');
  const [s] = await ctx.db
    .select({ id: sessions.id, locale: sql<string>`${users.locale}`, suspendedAt: users.suspendedAt })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, check.sessionId), eq(sessions.userId, check.userId), isNull(sessions.revokedAt), gt(sessions.expiresAt, new Date(ctx.now()))))
    .limit(1);
  if (!s) {
    // 지운 계정의 토큰: 앱은 이 코드를 받으면 기기에 둔 것을 지운다(명세 16 §7). 행을 지운 뒤에도 장부로 답한다.
    if (await wasDeleted(ctx.db, check.userId)) throw new ApiError(401, ACCOUNT_DELETED, '지운 계정이에요.');
    throw new ApiError(401, 'unauthorized', '로그인이 필요해요.');
  }
  if (s.suspendedAt && !OPEN_WHILE_SUSPENDED.has(`${req.method} ${req.routeOptions.url}`)) throw new ApiError(403, ACCOUNT_SUSPENDED, '이 계정은 이용이 정지되었어요.');
  // 헤더를 보내지 않는 옛 앱은 저장한 값을 그대로 둔다(명세 16 §10).
  const language = req.headers['accept-language'];
  // 이 서버가 모르는 저장 값은 처음 값(한국어)으로 덮지 않는다. 사용자가 실제로 고른 말일 때만 바꾼다.
  const next = localeOf(language);
  const chosen = next !== 'ko' || /^\s*ko/i.test(language ?? '') || (LOCALES as readonly string[]).includes(s.locale);
  if (language && chosen && next !== s.locale) await ctx.db.update(users).set({ locale: next }).where(eq(users.id, check.userId));
  return { userId: check.userId, sessionId: check.sessionId, expiresAtMs: check.expiresAtMs };
}

/** 라우트 옵션의 preHandler 로 쓴다. 통과하면 `req.auth` 가 채워진다. */
export function requireAuth(ctx: AppContext) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    try {
      req.auth = await authenticate(ctx, req);
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };
}

/** 사용자 소유 자원 규칙: 없거나 남의 것이면 똑같이 404. 존재 여부를 흘리지 않는다. */
export function ownedOr404<T extends { userId: string }>(row: T | undefined | null, userId: string): T {
  if (!row || row.userId !== userId) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
  return row;
}
