// MCP 허락 카드(명세 18 §9): 요청 행의 선택지에 고정한 값을 읽고, 쓸 수 없게 된 카드를 만료한다.
import { and, eq, sql } from 'drizzle-orm';
import { cards, permissionRequests } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, patchCard } from '@pickle/events';
import type { FeatureDeps, ToolConfirm } from '../base/feature.js';

/** 끊은 연결의 카드에 남는 말. */
export const DISCONNECTED_TEXT = '연결을 끊었어요';
const CHANGED_TEXT = '도구가 바뀌어 만료했어요';

/** MCP 허락 카드면 고정한 값. 표시는 첫 선택지에 둔다(요청 행에만 남고 카드에는 싣지 않는다). */
export const mcpPinOf = (request: { kind: string; options: unknown }): ToolConfirm['pin'] | null =>
  (request.kind === 'permission' && (request.options as Array<{ mcp?: ToolConfirm['pin'] }>)[0]?.mcp) || null;

/** 승인 뒤 도구 정의가 달라진 것을 안 카드. */
export async function expireCard(deps: Pick<FeatureDeps, 'db' | 'redis'>, userId: string, requestId: string): Promise<void> {
  const [card] = await deps.db.select({ id: cards.id }).from(cards).where(eq(cards.requestId, requestId));
  if (!card) return;
  await patchCard(deps.db, deps.redis, {
    userId,
    cardId: card.id,
    ops: [
      { op: 'replace', path: '/answeredBy', value: 'expired' },
      { op: 'replace', path: '/answerText', value: CHANGED_TEXT },
      { op: 'add', path: '/resultText', value: CHANGED_TEXT },
      { op: 'add', path: '/result', value: 'no' },
    ],
  });
}

/** 연결이 없어진 서버의 대기 중 카드를 만료하고 작업에는 거절로 알려 이어 간다. */
export async function expireDisconnected(deps: FeatureDeps, userId: string, serverId: string): Promise<void> {
  const ofServer = and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'), sql`${permissionRequests.options}->0->'mcp'->>'serverId' = ${serverId}`);
  for (const { id } of await deps.db.select({ id: permissionRequests.id }).from(permissionRequests).where(ofServer)) {
    const out = await deps.db.transaction(async (tx) => {
      const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, id), ofServer)).for('update');
      if (!r?.taskId) return null;
      const envs = await applyPermissionAnswerTx(tx, { userId, requestId: id, taskId: r.taskId, optionId: null, answerText: DISCONNECTED_TEXT, answeredBy: 'expired', declined: true, system: true, at: deps.now() }, async () => null);
      return { taskId: r.taskId, envs };
    });
    if (!out) continue;
    await announcePermissionAnswer(deps.redis, { userId, requestId: id, ...out });
    await deps.queues.computerQueue.enqueueResume(out.taskId, userId, id);
  }
}
