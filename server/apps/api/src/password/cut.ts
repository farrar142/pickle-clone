import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { adminSessions, authCodes, authIdentities, authTickets, devices, mfaChallenges, passwordCredentials, pcPairings, pcs, phoneCalls, recoveryCodes, sessions, tasks, trustedDevices, users, vaultKeys, type Db, type DbExecutor } from '@pickle/db';
import { cancelRequested, cutLive, publishSessionCut } from '@pickle/events';
import type { Redis } from 'ioredis';
import { ApiError } from '../http.js';
import { clearTransfer } from '../vaultTransfer.js';

/**
 * 권한을 끊는 일과 새로 주는 일(로그인·비밀번호 확인 뒤의 쓰기·PC 등록)을 계정마다 한 줄로 세운다.
 * 주는 쪽은 잠근 뒤에 근거(비밀번호·세션·흐름)가 아직 살아 있는지 다시 본다.
 */
export async function lockUser(tx: DbExecutor, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
}

/** 잠근 뒤에 다시 본다: 확인하는 사이에 끊긴 세션으로는 쓰지 못한다. */
export async function lockLiveSession(tx: DbExecutor, userId: string, sessionId: string): Promise<void> {
  await lockUser(tx, userId);
  const [live] = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt))).limit(1);
  if (!live) throw new ApiError(401, 'unauthorized', '로그인이 필요해요.');
}

/**
 * 세션·푸시 토큰·믿는 기기·진행 중 로그인을 끊는다(명세 09 §5). `keepSessionId` 는 남긴다(로그인한 채 바꾸기).
 * 관리자 세션은 남기지 않고 모두 끊는다(명세 24).
 * 커밋한 뒤 `announceSignInCut` 을 부른다.
 */
export async function cutSignIns(tx: DbExecutor, userId: string, at: Date, keepSessionId?: string): Promise<string[]> {
  await lockUser(tx, userId);
  const kept = keepSessionId ? (await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, keepSessionId)).limit(1))[0]?.deviceId : null;
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: at, endReason: 'protection' })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keepSessionId ? ne(sessions.id, keepSessionId) : undefined))
    .returning({ id: sessions.id });
  await tx.update(devices).set({ fcmToken: null }).where(and(eq(devices.userId, userId), kept ? ne(devices.id, kept) : undefined));
  await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
  await tx.delete(adminSessions).where(eq(adminSessions.userId, userId));
  const [identity] = await tx.select({ subject: authIdentities.subject }).from(authIdentities).where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'password'))).limit(1);
  await tx.delete(authCodes).where(identity ? or(eq(authCodes.userId, userId), eq(authCodes.email, identity.subject)) : eq(authCodes.userId, userId));
  await tx.delete(authTickets).where(eq(authTickets.userId, userId));
  await tx.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
  return revoked.map((r) => r.id);
}

export async function announceSignInCut(db: Db, redis: Redis, userId: string, sessionIds: string[]): Promise<void> {
  await publishSessionCut(redis, sessionIds);
  await clearTransfer(redis, userId);
  await cutLive(db, redis, [userId]);
}

export async function setPasswordHash(tx: DbExecutor, userId: string, passwordHash: string, at: Date): Promise<void> {
  await tx.update(passwordCredentials).set({ passwordHash, updatedAt: at }).where(eq(passwordCredentials.userId, userId));
}

/** 재설정 때 로그인 밖의 권한까지 끊는다: PC, 금고의 위임 기한, 도는 작업, 아직 울리지 않은 대행 전화(울리는 중·통화 중은 통화를 닫으며 끝난다). 커밋한 뒤 `announceAccountCut` 을 부른다. */
export async function cutGrants(tx: DbExecutor, userId: string, at: Date, o: { keepVault?: boolean } = {}): Promise<string[]> {
  const gone = await tx.update(pcs).set({ revokedAt: at }).where(and(eq(pcs.userId, userId), isNull(pcs.revokedAt))).returning({ id: pcs.id });
  // 승인했지만 PC 가 아직 가져가지 않은 등록.
  await tx.delete(pcPairings).where(sql`${pcPairings.approval}->>'userId' = ${userId}`);
  // 계정 삭제는 연결 권한을 취소한 뒤에 worker 가 금고를 닫는다(명세 16 §7).
  if (!o.keepVault) await tx.update(vaultKeys).set({ accessUntil: at }).where(eq(vaultKeys.userId, userId));
  // 허락 카드는 worker 의 정리가 닫는다.
  await tx.update(phoneCalls).set({ status: 'cancelled', endedAt: at }).where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, ['awaiting_approval', 'scheduled', 'queued'])));
  await tx
    .update(tasks)
    .set({ interrupt: { kind: 'cancel', texts: [] }, cancelRequestedAt: cancelRequested(at) })
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, ['queued', 'provisioning', 'running', 'awaiting_permission']), sql`coalesce(${tasks.interrupt}->>'kind', '') <> 'sealed'`));
  return gone.map((p) => p.id);
}

/**
 * 이메일 로그인을 지운다(`account remove-email`, 명세 09 §9). 비밀번호·복구 코드·믿는 기기·그 방법으로 연 세션을 함께 정리한다.
 * 다른 로그인 방법이 없으면 지우지 않고 null. 방식을 적기 전의 세션은 어느 것인지 몰라 함께 끊는다.
 * 커밋한 뒤 `announceSignInCut` 을 부른다.
 */
export async function removeEmailLogin(tx: DbExecutor, userId: string, email: string, at: Date): Promise<{ sessionIds: string[]; remaining: string[] } | null> {
  await lockUser(tx, userId);
  const identities = await tx.select({ provider: authIdentities.provider, email: authIdentities.email }).from(authIdentities).where(eq(authIdentities.userId, userId));
  const others = identities.filter((i) => i.provider !== 'password');
  if (others.length === 0 || others.length === identities.length) return null;
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: at, endReason: 'protection' })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), or(isNull(sessions.method), eq(sessions.method, 'password'))))
    .returning({ id: sessions.id, deviceId: sessions.deviceId });
  const deviceIds = revoked.flatMap((r) => (r.deviceId ? [r.deviceId] : []));
  if (deviceIds.length > 0) await tx.update(devices).set({ fcmToken: null }).where(and(eq(devices.userId, userId), inArray(devices.id, deviceIds)));
  await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
  await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await tx.delete(mfaChallenges).where(and(eq(mfaChallenges.userId, userId), eq(mfaChallenges.method, 'password')));
  await tx.delete(authCodes).where(or(eq(authCodes.userId, userId), eq(authCodes.email, email)));
  await tx.delete(passwordCredentials).where(eq(passwordCredentials.userId, userId));
  await tx.delete(authIdentities).where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'password')));
  const remaining = [...new Set(others.flatMap((i) => (i.email && i.email.toLowerCase() !== email ? [i.email] : [])))];
  return { sessionIds: revoked.map((r) => r.id), remaining };
}
