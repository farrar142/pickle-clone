import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { authCodes, authIdentities, authTickets, devices, passwordCredentials, pcPairings, pcs, permissionRequests, sessions, tasks, trustedDevices, users, vaultKeys, calls, type DbExecutor } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, closeCall, publishSessionCut } from '@pickle/events';
import { revokeLoginState } from '@pickle/vault';
import type { Redis } from 'ioredis';
import type { AppContext } from '../app.js';
import { cutLive } from '../liveCut.js';

const STOPPED_TEXT = '로그인 정보가 바뀌어 그만뒀어요';

/**
 * 권한을 끊는 일과 새로 주는 일(로그인·비밀번호 확인 뒤의 쓰기·PC 등록)을 계정마다 한 줄로 세운다.
 * 주는 쪽은 잠근 뒤에 근거(비밀번호·세션·흐름)가 아직 살아 있는지 다시 본다.
 */
export async function lockUser(tx: DbExecutor, userId: string): Promise<void> {
  await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('no key update');
}

/**
 * 세션·푸시 토큰·믿는 기기·진행 중 로그인을 끊는다(명세 09 §5). `keepSessionId` 는 남긴다(로그인한 채 바꾸기).
 * 커밋한 뒤 `announceSignInCut` 을 부른다.
 */
export async function cutSignIns(tx: DbExecutor, userId: string, at: Date, keepSessionId?: string): Promise<string[]> {
  await lockUser(tx, userId);
  const kept = keepSessionId ? (await tx.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, keepSessionId)).limit(1))[0]?.deviceId : null;
  const revoked = await tx
    .update(sessions)
    .set({ revokedAt: at })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt), keepSessionId ? ne(sessions.id, keepSessionId) : undefined))
    .returning({ id: sessions.id });
  await tx.update(devices).set({ fcmToken: null }).where(and(eq(devices.userId, userId), kept ? ne(devices.id, kept) : undefined));
  await tx.delete(trustedDevices).where(eq(trustedDevices.userId, userId));
  const [identity] = await tx.select({ subject: authIdentities.subject }).from(authIdentities).where(and(eq(authIdentities.userId, userId), eq(authIdentities.provider, 'password'))).limit(1);
  await tx.delete(authCodes).where(identity ? or(eq(authCodes.userId, userId), eq(authCodes.email, identity.subject)) : eq(authCodes.userId, userId));
  await tx.delete(authTickets).where(eq(authTickets.userId, userId));
  return revoked.map((r) => r.id);
}

export async function announceSignInCut(db: AppContext['db'], redis: Redis, userId: string, sessionIds: string[]): Promise<void> {
  await publishSessionCut(redis, sessionIds);
  await cutLive(db, redis, [userId]);
}

export async function setPasswordHash(tx: DbExecutor, userId: string, passwordHash: string, at: Date): Promise<void> {
  await tx.update(passwordCredentials).set({ passwordHash, updatedAt: at }).where(eq(passwordCredentials.userId, userId));
}

/** 재설정 때 로그인 밖의 권한까지 끊는다: PC, 금고의 위임 기한, 도는 작업. 커밋한 뒤 `announceAccountCut` 을 부른다. */
export async function cutGrants(tx: DbExecutor, userId: string, at: Date): Promise<string[]> {
  const gone = await tx.update(pcs).set({ revokedAt: at }).where(and(eq(pcs.userId, userId), isNull(pcs.revokedAt))).returning({ id: pcs.id });
  // 승인했지만 PC 가 아직 가져가지 않은 등록.
  await tx.delete(pcPairings).where(sql`${pcPairings.approval}->>'userId' = ${userId}`);
  await tx.update(vaultKeys).set({ accessUntil: at }).where(eq(vaultKeys.userId, userId));
  await tx
    .update(tasks)
    .set({ interrupt: { kind: 'cancel', texts: [] } })
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, ['queued', 'provisioning', 'running', 'awaiting_permission']), sql`coalesce(${tasks.interrupt}->>'kind', '') <> 'sealed'`));
  return gone.map((p) => p.id);
}

export async function announceAccountCut(ctx: AppContext, userId: string, pcIds: string[]): Promise<void> {
  const { db, redis } = ctx;
  for (const id of pcIds) await ctx.pcHub?.revoke(userId, id);
  // 붙어 있는 통화는 세션을 끊어도 남는다.
  const { rooms } = ctx;
  if (rooms) {
    const live = await db.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), ne(calls.status, 'ended')));
    for (const c of live) await closeCall({ db, redis, rooms }, c.id, 'user', ctx.now()).catch((e: unknown) => console.error(JSON.stringify({ event: 'call_close_failed', error: (e as Error).name })));
  }
  await revokeLoginState(redis, userId);
  // 지우기가 실패해도 worker 의 1분 정리가 위임 기한을 보고 지운다.
  await ctx.vault?.loginStates.delete({ userId }).catch((e: unknown) => console.error(JSON.stringify({ event: 'login_state_delete_failed', error: (e as Error).name })));

  // 답을 기다리는 작업은 요청을 거절로 닫아 깨운다. 깨어난 작업은 멈춤을 보고 끝낸다.
  const open = await db.select({ id: permissionRequests.id, taskId: permissionRequests.taskId, kind: permissionRequests.kind }).from(permissionRequests).where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open')));
  for (const r of open) {
    const envs = await db.transaction(async (tx) => {
      const [locked] = await tx.select({ status: permissionRequests.status }).from(permissionRequests).where(eq(permissionRequests.id, r.id)).for('update');
      if (locked?.status !== 'open') return null;
      return applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId: r.taskId!, optionId: null, answerText: STOPPED_TEXT, answeredBy: 'chat', declined: true, system: true, at: new Date(ctx.now()) }, async () => null);
    });
    if (!envs) continue;
    await announcePermissionAnswer(redis, { userId, taskId: r.taskId!, requestId: r.id, envs });
    if (r.kind !== 'takeover') await ctx.computerQueue.enqueueResume(r.taskId!, userId, r.id).catch((e: unknown) => console.error(JSON.stringify({ event: 'resume_enqueue_failed', error: (e as Error).name })));
  }
}
