import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import { devices, sessions, trustedDevices, users, phoneDataDevices } from '@pickle/db';
import { cutLive, disableCalendarDevice, publishEnvelope, publishSessionCut, type Envelope } from '@pickle/events';
import { ACCOUNT_DELETING, type LoginMethod } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { closeCutCalls } from '../callCut.js';
import { ApiError } from '../http.js';
import { markFreshLogin } from '../reauth.js';
import { refreshToken, sha256Hex, signAccessToken } from '../session.js';
import { clearTransfer } from '../vaultTransfer.js';

export interface DeviceInfo {
  id: string;
  model: string | null;
  appVersion: string | null;
}

/** 세션을 만든 방법. 패스키는 서버가 켠 로그인 방식(`LOGIN_METHODS`)이 아니라 계정에 등록한 수단이다. */
export type SessionMethod = LoginMethod | 'passkey';

/** 확인이 끝난 사용자에게 이 기기의 새 세션을 만들어 로그인 응답을 돌려준다. */
export async function issueSession(ctx: AppContext, userId: string, device: DeviceInfo, method: SessionMethod) {
  const { db, config, now } = ctx;
  const { id: deviceId, model, appVersion } = device;
  const at = new Date(now());
  let closedCards: { userId: string; envs: Envelope[] } | null = null;
  const result = await db.transaction(async (tx) => {
    // 삭제 접수가 잠근 사용자 행을 기다렸다가 본다.
    const [owner] = await tx.select({ deletingAt: users.deletingAt }).from(users).where(eq(users.id, userId)).for('no key update');
    if (owner?.deletingAt) throw new ApiError(409, ACCOUNT_DELETING, '계정을 지우는 중이에요.');
    const [existing] = await tx.select().from(devices).where(eq(devices.id, deviceId)).limit(1);
    if (!existing) {
      await tx.insert(devices).values({ id: deviceId, userId, model, appVersion, lastSeenAt: at, signedInAt: at });
    } else if (existing.userId !== userId) {
      // 같은 기기에 다른 사람이 로그인했다: 기기를 넘기고, 앞사람의 세션·푸시 토큰·휴대폰 캘린더·데이터는 버린다.
      await tx.update(devices).set({ userId, model, appVersion, fcmToken: null, lastSeenAt: at, signedInAt: at }).where(eq(devices.id, deviceId));
      closedCards = { userId: existing.userId, envs: await disableCalendarDevice(tx, existing.userId, deviceId) };
      await tx.delete(phoneDataDevices).where(eq(phoneDataDevices.deviceId, deviceId));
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
    // 기기가 상한을 넘으면 가장 오래 쓰지 않은 기기부터 로그아웃한다. 새 로그인은 막지 않는다.
    const others = await tx
      .select({ id: sessions.id, deviceId: devices.id })
      .from(sessions)
      .innerJoin(devices, eq(devices.id, sessions.deviceId))
      .where(and(eq(sessions.userId, userId), ne(sessions.id, sessionId), isNull(sessions.revokedAt), gt(sessions.expiresAt, at)))
      .orderBy(desc(devices.lastSeenAt), devices.id);
    const over = others.slice(Math.max(config.maxDevices - 1, 0));
    if (over.length > 0) {
      await tx.update(sessions).set({ revokedAt: at, endReason: 'limit' }).where(inArray(sessions.id, over.map((o) => o.id)));
      await tx.update(devices).set({ fcmToken: null }).where(inArray(devices.id, over.map((o) => o.deviceId)));
      await tx.delete(trustedDevices).where(and(eq(trustedDevices.userId, userId), inArray(trustedDevices.deviceId, over.map((o) => o.deviceId))));
    }
    return { sessionId, refresh, replaced, over: over.map((o) => o.id) };
  });
  const cut = closedCards as { userId: string; envs: Envelope[] } | null;
  for (const env of cut?.envs ?? []) await publishEnvelope(ctx.redis, cut!.userId, env);
  await cutLive(db, ctx.redis, [...new Set(result.replaced.map((r) => r.userId))]);
  // 같은 사람의 다시 로그인은 닫지 않는다: 앱이 새 토큰을 저장하기 전에 닫히면 옛 갱신 토큰이 거절돼 로그아웃된다.
  await publishSessionCut(ctx.redis, result.replaced.filter((r) => r.userId !== userId).map((r) => r.id));
  if (result.over.length > 0) {
    await publishSessionCut(ctx.redis, result.over);
    await cutLive(db, ctx.redis, [userId]);
    await closeCutCalls(ctx, userId, { only: result.over });
    await clearTransfer(ctx.redis, userId);
  }
  // 번호만으로 들어온 새 로그인은 다른 기기에 알린다(명세 21 §16.27).
  if (method === 'phone') {
    await ctx.noticeQueue.add('login', { kind: 'new_login', userId }).catch((e: unknown) => console.error(JSON.stringify({ event: 'login_notice_enqueue_failed', error: (e as Error).name })));
  }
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
