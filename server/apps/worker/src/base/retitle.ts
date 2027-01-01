import { userLocale } from '@pickle/events';
import { and, asc, eq } from 'drizzle-orm';
import { cardTitle, logFailure, retitleSource, suggestRetitle, type ModelRouter, type RetitleEvent } from '@pickle/agent';
import { cards, permissionRequests, tasks, type Db } from '@pickle/db';
import type { PatchOp } from '@pickle/protocol';

export const RETITLE_TIMEOUT_MS = 10_000;

/**
 * 채팅 말로 내용이 바뀐 작업의 제목을 다시 짓는다(둘째 조각 명세 §4). `done` 은 작업을 마치며 낸 답이다.
 * 바뀌었으면 `tasks.title` 과 `task.title` 을 고치고 카드에 붙일 연산을 돌려준다.
 * 마지막 허락 카드에 버튼·선택지로 답한 작업(카드에서 만든 제목이 맞다), 제목 모델이 실패하거나 같은 제목을 낸 작업은 빈 배열.
 */
export async function retitleOps(deps: { db: Db; router: ModelRouter; redact?: (text: string) => Promise<string> }, task: { id: string; title: string | null }, done?: string): Promise<PatchOp[]> {
  const asked = await deps.db.select().from(permissionRequests).where(and(eq(permissionRequests.taskId, task.id), eq(permissionRequests.kind, 'permission'), eq(permissionRequests.choice, false))).orderBy(asc(permissionRequests.createdAt));
  const freeChat = (r: (typeof asked)[number]) => r.answeredBy === 'chat' && !r.optionId;
  if (!task.title || !asked.length || !freeChat(asked.at(-1)!)) return [];
  // 그만두라는 말은 내용을 바꾼 것이 아니다: 제목 모델에 주면 「주문 취소」가 됐다(#298).
  const [closed] = await deps.db.select({ state: cards.state }).from(cards).where(eq(cards.requestId, asked.at(-1)!.id));
  if ((closed?.state as { declined?: boolean } | undefined)?.declined) return [];
  const events: RetitleEvent[] = asked.flatMap((r) => [
    { kind: 'asked' as const, title: r.title, rows: r.rows as Array<{ label: string; value: string }> },
    ...(r.answeredBy === 'chat' && r.answerText ? [{ kind: 'said' as const, text: r.answerText }] : []),
  ]);
  if (done) events.push({ kind: 'done', answer: done });
  const [own] = await deps.db.select({ userId: tasks.userId }).from(tasks).where(eq(tasks.id, task.id));
  const screen = own && (await userLocale(deps.db, own.userId));
  const title = await suggestRetitle(deps.router, retitleSource(task.title, events), AbortSignal.timeout(RETITLE_TIMEOUT_MS), screen).catch((e) => (logFailure('task_retitle_failed', { taskId: task.id }, e), ''));
  return setTitle(deps, task, deps.redact ? await deps.redact(title) : title);
}

/** 허락 카드를 띄울 때 작업 제목을 카드의 제목에 맞춘다(둘째 조각 명세 §4). 모델을 다시 부르지 않는다. */
export async function cardTitleOps(deps: { db: Db }, task: { id: string; title: string | null }, card: { emoji: string; title: string }): Promise<PatchOp[]> {
  return setTitle(deps, task, cardTitle(card.emoji, card.title));
}

async function setTitle(deps: { db: Db }, task: { id: string; title: string | null }, title: string): Promise<PatchOp[]> {
  if (!title || title === task.title) return [];
  await deps.db.update(tasks).set({ title }).where(eq(tasks.id, task.id));
  task.title = title;
  return [{ op: 'replace', path: '/title', value: title }];
}

/**
 * 닫힌 허락 카드가 있는 작업. 작업 줄은 그 카드 위에 있어, 끝나기 전에는 제목을 바꾸지 않는다(#285):
 * 바꾸면 닫힌 「1개」 카드 위가 「3개」가 돼 다른 일이 섞인 것처럼 읽혔다. 지금 기다리는 것은 새 카드의 제목이 말한다.
 */
export async function hasClosedCard(db: Db, taskId: string): Promise<boolean> {
  const rows = await db.select({ id: permissionRequests.id }).from(permissionRequests).where(and(eq(permissionRequests.taskId, taskId), eq(permissionRequests.kind, 'permission'), eq(permissionRequests.choice, false), eq(permissionRequests.status, 'answered'))).limit(1);
  return rows.length > 0;
}
