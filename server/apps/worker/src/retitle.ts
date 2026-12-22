import { asc, eq } from 'drizzle-orm';
import { logFailure, retitleSource, suggestRetitle, type ModelRouter, type RetitleEvent } from '@pickle/agent';
import { permissionRequests, tasks, type Db } from '@pickle/db';
import type { PatchOp } from '@pickle/protocol';

export const RETITLE_TIMEOUT_MS = 10_000;

/**
 * 채팅 말로 내용이 바뀐 작업의 제목을 다시 짓는다(둘째 조각 명세 §4). `done` 은 작업을 마치며 낸 답이다.
 * 바뀌었으면 `tasks.title` 과 `task.title` 을 고치고 카드에 붙일 연산을 돌려준다.
 * 버튼·선택지로만 답한 작업, 제목 모델이 실패하거나 같은 제목을 낸 작업은 빈 배열.
 */
export async function retitleOps(deps: { db: Db; router: ModelRouter }, task: { id: string; title: string | null }, done?: string): Promise<PatchOp[]> {
  const asked = await deps.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, task.id)).orderBy(asc(permissionRequests.createdAt));
  const freeChat = (r: (typeof asked)[number]) => r.answeredBy === 'chat' && !r.optionId;
  if (!task.title || !asked.some(freeChat)) return [];
  const events: RetitleEvent[] = asked.flatMap((r) => [
    { kind: 'asked' as const, title: r.title, rows: r.rows as Array<{ label: string; value: string }> },
    ...(r.answeredBy === 'chat' && r.answerText ? [{ kind: 'said' as const, text: r.answerText }] : []),
  ]);
  if (done) events.push({ kind: 'done', answer: done });
  const title = await suggestRetitle(deps.router, retitleSource(task.title, events), AbortSignal.timeout(RETITLE_TIMEOUT_MS)).catch((e) => (logFailure('task_retitle_failed', { taskId: task.id }, e), ''));
  if (!title || title === task.title) return [];
  await deps.db.update(tasks).set({ title }).where(eq(tasks.id, task.id));
  task.title = title;
  return [{ op: 'replace', path: '/title', value: title }];
}
