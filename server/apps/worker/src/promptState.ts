import { and, asc, eq } from 'drizzle-orm';
import { permissionRequests, pickles, tasks, type Db } from '@pickle/db';
import type { OpenPermission } from '@pickle/agent';
import { listRules } from './settings.js';

export interface WaitingPermission extends OpenPermission {
  taskId: string;
  task: string;
}

/** 답을 기다리는(작업이 허락 대기인) 요청들. */
export async function openPermissions(db: Db, userId: string): Promise<WaitingPermission[]> {
  const rows = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, task: tasks.title, title: permissionRequests.title, options: permissionRequests.options, rows: permissionRequests.rows })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'), eq(tasks.status, 'awaiting_permission')))
    .orderBy(asc(permissionRequests.createdAt));
  return rows.map((r) => ({ ...r, task: r.task ?? '작업', options: r.options as OpenPermission['options'], rows: r.rows as OpenPermission['rows'] }));
}

/** 시스템 프롬프트에서 모델을 부를 때마다 DB 에서 다시 읽는 값(둘째 조각 명세 §6). */
export async function promptState(db: Db, userId: string) {
  const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
  const waiting = await openPermissions(db, userId);
  return {
    pickleName: p?.name ?? '피클',
    autonomy: p?.autonomy,
    rules: await listRules(db, userId),
    waiting: waiting.map((w) => ({ task: w.task, title: w.title, options: w.options.map((o) => o.label) })),
    open: waiting,
  };
}
