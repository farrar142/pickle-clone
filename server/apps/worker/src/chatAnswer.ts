import { and, eq, sql } from 'drizzle-orm';
import { gateJudgement, judgeAnswer, logFailure, type ModelRouter, type RunningTask } from '@pickle/agent';
import { messages, permissionRequests, tasks, type Db } from '@pickle/db';
import { announcePermissionAnswer, applyPermissionAnswerTx, declinesOption, publishStatus } from '@pickle/events';
import type { Redis } from 'ioredis';
import type { WaitingPermission } from './promptState.js';
import { interruptTask, type ResumeQueue } from './interrupt.js';

export const CLASSIFY_TIMEOUT_MS = 10_000;
/** 카드에 남기는 채팅 답의 길이(코드 포인트). 말풍선 원문은 그대로다. */
const ANSWER_TEXT_LIMIT = 200;

/** 어느 것인지 몰라 아무것도 바꾸지 않고 되묻는 말. */
function askText(a: { reason: 'which' | 'unchanged'; titles: string[] }): string {
  const list = a.titles.map((t) => `「${t}」`).join(', ');
  return a.reason === 'which'
    ? `아직 아무것도 바꾸거나 주문하지 않았어요. ${list} 가운데 어느 것을 두고 하신 말인가요?`
    : `${list}은 아직 바꾸지 않고 그대로예요. 바꾸시려면 카드의 버튼으로 거절한 뒤 원하는 내용을 다시 말씀해 주세요.`;
}

export const clipAnswer = (s: string) => ([...s].length > ANSWER_TEXT_LIMIT ? `${[...s].slice(0, ANSWER_TEXT_LIMIT - 1).join('')}…` : s);

/**
 * 채팅으로 한 허락 답(둘째 조각 명세 §6): 가벼운 모델이 열린 요청의 답이라고 판정하면 버튼과 같이 확정한다.
 * 도는 작업을 그만두거나 바꾸라는 말이면 그 작업에 전한다(명세 §4).
 * 확정했거나 전했으면 `handled` — 대화 차례는 답 말풍선 없이 끝난다. 답이 아니거나 확정에서 진 경우는 `judged`, 시간 초과·오류는 `failed`.
 * 판정을 마쳤다는 표식은 그 말의 `body.answered` 다(확정과 한 트랜잭션).
 */
export async function answerByChat(
  deps: { db: Db; redis: Redis },
  o: { router: ModelRouter; userId: string; messageId: string; text: string; open: WaitingPermission[]; running?: RunningTask[]; before?: string; timeoutMs: number; computerQueue?: ResumeQueue },
): Promise<'handled' | 'judged' | 'failed' | { ask: string }> {
  const { db, redis } = deps;
  const { userId, messageId } = o;
  // 판정의 입력과 결과를 되짚을 수 있게 남긴다. 글(말·카드 내용)은 남기지 않는다.
  const startedAt = Date.now();
  const trace = (result: string, extra: Record<string, unknown> = {}) =>
    console.log('[worker] answer_judged', JSON.stringify({ userId, messageId, open: o.open.map((r) => r.requestId), running: (o.running ?? []).map((r) => r.taskId), textLength: [...o.text].length, elapsedMs: Date.now() - startedAt, result, ...extra }));
  const raw = await judgeAnswer(o.router, o.text, o.open, AbortSignal.timeout(o.timeoutMs), { running: o.running ?? [], before: o.before }).catch((e) => (logFailure('answer_judge_failed', { userId, messageId }, e), null));
  if (!raw) return (trace('failed'), 'failed');
  // 모델의 판정만으로 승인하거나 닫지 않는다(#299).
  const gated = gateJudgement(raw, o.text, o.open, o.running ?? []);
  const { judged } = gated;
  if (gated.ask) return (trace('asked', { blocked: gated.blocked, judgedKind: raw.kind }), { ask: askText(gated.ask) });
  if (gated.blocked) return (trace('blocked', { blocked: gated.blocked, judgedKind: raw.kind }), 'judged');
  const settled = (done: boolean) => (done ? 'handled' : 'judged');
  const { requestId, kind } = judged;
  /** 여러 작업에 전한다. 하나라도 닿았으면 true. */
  const interrupt = async (taskIds: string[], as: 'cancel' | 'change'): Promise<boolean> => {
    let delivered = false;
    // 여럿이면 마지막 것에만 표식을 남긴다: 중간에 죽으면 차례 재시도가 다시 전한다.
    for (const [i, taskId] of taskIds.entries()) delivered = (await interruptTask({ db, redis, computerQueue: o.computerQueue }, { userId, taskId, kind: as, text: clipAnswer(o.text), ...(i === taskIds.length - 1 ? { messageId } : {}) })) || delivered;
    trace(delivered ? 'interrupted' : 'lost', { kind: as, taskIds });
    // 이어 가는 작업이 상태 줄을 새로 쓰므로 이 차례의 「생각 중」을 지운다.
    if (delivered) await publishStatus(redis, userId, null);
    return delivered;
  };
  if (judged.all) return settled(await interrupt([...(o.running ?? []).map((r) => r.taskId), ...o.open.map((r) => r.taskId)], 'cancel'));
  if (judged.taskId && (kind === 'cancel' || kind === 'change')) return settled(await interrupt([judged.taskId], kind));
  if (!requestId) return (trace('other'), 'judged');
  // 입력 대기는 그만두거나 바꾸는 말만 닿는다. 「저장했어」·「응」은 답이 아니다(카드가 남는다).
  if (o.open.find((r) => r.requestId === requestId)?.input && !(kind === 'change' || judged.declines || judged.optionId === 'stop')) return (trace('other', { input: true }), 'judged');
  const out = await db.transaction(async (tx) => {
    const [r] = await tx.select().from(permissionRequests).where(and(eq(permissionRequests.id, requestId), eq(permissionRequests.userId, userId))).for('update').limit(1);
    if (r?.status !== 'open') return null;
    const [task] = await tx.select({ status: tasks.status }).from(tasks).where(eq(tasks.id, r.taskId)).limit(1);
    if (task?.status !== 'awaiting_permission') return null;
    const envs = await applyPermissionAnswerTx(tx, { userId, requestId: r.id, taskId: r.taskId, optionId: judged.optionId, answerText: clipAnswer(o.text), answeredBy: 'chat', superseded: judged.kind === 'change', declined: judged.declines || declinesOption(r.options, judged.optionId), at: new Date() }, async () => {
      await tx
        .update(messages)
        .set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { requestId: r.id, optionId: judged.optionId } })}::jsonb` })
        .where(eq(messages.id, messageId));
      return null;
    });
    return { envs, taskId: r.taskId };
  });
  trace(out ? 'confirmed' : 'lost', { kind, requestId, optionId: judged.optionId });
  if (!out) {
    // 버튼이 먼저 확정했다(이미 승인됨): 바꾸거나 그만두라는 말은 그 작업에 전한다.
    const taskId = o.open.find((r) => r.requestId === requestId)?.taskId;
    // 같은 뜻의 승인만 버린다. 거절은 그만둠으로, 조건을 단 답은 바꿈으로 옮긴다.
    if (taskId && (kind === 'change' || judged.declines || !judged.optionId)) return settled(await interrupt([taskId], judged.declines ? 'cancel' : 'change'));
    return 'judged';
  }
  // 이어 가는 작업이 상태 줄을 새로 쓰므로, 깨우기 전에 이 차례의 「생각 중」을 지운다.
  await publishStatus(redis, userId, null);
  await announcePermissionAnswer(redis, { userId, requestId, ...out });
  // 버튼 답과 같다: 컨테이너를 이미 내렸으면 이 job 이 잇는다. 못 넣어도 worker 의 1분 정리가 다시 넣는다.
  await o.computerQueue?.enqueueResume?.(out.taskId, userId, requestId).catch((e) => logFailure('resume_enqueue_failed', { userId, taskId: out.taskId }, e));
  return 'handled';
}
