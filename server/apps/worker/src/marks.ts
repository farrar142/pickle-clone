// 명세 08 §10 의 두 표시(오염, 「PC 파일 읽음」). 켜기만 하고 끄지 않는다.
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { cards, messages, tasks, type Db, type DbExecutor } from '@pickle/db';

export interface Marks {
  tainted: boolean;
  pcRead: boolean;
}

export const NO_MARKS: Marks = { tainted: false, pcRead: false };

export const joinMarks = (a: Marks, b: Marks): Marks => ({ tainted: a.tainted || b.tainted, pcRead: a.pcRead || b.pcRead });

/** 켜진 것만 담는다: 행을 고칠 때 켜진 표시를 끄지 않게. */
export const markColumns = (m: Marks): { tainted?: true; pcRead?: true } => ({ ...(m.tainted ? { tainted: true } : {}), ...(m.pcRead ? { pcRead: true } : {}) });

/** 서버 컴퓨터·연결의 도구 가운데 바깥에서 온 글을 읽는 것(서버 컴퓨터에는 파일을 다시 읽는 도구가 없다). PC 도구의 표시는 PC 가 알려 준다. */
export const readsOutside = (tool: string): boolean => tool.startsWith('browser_') || tool === 'look_up';

export async function markTask(db: DbExecutor, taskId: string, marks: Marks): Promise<void> {
  if (marks.tainted || marks.pcRead) await db.update(tasks).set(markColumns(marks)).where(eq(tasks.id, taskId));
}

export async function taskMarks(db: DbExecutor, taskId: string): Promise<Marks> {
  const [t] = await db.select({ tainted: tasks.tainted, pcRead: tasks.pcRead }).from(tasks).where(eq(tasks.id, taskId));
  return t ?? NO_MARKS;
}

type Row = Pick<typeof messages.$inferSelect, 'kind' | 'body' | 'clientId' | 'tainted' | 'pcRead'>;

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
    marks = joinMarks(marks, { tainted: r.tainted || !!body.external, pcRead: r.pcRead });
    const of = TASK_BUBBLE.exec(r.clientId ?? '')?.[1];
    if (of) taskIds.add(of);
    if (r.kind === 'card' && typeof body.cardId === 'string') cardIds.push(body.cardId);
  }
  const fromCards = cardIds.length > 0 ? await db.select({ taskId: cards.taskId }).from(cards).where(inArray(cards.id, cardIds)) : [];
  for (const c of fromCards) if (c.taskId) taskIds.add(c.taskId);
  if (taskIds.size === 0 || (marks.tainted && marks.pcRead)) return marks;
  const marked = await db.select({ tainted: tasks.tainted, pcRead: tasks.pcRead }).from(tasks).where(and(inArray(tasks.id, [...taskIds]), or(eq(tasks.tainted, true), eq(tasks.pcRead, true))));
  return marked.reduce(joinMarks, marks);
}

/** 대화의 최근 말풍선 `limit` 개의 표시. */
export async function recentMarks(db: Db, userId: string, limit: number): Promise<Marks> {
  return historyMarks(db, await db.select().from(messages).where(eq(messages.userId, userId)).orderBy(desc(messages.seq)).limit(limit));
}
