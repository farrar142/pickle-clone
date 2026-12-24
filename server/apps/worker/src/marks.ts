// 명세 08 §10 의 두 표시(오염, 「PC 파일 읽음」). 켜기만 하고 끄지 않는다.
import { and, desc, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { cards, messages, nextOutside, nextOutsideSql, tasks, type Db, type DbExecutor } from '@pickle/db';

export interface Marks {
  tainted: boolean;
  pcRead: boolean;
  /**
   * 실린 바깥 글 가운데 가장 새것의 번호(읽은 때 ms, 뒤로 가지 않는다). 폰이 어디까지 풀었는지 이 값으로 센다.
   * 물려받을 때는 그대로 옮긴다: 새로 찍으면 푼 글을 새 글로 보고 다시 묻는다.
   */
  outsideAt: number | null;
}

export const NO_MARKS: Marks = { tainted: false, pcRead: false, outsideAt: null };

/** 지금 바깥 글을 새로 읽었다. */
export const readNow = async (db: DbExecutor): Promise<Marks> => ({ tainted: true, pcRead: false, outsideAt: await nextOutside(db) });

const newest = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b));

export const joinMarks = (a: Marks, b: Marks): Marks => ({ tainted: a.tainted || b.tainted, pcRead: a.pcRead || b.pcRead, outsideAt: newest(a.outsideAt, b.outsideAt) });

/** 새 행에 넣을 값. 켜진 것만 담고, 번호를 모르는 바깥 글은 새것으로 친다(더 묻는 쪽). */
export const markColumns = (m: Marks): { tainted?: true; pcRead?: true; outsideAt?: number | SQL<number> } => ({
  ...(m.tainted ? { tainted: true, outsideAt: m.outsideAt ?? nextOutsideSql } : {}),
  ...(m.pcRead ? { pcRead: true } : {}),
});

/** 있는 행에 더할 값: 켜진 표시를 끄지 않고 번호를 뒤로 돌리지 않는다. */
export const markUpdate = (column: AnyPgColumn, m: Marks): { tainted?: true; pcRead?: true; outsideAt?: SQL } => {
  const { outsideAt, ...marks } = markColumns(m);
  return { ...marks, ...(outsideAt === undefined ? {} : { outsideAt: sql`greatest(${column}, (${outsideAt})::bigint)` }) };
};

/** 서버 컴퓨터·연결의 도구 가운데 바깥에서 온 글을 읽는 것(서버 컴퓨터에는 파일을 다시 읽는 도구가 없다). PC 도구의 표시는 PC 가 알려 준다. */
export const readsOutside = (tool: string): boolean => tool.startsWith('browser_') || tool === 'look_up';

export async function markTask(db: DbExecutor, taskId: string, marks: Marks): Promise<void> {
  if (marks.tainted || marks.pcRead) await db.update(tasks).set(markUpdate(tasks.outsideAt, marks)).where(eq(tasks.id, taskId));
}

export async function taskMarks(db: DbExecutor, taskId: string): Promise<Marks> {
  const [t] = await db.select({ tainted: tasks.tainted, pcRead: tasks.pcRead, outsideAt: tasks.outsideAt }).from(tasks).where(eq(tasks.id, taskId));
  return t ?? NO_MARKS;
}

type Row = Pick<typeof messages.$inferSelect, 'kind' | 'body' | 'clientId' | 'tainted' | 'pcRead' | 'outsideAt' | 'createdAt'>;

/** 작업이 낸 말풍선의 작업. */
const TASK_BUBBLE = /^task-(?:final|failed|file):([0-9a-f-]{36})/;

/**
 * 모델에 실리는 말풍선들의 표시. 말풍선에 남긴 것, 메일·일정을 옮긴 말(`body.external`), 그리고 작업이 낸 말·카드는 그 작업의 지금 표시다.
 */
export async function historyMarks(db: Db, rows: readonly Row[]): Promise<Marks> {
  let marks = NO_MARKS;
  const taskIds = new Set<string>();
  const cardIds: string[] = [];
  for (const r of rows) {
    const body = r.body as { external?: unknown; cardId?: unknown };
    // 바깥 말풍선(`body.external`)의 번호는 그 말풍선이 온 때다.
    marks = joinMarks(marks, { tainted: r.tainted || !!body.external, pcRead: r.pcRead, outsideAt: body.external ? (r.outsideAt ?? r.createdAt.getTime()) : r.outsideAt });
    const of = TASK_BUBBLE.exec(r.clientId ?? '')?.[1];
    if (of) taskIds.add(of);
    if (r.kind === 'card' && typeof body.cardId === 'string') cardIds.push(body.cardId);
  }
  const fromCards = cardIds.length > 0 ? await db.select({ taskId: cards.taskId }).from(cards).where(inArray(cards.id, cardIds)) : [];
  for (const c of fromCards) if (c.taskId) taskIds.add(c.taskId);
  if (taskIds.size === 0) return marks;
  const marked = await db.select({ tainted: tasks.tainted, pcRead: tasks.pcRead, outsideAt: tasks.outsideAt }).from(tasks).where(and(inArray(tasks.id, [...taskIds]), or(eq(tasks.tainted, true), eq(tasks.pcRead, true))));
  return marked.reduce(joinMarks, marks);
}

/** 대화의 최근 말풍선 `limit` 개의 표시. */
export async function recentMarks(db: Db, userId: string, limit: number): Promise<Marks> {
  return historyMarks(db, await db.select().from(messages).where(eq(messages.userId, userId)).orderBy(desc(messages.seq)).limit(limit));
}
