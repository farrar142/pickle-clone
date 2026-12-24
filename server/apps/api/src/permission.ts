import { and, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { cards, permissionRequests, tasks, type Db } from '@pickle/db';
import type { ComputerQueue } from './app.js';
import { announcePermissionAnswer, applyPermissionAnswerTx, declinesOption, patchCardTx, postMessageTx, publishEnvelope, type Envelope } from '@pickle/events';
import { answerBubbleText } from '@pickle/protocol';

export { ANSWERED_LABEL } from '@pickle/events';

export type AnswerResult = 'ok' | 'permission_not_found' | 'permission_closed' | 'invalid_option';

/**
 * 버튼 답을 확정한다(둘째 조각 명세 §7): 요청·내 말풍선·허락 카드·작업 카드를 한 트랜잭션에 쓰고, 커밋 뒤 기다리는 job 을 깨운다.
 * 같은 답의 재전송은 조용히 성공이고, 남의 요청과 없는 요청은 구별하지 않는다.
 */
export async function answerPermission(deps: { db: Db; redis: Redis; now: () => number; computerQueue?: ComputerQueue }, o: { userId: string; requestId: string; optionId: string }): Promise<AnswerResult> {
  const { db, redis } = deps;
  const { userId, requestId, optionId } = o;
  const out = await db.transaction(async (tx): Promise<{ result: AnswerResult; taskId?: string; envs?: Envelope[]; ignored?: Envelope }> => {
    const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.userId, userId))).for('update').limit(1);
    // 입력 대기는 버튼으로 답하지 않는다(셋째 조각 명세 §8).
    if (!r || r.kind !== 'permission') return { result: 'permission_not_found' };
    const option = (r.options as Array<{ id: string; label: string }>).find((x) => x.id === optionId);
    if (!option) return { result: 'invalid_option' };
    if (r.status === 'answered') {
      if (r.optionId === optionId) return { result: 'ok' };
      // 채팅 말에 밀린 눌림은 말없이 버리지 않는다(둘째 조각 명세 §6): 카드에 남긴다.
      if (r.answeredBy !== 'chat') return { result: 'permission_closed' };
      const [card] = await tx.select({ id: cards.id, state: cards.state }).from(cards).where(eq(cards.requestId, requestId)).for('update');
      if (!card || (card.state as { ignoredTap?: string }).ignoredTap === option.label) return { result: 'permission_closed' };
      const patched = await patchCardTx(tx, { userId, cardId: card.id, ops: [{ op: 'add', path: '/ignoredTap', value: option.label }] });
      return { result: 'permission_closed', ignored: patched.env };
    }
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
    if (task?.status !== 'awaiting_permission') return { result: 'permission_closed' };
    const envs = await applyPermissionAnswerTx(tx, { userId, requestId, taskId: r.taskId, optionId, answerText: option.label, answeredBy: 'button', declined: declinesOption(r.options, optionId), at: new Date(deps.now()) }, async () =>
      (await postMessageTx(tx, { userId, role: 'user', kind: 'text', body: { text: answerBubbleText({ title: r.title, rows: r.rows as Array<{ label: string; value: string }>, options: r.options as Array<{ id: string; label: string; declines?: boolean }> }, option.label), permission: { requestId, optionId } }, clientId: `perm:${requestId}` })).env,
    );
    return { result: 'ok', taskId: r.taskId, envs };
  });
  if (out.ignored) await publishEnvelope(redis, userId, out.ignored);
  if (out.envs) {
    await announcePermissionAnswer(redis, { userId, taskId: out.taskId!, requestId, envs: out.envs });
    // 컨테이너를 이미 내렸으면 이 job 이 잇는다. 못 넣어도 답은 확정됐고 worker 의 1분 정리가 다시 넣는다.
    await deps.computerQueue?.enqueueResume(out.taskId!, userId, requestId).catch((e) => console.error('[api] 재개 job 을 넣지 못했다', { taskId: out.taskId }, e));
  }
  return out.result;
}
