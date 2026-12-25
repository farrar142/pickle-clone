/** 작업을 어느 엔진이 돌리는가(`tasks.engine`). 처음 집을 때 정해 적고 끝까지 같은 것을 쓴다. */
import { eq } from 'drizzle-orm';
import { taskSteps, type Db } from '@pickle/db';

export const LOOP_ENGINE = 'loop';
export const GRAPH_ENGINE = 'graph';

/** `TASK_GRAPH_USER_IDS`: 비면 코드의 기본값(graph), `off` 면 모두 loop, `*` 면 모두 graph, 그 밖에는 적힌 사용자만 graph. */
export function engineOf(graphUsers: readonly string[], userId: string): string {
  if (graphUsers.includes('off')) return LOOP_ENGINE;
  return graphUsers.length === 0 || graphUsers.includes('*') || graphUsers.includes(userId) ? GRAPH_ENGINE : LOOP_ENGINE;
}

/** 엔진이 비어 있는데 이미 돌던 작업은 loop 가 돌던 것이다. */
export async function engineFor(db: Db, graphUsers: readonly string[], task: { id: string; userId: string; engine: string | null; resume: unknown }): Promise<string> {
  if (task.engine) return task.engine;
  if (task.resume) return LOOP_ENGINE;
  const [step] = await db.select({ seq: taskSteps.seq }).from(taskSteps).where(eq(taskSteps.taskId, task.id)).limit(1);
  return step ? LOOP_ENGINE : engineOf(graphUsers, task.userId);
}
