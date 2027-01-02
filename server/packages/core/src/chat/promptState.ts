import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, like, max, ne, or, sql } from 'drizzle-orm';
import { cards, messages, permissionRequests, permissionRules, pickles, taskSteps, tasks, type Db, notRewound } from '@pickle/db';
import type { TaskCardState } from '@pickle/events';
import type { OpenPermission } from '@pickle/agent';
import type { VaultRequestData } from '@pickle/vault';
import { openedAddresses } from '../base/address.js';
import { ACTIVE_STATUSES } from '../task/taskState.js';
import { listRules } from '../base/settings.js';
import { joinMarks, NO_MARKS, type Marks } from '../base/marks.js';
import { buttonCards } from './buttonCards.js';
import { optionLabelOf } from '../task/permission.js';
import { consentOf } from '../task/consent.js';
import { peerRecordText } from '../peer/task.js';
import { paysFor } from '../purchase/purchase.js';
import { askedLevelText, doneLineText, permissionOutcomeText } from '../base/texts.js';

export interface WaitingPermission extends OpenPermission {
  /** 물을 때의 자율 수준. */
  autonomy: string | null;
  taskId: string;
  task: string;
  /** 입력 대기: 채팅 말로는 그만두기·바꾸기만 닿는다. */
  input?: boolean;
  /** 직접 조작 대기다(입력 대기이기도 하다). 답이 아니라 작업에 전하는 말로만 닫는다. */
  takeover?: boolean;
  /** 로그인 입력 카드다. */
  login?: boolean;
  /** 카드 말풍선의 번호. */
  seq: number | null;
}

/** 답을 기다리는(작업이 허락 대기인) 요청들. */
export async function openPermissions(db: Db, userId: string): Promise<WaitingPermission[]> {
  const rows = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, task: tasks.title, title: permissionRequests.title, options: permissionRequests.options, rows: permissionRequests.rows, autonomy: permissionRequests.autonomy, kind: permissionRequests.kind, vault: permissionRequests.vault, choice: permissionRequests.choice, seq: messages.seq })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .leftJoin(cards, eq(cards.requestId, permissionRequests.id))
    .leftJoin(messages, and(eq(messages.id, cards.messageId), notRewound))
    .where(and(eq(permissionRequests.userId, userId), eq(permissionRequests.status, 'open'), eq(tasks.status, 'awaiting_permission'), isNull(tasks.peerErrandId)))
    .orderBy(asc(permissionRequests.createdAt));
  return rows.map(({ kind, vault, choice, ...r }) => ({ ...r, ...(choice ? { choice: true } : {}), ...(consentOf(r) ? { buttonOnly: true } : {}), ...(kind === 'vault' || kind === 'pc' ? { input: true } : {}), ...(kind === 'takeover' ? { input: true, takeover: true } : {}), ...((vault as VaultRequestData | null)?.form === 'login' ? { login: true } : {}), task: r.task ?? '작업', options: r.options as OpenPermission['options'], rows: r.rows as OpenPermission['rows'] }));
}

/** 문맥에 싣는 최근 허락의 수와 기간. */
const RECORD_LIMIT = 5;
const RECORD_AGE_MS = 24 * 60 * 60_000;

/**
 * 최근에 답을 받은 허락과 그 뒤에 한 일(명세 §6). 작업의 이력은 넘겨받은 때에서 멈춰 있어, 그 뒤에 다른 작업에서
 * 받은 허락과 결과는 여기로만 들어간다. [excludeTaskId] 의 것은 그 작업의 이력에 이미 있다.
 */
export /** 줄과 표시는 같은 질의 결과에서 낸다. 따로 고르면 실린 줄의 표시가 빠진다. */
async function permissionRecords(db: Db, userId: string, excludeTaskId?: string): Promise<{ lines: string[]; marks: Marks }> {
  const rows = await db
    .select({ request: permissionRequests, task: tasks.title, status: tasks.status, card: cards.state, tainted: tasks.tainted, outsideAt: tasks.outsideAt })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(
      and(
        eq(permissionRequests.userId, userId),
        eq(permissionRequests.status, 'answered'),
        eq(permissionRequests.kind, 'permission'),
        eq(permissionRequests.choice, false),
        isNull(tasks.peerErrandId),
        gt(permissionRequests.answeredAt, new Date(Date.now() - RECORD_AGE_MS)),
        ...(excludeTaskId ? [ne(permissionRequests.taskId, excludeTaskId)] : []),
      ),
    )
    .orderBy(desc(permissionRequests.answeredAt))
    .limit(RECORD_LIMIT);
  const marks = rows.reduce<Marks>(joinMarks, NO_MARKS);
  if (rows.length === 0) return { lines: [], marks };
  const taskIds = rows.map((r) => r.request.taskId);
  const steps = await db.select().from(taskSteps).where(and(inArray(taskSteps.taskId, taskIds), ne(taskSteps.tool, 'ask_permission'))).orderBy(asc(taskSteps.seq));
  const finals = await db
    .select({ clientId: messages.clientId, body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), inArray(messages.clientId, taskIds.map((id) => `task-final:${id}`))));
  const lines = rows.reverse().map(({ request, task, status, card }) =>
    permissionOutcomeText({
      title: request.title,
      autonomy: request.autonomy,
      rows: request.rows as Array<{ label: string; value: string }>,
      answer: request.answerText ?? '',
      answeredBy: request.answeredBy,
      answeredAt: request.answeredAt,
      optionLabel: optionLabelOf(request),
      task: task ?? '작업',
      status,
      declined: (card as TaskCardState | null)?.declined === true,
      declinedText: (card as TaskCardState | null)?.declinedText,
      steps: steps.filter((s) => s.taskId === request.taskId && s.startedAt !== null && s.startedAt >= request.answeredAt!).map((s) => s.label),
      result: (finals.find((f) => f.clientId === `task-final:${request.taskId}`)?.body as { text?: string } | undefined)?.text,
    }),
  );
  return { lines, marks };
}

/** 한 일 목록에 싣는 작업의 수. */
export const DONE_LIMIT = 30;

/**
 * 지난 24시간의 작업 전부를 한 줄씩(명세 §6). 대화 이력의 말 개수 창과 따로 둔다: 창 밖으로 밀린 주문을 「기록에 없다」고 했다(#201).
 * `hidden` 은 목록에 담지 못한 더 앞의 작업 수다.
 */
export async function doneWork(db: Db, userId: string): Promise<{ lines: string[]; hidden: number }> {
  const rows = await db
    .select({ id: tasks.id, peerErrandId: tasks.peerErrandId, title: tasks.title, status: tasks.status, at: tasks.queuedAt, finishedAt: tasks.finishedAt, card: cards.state })
    .from(tasks)
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(and(eq(tasks.userId, userId), gt(tasks.queuedAt, new Date(Date.now() - RECORD_AGE_MS))))
    .orderBy(desc(tasks.queuedAt))
    .limit(DONE_LIMIT);
  const [total] = await db.select({ n: count() }).from(tasks).where(eq(tasks.userId, userId));
  const hidden = total!.n - rows.length;
  if (rows.length === 0) return { lines: [], hidden };
  const ids = rows.map((r) => r.id);
  const requests = await db.select().from(permissionRequests).where(and(inArray(permissionRequests.taskId, ids), eq(permissionRequests.kind, 'permission'), eq(permissionRequests.choice, false))).orderBy(asc(permissionRequests.createdAt));
  // 결제한 때: 구매를 실은 확인 카드나 결제를 묻는 허락의 승인을 쓴 시각(#307).
  const spent = await db.select().from(permissionRequests).where(and(inArray(permissionRequests.taskId, ids), isNotNull(permissionRequests.spentAt)));
  const paid = spent.filter((q) => (q.kind === 'vault' ? !!(q.vault as VaultRequestData).purchase : paysFor([q.title, optionLabelOf(q) ?? ''])));
  const finals = await db
    .select({ clientId: messages.clientId, body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), inArray(messages.clientId, ids.map((id) => `task-final:${id}`))));
  const lines = rows.reverse().map((r) =>
    // 부탁 작업은 상태만 남긴다(명세 05 §8).
    r.peerErrandId ? peerRecordText(r.title ?? '부탁', r.status, r.card as TaskCardState | null) : doneLineText({
      at: r.at,
      task: r.title ?? '작업',
      status: r.status,
      declined: (r.card as TaskCardState | null)?.declined === true,
      unable: (r.card as TaskCardState | null)?.unable === true,
      declinedText: (r.card as TaskCardState | null)?.declinedText,
      receipts: (r.card as TaskCardState | null)?.receipts,
      finishedAt: r.finishedAt,
      paidAt: paid.filter((q) => q.taskId === r.id).map((q) => q.spentAt!),
      permissions: requests.filter((q) => q.taskId === r.id).map((q) => ({ title: q.title, autonomy: q.autonomy, status: q.status, answer: q.answerText ?? '', answeredBy: q.answeredBy, answeredAt: q.answeredAt, optionLabel: optionLabelOf(q) })),
      result: (finals.find((f) => f.clientId === `task-final:${r.id}`)?.body as { text?: string } | undefined)?.text,
    }),
  );
  return { lines, hidden };
}

/** 주소를 고를 때 살피는 `browser_open` 기록(같은 주소는 하나로)의 수. */
const OPEN_SCAN_LIMIT = 200;

/**
 * 전에 연 주소(명세 §6). 말 개수 창·24시간과 따로 둔다: 주소를 말한 메시지가 창 밖으로 밀리면 모델에는
 * 단계 줄의 호스트 이름만 남아 포트를 뺀 주소를 열었다(#212).
 */
async function visitedAddresses(db: Db, userId: string): Promise<string[]> {
  const url = sql<string | null>`${taskSteps.input}->>'url'`;
  const steps = await db
    .select({ url, label: taskSteps.label })
    .from(taskSteps)
    .innerJoin(tasks, eq(tasks.id, taskSteps.taskId))
    .where(and(eq(tasks.userId, userId), isNull(tasks.peerErrandId), eq(taskSteps.tool, 'browser_open'), sql`coalesce(${url}, '') not like '%search.naver.com/search.naver%'`))
    .groupBy(url, taskSteps.label)
    .orderBy(desc(max(taskSteps.startedAt)))
    .limit(OPEN_SCAN_LIMIT);
  return openedAddresses(steps);
}

/**
 * 허락 카드가 뜬 뒤에 대화 차례의 답이 이미 나간 요청. 상기는 그 첫 답에서 한 번이면 된다:
 * 서버가 가르지 않으면 모델은 앞선 안내를 따라 거의 모든 답에 「카드에서 골라 주세요」를 붙였다(#216).
 */
async function repliedSince(db: Db, userId: string, requestIds: string[]): Promise<Set<string>> {
  if (requestIds.length === 0) return new Set();
  const bubbles = await db
    .select({ requestId: cards.requestId, seq: messages.seq })
    .from(cards)
    .innerJoin(messages, and(eq(messages.id, cards.messageId), notRewound))
    .where(inArray(cards.requestId, requestIds));
  const [last] = await db
    .select({ seq: max(messages.seq) })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'), or(like(messages.clientId, 'turn:%'), like(messages.clientId, 'call:%:reply'))));
  return new Set(bubbles.filter((b) => (last?.seq ?? 0) > (b.seq ?? Infinity)).map((b) => b.requestId!));
}

/**
 * 시스템 프롬프트에 실리는 적어 둔 글의 표시(명세 08 §10): 예외, 그리고 「최근 허락」·「한 일」·대기·도는 작업 줄을 낸 작업.
 * 부탁 작업은 상태만 싣기에 뺀다.
 */
export async function promptMarks(db: Db, userId: string, records?: { marks: Marks }): Promise<Marks> {
  const since = new Date(Date.now() - RECORD_AGE_MS);
  const done = db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, userId), gt(tasks.queuedAt, since))).orderBy(desc(tasks.queuedAt)).limit(DONE_LIMIT);
  const shown = records ?? (await permissionRecords(db, userId));
  const fromTasks = await db
    .select({ tainted: tasks.tainted, outsideAt: tasks.outsideAt })
    .from(tasks)
    .where(and(eq(tasks.userId, userId), isNull(tasks.peerErrandId), eq(tasks.tainted, true), or(inArray(tasks.id, done), inArray(tasks.status, [...ACTIVE_STATUSES]))));
  const fromRules = await db
    .select({ tainted: permissionRules.tainted, outsideAt: permissionRules.outsideAt })
    .from(permissionRules)
    .where(and(eq(permissionRules.userId, userId), eq(permissionRules.tainted, true)));
  return [...fromTasks, ...fromRules].reduce(joinMarks, shown.marks);
}

/** 시스템 프롬프트에서 모델을 부를 때마다 DB 에서 다시 읽는 값(둘째 조각 명세 §6). */
export async function promptState(db: Db, userId: string, taskId?: string, o: { originsOnly?: boolean } = {}) {
  const [p] = await db.select().from(pickles).where(eq(pickles.userId, userId)).limit(1);
  const waiting = await openPermissions(db, userId);
  const reminded = await repliedSince(db, userId, waiting.map((w) => w.requestId));
  const records = await permissionRecords(db, userId, taskId);
  return {
    pickleName: p?.name ?? '피클',
    autonomy: p?.autonomy,
    speechStyle: p?.speechStyle,
    rules: await listRules(db, userId),
    records: records.lines,
    // 내 PC 를 쓰는 사람에게는 주소의 경로·쿼리(페이지가 지은 글일 수 있다)를 싣지 않는다.
    addresses: o.originsOnly ? [...new Set((await visitedAddresses(db, userId)).map((a) => `${new URL(a).origin}/`))] : await visitedAddresses(db, userId),
    marks: await promptMarks(db, userId, records),
    waiting: waiting.map((w) => ({ id: w.requestId, task: w.task, title: w.title, rows: w.rows, options: w.options, askedAt: w.input ? undefined : askedLevelText(w.autonomy), reminded: reminded.has(w.requestId), ...(w.input ? { input: true } : {}), ...(w.choice ? { choice: true } : {}), ...(w.buttonOnly ? { buttonOnly: true } : {}) })),
    open: waiting,
    buttons: taskId ? [] : await buttonCards(db, userId),
  };
}
