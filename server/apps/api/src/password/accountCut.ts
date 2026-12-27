import { and, eq } from 'drizzle-orm';
import { permissionRequests } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx } from '@pickle/events';
import { revokeLoginState } from '@pickle/vault';
import type { AppContext } from '../app.js';
import { closeCutCalls } from '../callCut.js';

const STOPPED_TEXT = '로그인 정보가 바뀌어 그만뒀어요';

/** `cutGrants` 를 커밋한 뒤 알린다. `account` 명령이 앱 전체를 끌어오지 않게 `cut.ts` 와 나눈다. */
export async function announceAccountCut(ctx: AppContext, userId: string, pcIds: string[]): Promise<void> {
  const { db, redis } = ctx;
  for (const id of pcIds) await ctx.pcHub?.revoke(userId, id);
  await closeCutCalls(ctx, userId, 'all');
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
