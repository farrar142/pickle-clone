import { wasDeletedSession } from '@pickle/events';
import { ACCOUNT_DELETED, ACCOUNT_DELETING } from '@pickle/protocol';
import { randomUUID } from 'node:crypto';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authTickets, devices, sessions, users, type Db } from '@pickle/db';
import { disableCalendarDevice, publishEnvelope, publishSessionCut, type Envelope } from '@pickle/events';
import type { LoginMethod } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { s256 } from '../idp.js';
import { cutLive } from '../liveCut.js';
import { lockUser } from '../password/cut.js';
import { markFreshLogin } from '../reauth.js';
import { clearTransfer } from '../vaultTransfer.js';
import { refreshToken, sessionIdOfRefresh, sha256Hex, signAccessToken } from '../session.js';
import { closeCutCalls } from '../callCut.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);

export interface DeviceInfo {
  id: string;
  model: string | null;
  appVersion: string | null;
}

/** 요청 본문의 `device`. id 가 UUID 가 아니면 null. */
export function deviceOf(raw: unknown): DeviceInfo | null {
  const d = (raw ?? {}) as { id?: unknown; model?: unknown; appVersion?: unknown };
  const id = str(d.id, 64);
  return id && UUID_RE.test(id) ? { id, model: str(d.model, 100), appVersion: str(d.appVersion, 50) } : null;
}

/** 확인이 끝난 사용자에게 이 기기의 새 세션을 만들어 로그인 응답을 돌려준다. */
export async function issueSession(ctx: AppContext, userId: string, device: DeviceInfo, method: LoginMethod) {
  const { db, config, now } = ctx;
  const { id: deviceId, model, appVersion } = device;
  const at = new Date(now());
  let closedCards: { userId: string; envs: Envelope[] } | null = null;
  const result = await db.transaction(async (tx) => {
    // 삭제 접수가 잠근 사용자 행을 기다렸다가 본다.
    const [owner] = await tx.select({ deletingAt: users.deletingAt }).from(users).where(eq(users.id, userId)).for('share');
    if (owner?.deletingAt) throw new ApiError(409, ACCOUNT_DELETING, '계정을 지우는 중이에요.');
    const [existing] = await tx.select().from(devices).where(eq(devices.id, deviceId)).limit(1);
    if (!existing) {
      await tx.insert(devices).values({ id: deviceId, userId, model, appVersion, lastSeenAt: at });
    } else if (existing.userId !== userId) {
      // 같은 기기에 다른 사람이 로그인했다: 기기를 넘기고, 앞사람의 세션·푸시 토큰·휴대폰 캘린더는 버린다.
      await tx.update(devices).set({ userId, model, appVersion, fcmToken: null, lastSeenAt: at }).where(eq(devices.id, deviceId));
      closedCards = { userId: existing.userId, envs: await disableCalendarDevice(tx, existing.userId, deviceId) };
    } else {
      await tx.update(devices).set({ model, appVersion, lastSeenAt: at }).where(eq(devices.id, deviceId));
    }
    // 같은 기기의 옛 세션(앞사람 것 포함)은 새 로그인으로 대체한다.
    const replaced = await tx.update(sessions).set({ revokedAt: at }).where(and(eq(sessions.deviceId, deviceId), isNull(sessions.revokedAt))).returning({ id: sessions.id, userId: sessions.userId });
    const sessionId = randomUUID();
    const refresh = refreshToken(config, sessionId, 0);
    await tx.insert(sessions).values({
      id: sessionId,
      userId,
      deviceId,
      method,
      refreshHash: sha256Hex(refresh),
      expiresAt: new Date(now() + config.refreshTokenTtlSeconds * 1000),
    });
    return { sessionId, refresh, replaced };
  });
  const cut = closedCards as { userId: string; envs: Envelope[] } | null;
  for (const env of cut?.envs ?? []) await publishEnvelope(ctx.redis, cut!.userId, env);
  await cutLive(db, ctx.redis, [...new Set(result.replaced.map((r) => r.userId))]);
  // 같은 사람의 다시 로그인은 닫지 않는다: 앱이 새 토큰을 저장하기 전에 닫히면 옛 갱신 토큰이 거절돼 로그아웃된다.
  await publishSessionCut(ctx.redis, result.replaced.filter((r) => r.userId !== userId).map((r) => r.id));
  await markFreshLogin(ctx.redis, result.sessionId, now());
  for (const owner of new Set(result.replaced.map((r) => r.userId))) await clearTransfer(ctx.redis, owner);
  const [user] = await db.select({ id: users.id, name: users.name, onboardingStep: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
  return {
    accessToken: await signAccessToken(config, userId, result.sessionId, now()),
    refreshToken: result.refresh,
    expiresIn: config.accessTokenTtlSeconds,
    user: user!,
  };
}

export function registerSessionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now } = ctx;
  const auth = requireAuth(ctx);
  const invalidTicket = () => new ApiError(400, 'ticket_invalid', '로그인 시간이 지났어요. 다시 로그인해 주세요.');

  app.post('/v1/auth/ticket/redeem', async (req, reply) => {
    const b = (req.body ?? {}) as { ticket?: unknown; appVerifier?: unknown; device?: { id?: unknown; model?: unknown; appVersion?: unknown } };
    const ticket = str(b.ticket, 64);
    const verifier = str(b.appVerifier, 200);
    const deviceId = str(b.device?.id, 64);
    if (!ticket || !UUID_RE.test(ticket) || !verifier || !deviceId || !UUID_RE.test(deviceId)) {
      return sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));
    }
    const at = new Date(now());
    // 쓰지 않았고, 만료 전이고, appVerifier 의 해시가 맞을 때만 한 번 쓴다(조건부 UPDATE).
    // 틀린 verifier 는 티켓을 태우지 않는다 — 티켓만 가로챈 쪽이 정상 사용자의 티켓을 못 쓰게 만들 수 없다.
    // 계정의 권한을 끊는 일과 겹치면 끊긴 티켓으로 세션이 생기지 않게 사용자 행을 먼저 잠근다.
    const session = await db.transaction(async (tx) => {
      const [owner] = await tx.select({ userId: authTickets.userId }).from(authTickets).where(eq(authTickets.id, ticket)).limit(1);
      if (!owner) return null;
      await lockUser(tx, owner.userId);
      const [used] = await tx
        .update(authTickets)
        .set({ usedAt: at })
        .where(and(eq(authTickets.id, ticket), isNull(authTickets.usedAt), gt(authTickets.expiresAt, at), eq(authTickets.appChallenge, s256(verifier))))
        .returning({ userId: authTickets.userId });
      if (!used) return null;
      // 티켓은 외부 OIDC 콜백만 만든다.
      return issueSession({ ...ctx, db: tx as unknown as Db }, used.userId, { id: deviceId, model: str(b.device?.model, 100), appVersion: str(b.device?.appVersion, 50) }, 'oidc');
    }).catch((e: unknown) => {
      if (e instanceof ApiError) return e;
      throw e;
    });
    if (session instanceof ApiError) return sendError(reply, session);
    return session ?? sendError(reply, invalidTicket());
  });

  app.post('/v1/auth/refresh', async (req, reply) => {
    const token = str((req.body as { refreshToken?: unknown } | null)?.refreshToken, 200);
    const sid = token ? sessionIdOfRefresh(token) : null;
    const bad = () => sendError(reply, new ApiError(401, 'invalid_refresh', '다시 로그인해 주세요.'));
    if (!token || !sid) return bad();
    const hash = sha256Hex(token);
    const at = new Date(now());
    const alive = and(eq(sessions.id, sid), isNull(sessions.revokedAt), gt(sessions.expiresAt, at));

    // 1) 현재 토큰이면 회전한다. 같은 토큰으로 동시에 와도 조건부 UPDATE 라 한 쪽만 이긴다.
    const [cur] = await db.select().from(sessions).where(alive).limit(1);
    if (!cur) return (await wasDeletedSession(db, sid)) ? sendError(reply, new ApiError(401, ACCOUNT_DELETED, '지운 계정이에요.')) : bad();
    // 끈 방식의 세션은 갱신하지 않는다(갱신할 때마다 만료가 늘어난다). 방식을 적기 전의 세션은 그대로 둔다.
    if (cur.method && !config.loginMethods.includes(cur.method)) return bad();
    if (cur.refreshHash === hash) {
      const next = refreshToken(config, sid, cur.refreshGen + 1);
      const [won] = await db
        .update(sessions)
        .set({
          prevRefreshHash: cur.refreshHash,
          refreshHash: sha256Hex(next),
          refreshGen: cur.refreshGen + 1,
          rotatedAt: at,
          expiresAt: new Date(now() + config.refreshTokenTtlSeconds * 1000),
        })
        .where(and(alive, eq(sessions.refreshHash, hash), eq(sessions.refreshGen, cur.refreshGen)))
        .returning({ userId: sessions.userId, deviceId: sessions.deviceId });
      if (won) {
        if (won.deviceId) await db.update(devices).set({ lastSeenAt: at }).where(eq(devices.id, won.deviceId));
        return { accessToken: await signAccessToken(config, won.userId, sid, now()), refreshToken: next, expiresIn: config.accessTokenTtlSeconds };
      }
    }

    // 2) 진 쪽이거나 직전 토큰이다: 유예 안이면 이긴 쪽과 같은 새 토큰을 돌려준다.
    const [s] = await db.select().from(sessions).where(alive).limit(1);
    if (!s) return bad();
    if (s.refreshHash === hash) return bad(); // 회전이 경합으로 비껴간 드문 경우: 다시 시도하게 한다
    if (s.prevRefreshHash === hash) {
      if (s.rotatedAt && now() - s.rotatedAt.getTime() <= config.refreshGraceSeconds * 1000) {
        return {
          accessToken: await signAccessToken(config, s.userId, sid, now()),
          refreshToken: refreshToken(config, sid, s.refreshGen),
          expiresIn: config.accessTokenTtlSeconds,
        };
      }
      // 유예가 지난 뒤 직전 토큰이 또 왔다: 토큰이 새어 나갔을 수 있어 세션을 닫는다.
      await db.update(sessions).set({ revokedAt: at }).where(eq(sessions.id, sid));
      await publishSessionCut(ctx.redis, [sid]);
      await clearTransfer(ctx.redis, s.userId);
      await cutLive(db, ctx.redis, [s.userId]);
    }
    return bad();
  });

  app.post('/v1/auth/logout', { preHandler: auth }, async (req, reply) => {
    const { sessionId, userId } = req.auth!;
    const at = new Date(now());
    await db.transaction(async (tx) => {
      const [s] = await tx.update(sessions).set({ revokedAt: at }).where(and(eq(sessions.id, sessionId), eq(sessions.userId, userId))).returning({ deviceId: sessions.deviceId });
      if (s?.deviceId) await tx.update(devices).set({ fcmToken: null }).where(and(eq(devices.id, s.deviceId), eq(devices.userId, userId)));
    });
    await publishSessionCut(ctx.redis, [sessionId]);
    await clearTransfer(ctx.redis, userId);
    await cutLive(db, ctx.redis, [userId]);
    await closeCutCalls(ctx, userId, { only: [sessionId] });
    return reply.status(204).send();
  });

}
