// 네이버 메일 설정 맡기기 작업(명세 21 §10).
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { DEFAULT_PROVIDER } from '@pickle/agent';
import { tasks, users, type Db, type DbExecutor } from '@pickle/db';
import { createTaskCard, postMessage, type TaskCardState } from '@pickle/events';
import { NAVER_SETUP } from '@pickle/protocol';
import { ACTIVE_STATUSES } from '../task/taskState.js';
import { dropSealedSetup } from './setupSealed.js';

/** 사용자의 끝나지 않은 설정 작업. 둘을 함께 돌리지 않는다. */
export async function activeNaverSetup(db: DbExecutor, userId: string): Promise<string | null> {
  const [task] = await db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, [...ACTIVE_STATUSES]), sql`${tasks.handoff}->'calls'->0->>'name' = ${NAVER_SETUP}`))
    .limit(1);
  return task?.id ?? null;
}

const SETUP_TITLE = '네이버 메일 설정';

/**
 * 설정 작업과 그 카드를 만든다. 실행은 부른 쪽이 줄 세운다. 이미 끝나지 않은 것이 있으면 새로 만들지 않고
 * 그 id 를 `created: false` 로 돌려준다. 사용자 행을 잠가 연달아 누른 것이 둘이 되지 않게 한다.
 */
export async function createNaverSetup(deps: { db: Db; redis: Redis }, o: { userId: string; connectionId: string | null; publicKey: string }): Promise<{ taskId: string; publicKey: string; created: boolean }> {
  const handoff = { provider: DEFAULT_PROVIDER, messages: [], calls: [{ id: NAVER_SETUP, name: NAVER_SETUP, input: { connectionId: o.connectionId, publicKey: o.publicKey } }] };
  const made = await deps.db.transaction(async (tx) => {
    await tx.select({ id: users.id }).from(users).where(eq(users.id, o.userId)).for('no key update');
    const active = await activeNaverSetup(tx, o.userId);
    if (active) {
      const [held] = await tx.select({ publicKey: sql<string>`${tasks.handoff}->'calls'->0->'input'->>'publicKey'` }).from(tasks).where(eq(tasks.id, active));
      return { taskId: active, publicKey: held!.publicKey, created: false };
    }
    const [task] = await tx.insert(tasks).values({ userId: o.userId, title: SETUP_TITLE, status: 'queued', handoff }).returning({ id: tasks.id });
    return { taskId: task!.id, publicKey: o.publicKey, created: true };
  });
  if (!made.created) return made;
  const state: TaskCardState = { title: SETUP_TITLE, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  try {
    await createTaskCard(deps.db, deps.redis, { userId: o.userId, taskId: made.taskId, state });
  } catch (e) {
    // 카드 없는 작업이 남으면 다음 설정을 막는다.
    await deps.db.delete(tasks).where(eq(tasks.id, made.taskId));
    throw e;
  }
  return made;
}

export const SETUP_LEFTOVER_TEXT = '네이버에 만들어진 「Pickle」 애플리케이션 비밀번호는 지워 주세요.';
export const SETUP_LEFTOVER_MAYBE_TEXT = '네이버에 「Pickle」 애플리케이션 비밀번호가 만들어졌을 수 있어요. 네이버에서 확인하고 있으면 지워 주세요.';

/** 휴대폰이 아직 받지 않은 설정을 그만둔다. 치운 것이 있으면 알리고 true. */
export async function giveUpSetup(deps: { db: Db; redis: Redis }, userId: string, taskId: string): Promise<boolean> {
  if (!(await dropSealedSetup(deps.redis, userId, taskId))) return false;
  await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text: '네이버 메일 설정을 그만뒀어요. 네이버에 만들어진 「Pickle」 애플리케이션 비밀번호는 지워 주세요.' }, clientId: `naver-setup-dropped:${taskId}` });
  return true;
}
