// 로그인 카드의 「이어서 로그인」(명세 11 §10): 고정 글로 보통 작업을 시작하고, 그 작업이 그 사이트의 로그인 상태를 남기면 다시 확인한다.
import { DEFAULT_PROVIDER } from '@pickle/agent';
import { registrableDomain } from '@pickle/computer';
import { automations, permissionRequests, tasks, type Db } from '@pickle/db';
import { declinesOption, isSuspended, postMessage, ScheduleError, triggerOf, updateAutomation, usageNow, usageStanding } from '@pickle/events';
import { usageExhaustedText } from '@pickle/protocol';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { FeatureDeps } from '../base/feature.js';
import { markColumns } from '../base/marks.js';
import { openRunTask } from '../schedule/taskRun.js';
import { ACTIVE_STATUSES } from '../task/taskState.js';
import { automationMarks } from '../base/automationMarks.js';

export const loginTaskText = (url: string): string => `${url} 에 로그인해 줘. 로그인되면 더 하지 말고 끝내 줘.`;

const stopped = and(eq(automations.state, 'paused'), inArray(automations.pausedReason, ['login', 'code']), isNull(automations.deletedAt));

export async function startLogin(deps: FeatureDeps, o: { userId: string; automationId: string }): Promise<void> {
  // 소진이면 새 작업을 만들지 않고 언제 다시 되는지 알린다(명세 21 §3).
  const now = deps.now();
  if (await isSuspended(deps.db, o.userId)) return;
  if ((await usageStanding(deps.db, o.userId, now)) !== 'ok') {
    const { resetAt, period } = await usageNow(deps.db, o.userId, now);
    await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: usageExhaustedText(resetAt, now, period) }, clientId: `usage-login:${o.automationId}:${resetAt.getTime()}` });
    return;
  }
  const made = await deps.db.transaction(async (tx) => {
    const [a] = await tx.select().from(automations).where(and(eq(automations.id, o.automationId), eq(automations.userId, o.userId), stopped)).for('update');
    if (!a) return null;
    const trigger = triggerOf(a);
    if (trigger.type !== 'web') return null;
    const title = `로그인: ${a.title}`;
    const [open] = a.loginTaskId ? await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.id, a.loginTaskId), inArray(tasks.status, [...ACTIVE_STATUSES]))) : [];
    // 두 번 눌러도 작업은 하나다.
    if (open) return { taskId: open.id, title };
    const provider = deps.router?.providerFor?.(o.userId) ?? DEFAULT_PROVIDER;
    const [task] = await tx
      .insert(tasks)
      .values({ userId: o.userId, title, status: 'queued', ...markColumns(automationMarks(a)), handoff: { provider, messages: [{ role: 'user', content: loginTaskText(trigger.url) }], calls: [] } })
      .returning({ id: tasks.id });
    await tx.update(automations).set({ loginTaskId: task!.id }).where(eq(automations.id, a.id));
    return { taskId: task!.id, title };
  });
  if (made) await openRunTask(deps, { userId: o.userId, ...made });
}

/** 사용자가 카드를 그만뒀거나 넘겨받기를 거절한 작업. */
async function declined(db: Db, taskId: string): Promise<boolean> {
  const rows = await db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
  return rows.some((r) => (r.kind === 'vault' ? (r.vault as { result?: string } | null)?.result === 'dismissed' : r.optionId !== null && declinesOption(r.options, r.optionId)));
}

/** 작업이 `domain` 의 로그인 상태를 남겼다. 그 작업을 기다리던 지켜보기를 다시 켠다(확인중으로 돌아간다). */
export async function resumeAfterLogin(deps: { db: Db; redis: Redis; now: () => Date }, o: { userId: string; taskId: string; domain: string }): Promise<void> {
  const { db } = deps;
  const rows = await db.select().from(automations).where(and(eq(automations.userId, o.userId), eq(automations.loginTaskId, o.taskId), stopped));
  for (const a of rows) {
    const trigger = triggerOf(a);
    if (trigger.type !== 'web' || registrableDomain(new URL(trigger.url).hostname) !== o.domain || (await declined(db, o.taskId))) continue;
    try {
      await updateAutomation(db, deps.redis, { userId: o.userId, id: a.id, version: a.version, state: 'on' }, deps.now());
    } catch (e) {
      // 그사이 고쳤거나 켠 것이 다 찼으면 멈춘 채 둔다.
      if (!(e instanceof ScheduleError)) throw e;
    }
  }
}
