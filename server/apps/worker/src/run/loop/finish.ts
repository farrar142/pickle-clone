/** 끝내기: 답을 마무리해 닫거나, 그만두라는 말로 닫거나, 실패로 닫는다. */
import { CANCELLED_TEXT, periodStopText } from '@pickle/events';
import { PAY_STOPPED_TEXT } from '@pickle/core/purchase/payGate.js';
import { PageStalledError } from '@pickle/computer';
import type { ModelMessage } from 'ai';
import { declineToolSet, END_DECLINED, END_DECLINED_RESULT, logFailure, SYSTEM_BODY_FLAG, toolResultMessage, withoutInternalMarks } from '@pickle/agent';
import { closeTaskTx, keepSample, lockTaskCardTx, postMessage, publishEnvelope, pcEndedText, pcStopOf } from '@pickle/events';
import { and, asc, eq } from 'drizzle-orm';
import { pendingActions, tasks, taskSteps } from '@pickle/db';
import { saveResultFiles } from '@pickle/core/task/artifacts.js';
import { actionsDone } from '@pickle/core/task/interrupt.js';
import { taskMarks } from '@pickle/core/base/marks.js';
import { INTERRUPTED_CALL_TEXT, PARTIAL_TEXT, saysUnfinished, START_STALLED_TEXT, STOP_NOTICE, stoppedText, taskFailedText, UNABLE_TEXT, withReceipts } from '@pickle/core/base/texts.js';
import { LIMIT_STOPPED_TEXT } from '@pickle/core/purchase/purchase.js';
import { inputRefused, loginBlocked } from '@pickle/core/purchase/vaultInput.js';
import { oneLine } from '@pickle/core/notify/push.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import { errorCodeOf, FileNotSavedError, NoResultError, StalledError, StartStalledError, StorageError, ComputerOpenError } from './base.js';
import type { Desk } from './desk.js';
import { finishLogin } from './login.js';
import type { State } from './state.js';

/**
 * 그만두라는 말로 끝낸다(둘째 조각 명세 §4). 누르거나 입력한 적이 있고 [report] 면 모델이 한 일을 말하고,
 * 되돌릴 수 없는 일이 됐는지(`end_declined` 를 부르지 않음)로 카드를 가른다.
 */
export async function finishStopped(d: Desk, s: State, report: boolean): Promise<void> {
  const { db, redis, userId, taskId, task, deps } = d;
  // 연결 작업은 한 일을 말하지 않는다: 단계의 이름과 이력에는 로그인 화면의 글이 섞인다.
  const actions = d.login ? [] : await actionsDone(db, taskId);
  let declined = true;
  let text = '';
  if (report && actions.length > 0) {
    declined = false;
    try {
      const history: ModelMessage[] = [...s.messages, { role: 'user', content: STOP_NOTICE }];
      for (let n = 0; n < 2 && !text; n += 1) {
        const step = await d.askModel({ system: d.system, messages: history, tools: declineToolSet() });
        text = withoutInternalMarks(step.text, '', false);
        if (step.calls.length === 0) break;
        declined ||= step.calls.some((c) => c.name === END_DECLINED);
        history.push(...step.responseMessages, toolResultMessage(step.calls.map((call) => ({ call, ok: call.name === END_DECLINED, text: call.name === END_DECLINED ? END_DECLINED_RESULT : INTERRUPTED_CALL_TEXT }))));
      }
    } catch (e) {
      logFailure('task_stop_report_failed', { taskId }, e);
    }
  }
  text = await d.redact(withReceipts(text || stoppedText(task.title ?? '작업', actions, d.attempting, false, await pcStopOf(db, taskId)), d.receipts));
  await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: d.heading + text, taskCardId: d.card.id, ...d.fromAutomation }, clientId: `task-final:${taskId}`, ...(await taskMarks(db, taskId)) });
  if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: s.files.list() }).catch((e) => logFailure('task_files_not_kept', { taskId }, e));
  const finishedAt = d.now();
  const declinedText = declined ? ((await pcEndedText(db, taskId, true, actions.length > 0)) ?? CANCELLED_TEXT) : undefined;
  const closed = await d.close('succeeded', { finishedAt }, [
    ...(await d.finalTitle([])),
    ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
    ...(declinedText ? [{ op: 'add' as const, path: '/declinedText', value: declinedText }] : []),
    { op: 'replace', path: '/status', value: 'succeeded' },
    { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
  ]);
  if (closed && !declined) await d.notify(true, oneLine(text));
}

/** 모델의 마지막 답으로 닫는다. */
export async function finish(d: Desk, s: State): Promise<void> {
  if (d.login) return finishLogin(d);
  const { db, redis, userId, taskId, deps, vault } = d;
  if (s.limitRefused && s.blockedActions > 0) s.answer = LIMIT_STOPPED_TEXT;
  else if (s.blockedPresses.size > 0 && s.blockedActions > 0 && !s.answer) s.answer = PAY_STOPPED_TEXT;
  if (!s.answer) throw new Error('모델이 빈 답을 돌려줬다');
  const answer = withReceipts(s.answer, d.receipts);

  // 요약 말풍선 → 파일 카드 순서(채팅에서 요약 밑에 카드가 붙는다). 보관에 실패하면 작업은 실패로 닫힌다.
  const [own] = await db.select({ sampleOk: tasks.sampleOk, title: tasks.title }).from(tasks).where(eq(tasks.id, taskId));
  const final = await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: d.heading + answer, taskCardId: d.card.id, ...d.fromAutomation }, clientId: `task-final:${taskId}`, sampleOk: !!own?.sampleOk, ...(await taskMarks(db, taskId)) });
  if (own?.sampleOk && final.created) {
    // 작업 기록은 제목과 쓴 도구의 차례만 담는다: 단계의 글에는 웹에서 읽은 말이 섞인다.
    const steps = await db.select({ tool: taskSteps.tool }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
    await keepSample(db, userId, final.message.id, `${own.title ?? ''}\n${steps.map((x) => x.tool).join(' ')}\n${answer}`, 'pickle');
  }
  d.answered = true;
  if (s.fileWriteTried && !s.fileWritten) throw new FileNotSavedError('file_write 가 하나도 성공하지 못했다');
  // 마지막 도구가 실패한 채 말로만 끝난 일(페이지를 못 열어 문서를 못 만든 경우)은 완료가 아니다.
  // 중간에 한 번 실패해도 뒤 단계가 성공했으면(다른 페이지로 돌아간 경우 등) 요약 답만으로 성립한다(명세 §8).
  // 파일이 하나 남았어도 마지막 도구가 실패했으면 요청의 나머지를 못 한 것이다(메모만 쓰고 열지 못한 주소 같은 경우, S17): 완료가 아니다. 쓴 문서는 실패 뒤에도 남는다.
  // 허락 답 없이 알린 「하지 않았다」는 도구 실패를 덮지 않는다.
  // 페이지를 읽어 답까지 낸 뒤 마지막 도구만 실패한 조사는 「실패」가 아니라 「일부만」이다(카드가 답과 어긋난다).
  const readThenFailed = !s.lastToolOk && !s.acted && !s.fileWriteTried && hasReadPage(s.messages);
  if (!s.lastToolOk && !readThenFailed && !(s.declined && s.permitted) && !s.gaveUp) throw new NoResultError(s.fileWritten ? '문서는 남겼지만 마지막 도구가 실패로 끝났다' : '결과 파일 없이 마지막 도구가 실패로 끝났다');
  if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: s.files.list() }).catch((e) => { throw new StorageError(e); });
  // 허락이 확실하지 않은 답 뒤에 아무 동작도 하지 않고 끝났으면 「완료」로 보이지 않게 한다(명세 §6).
  if (s.freeAnswer && !s.acted && !s.fileWritten) s.declined = true;
  // 로그인 카드가 닫힌 채 결과물 없이 끝난 일은 완료가 아니다(#286).
  if (vault && !s.fileWritten && !s.acted && (await loginBlocked(db, taskId))) s.declined = true;
  // 입력 카드나 직접 조작을 그만두고 그 뒤 아무것도 하지 않은 일도 완료가 아니다(#333). 결제 번호가 있으면 한 일이다.
  if (s.refusedIdle && !s.fileWritten && d.receipts.length === 0) s.declined = true;
  // 직접 해 주셔야 하는 단계를 넘기지 못한 채 끝난 일은 「못 함」이다.
  if (s.takeoverMissed && d.receipts.length === 0) s.declined = true;
  // 연결이 끊겨 하지 못한 채 끝난 일은 사용자가 그만둔 것이 아니다.
  const cut = s.cutOff && !s.fileWritten && d.receipts.length === 0;
  if (cut) s.declined = true;
  // 한도 때문에 아무것도 움직이지 못한 일도 완료가 아니다(#327).
  const limited = s.limitRefused && !s.acted && !s.fileWritten;
  if (limited) s.declined = true;
  // 컴퓨터를 열지 못한 채 끝난 일도 하지 못한 것이다.
  if (s.computerDenied && !s.fileWritten) s.declined = true;
  // 막혀서 못 했다고 알렸으면 허락을 받은 뒤라도 「하지 못했어요」다. 주문 번호가 있으면 한 일이다(#337).
  if (s.gaveUp && d.receipts.length > 0) s.declined = false;
  // 번호 찾기가 전화 카드를 올리지 못했거나 답이 끝내지 못했다고 하면 「완료」가 아니다. 막혀 그만둔 작업에 문서가 남았으면 일부만 한 것이다.
  const noNumber = !!d.handoff?.phone && !(await phoneCardMade(d));
  const unfinished = !!s.noResult || noNumber || saysUnfinished(answer);
  const partial = readThenFailed || (s.fileWritten && (unfinished || (s.gaveUp && s.declined)));
  if (unfinished && d.receipts.length === 0) s.declined = true;
  if (partial) s.declined = true;
  const { declined } = s;
  const blocked = s.gaveUp && d.receipts.length === 0 && !s.refusedIdle && !(vault && (await inputRefused(db, taskId)));
  // 사용자가 거절하거나 말을 바꾼 적이 없는데 하지 않고 끝났으면 「그만뒀어요」가 아니다(#269).
  const unable = !partial && (cut || limited || (unfinished && declined) || (s.computerDenied && declined) || blocked || (s.takeoverMissed && declined) || (declined && !s.permitted && !s.changed && !s.refusedIdle && !(vault && (await inputRefused(db, taskId)))));
  const finishedAt = d.now();
  // 하지 않고 끝난 일의 제목은 마지막 부탁 그대로 둔다.
  const retitled = declined ? [] : await d.retitle(answer);
  // 상태는 `succeeded` 그대로고, 못 했거나 일부만 한 것은 `error_code` 로 「한 일」과 진행 내역이 가른다.
  const declinedText = partial ? PARTIAL_TEXT : declined && !unable ? ((await pcEndedText(db, taskId, false)) ?? CANCELLED_TEXT) : undefined;
  const closed = await d.close('succeeded', { finishedAt, ...(partial ? { errorCode: 'partial' } : unable ? { errorCode: 'unable' } : {}) }, [
    ...(await d.finalTitle(retitled)),
    // 작업 상태는 `succeeded` 그대로다(옛 앱도 읽는다). 거절로 끝난 것은 카드 상태의 `declined` 로 가른다.
    ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
    ...(unable ? [{ op: 'add' as const, path: '/unable', value: true }] : []),
    ...(declinedText ? [{ op: 'add' as const, path: '/declinedText', value: declinedText }] : []),
    { op: 'replace', path: '/status', value: 'succeeded' },
    { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
  ]);
  if (closed) await d.notify(!unable, oneLine(declined ? `${unable ? UNABLE_TEXT : declinedText} · ${answer}` : answer), declined);
}

/** `browser_read` 가 한 번이라도 페이지를 읽었는가. 읽은 결과의 첫 줄은 `제목 — 주소` 다. */
const hasReadPage = (messages: readonly ModelMessage[]): boolean =>
  messages.some((m) => m.role === 'tool' && m.content.some((p) => p.type === 'tool-result' && p.toolName === 'browser_read' && p.output.type === 'text' && / — https?:\/\//.test(p.output.value.split('\n', 1)[0]!)));

async function phoneCardMade(d: Desk): Promise<boolean> {
  const [made] = await d.db.select({ id: pendingActions.id }).from(pendingActions).where(and(eq(pendingActions.taskId, d.taskId), eq(pendingActions.kind, 'phone_call'))).limit(1);
  return !!made;
}

/** 던져진 오류로 닫는다. 그만두라는 말과 칸이 찬 것은 부르는 쪽이 먼저 거른다. */
export async function fail(d: Desk, s: State, e: unknown): Promise<void> {
  const { db, redis, userId, taskId, deps } = d;
  const code = e instanceof ComputerOpenError ? 'computer_unavailable' : errorCodeOf(e);
  logFailure('task_failed', { taskId, code, ...(e instanceof StalledError || e instanceof PageStalledError ? { at: e.at } : {}) }, e instanceof ComputerOpenError ? e.cause : e);
  const finishedAt = d.now();
  // 새 컨테이너로도 첫 단계를 못 했으면 「하지 못했어요」로 닫는다. 아무것도 나가지 않았다.
  if (e instanceof StartStalledError) {
    const { closed, env } = await db.transaction(async (tx) => {
      // 시작 시각을 남기려 `running` 을 거친다. 잠금은 카드 → 작업 순서다.
      await lockTaskCardTx(tx, taskId);
      await transitionTask(tx, taskId, 'running', { startedAt: finishedAt });
      return closeTaskTx(tx, 'succeeded', {
        userId,
        taskId,
        errorCode: code,
        finishedAt,
        ops: [
          { op: 'add', path: '/declined', value: true },
          { op: 'add', path: '/unable', value: true },
          { op: 'replace', path: '/status', value: 'succeeded' },
          { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
        ],
      });
    });
    if (!closed) return;
    if (env) await publishEnvelope(redis, userId, env);
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: START_STALLED_TEXT, [SYSTEM_BODY_FLAG]: true, taskCardId: d.card.id }, clientId: `task-failed:${taskId}` }).catch((pe) => console.error('[worker] 실패 안내 실패', { taskId }, pe));
    await d.notify(false, `${UNABLE_TEXT} · ${START_STALLED_TEXT}`, true);
    return;
  }
  const closed = await d.close('failed', { errorCode: code, finishedAt }, [
    { op: 'replace', path: '/status', value: 'failed' },
    { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
  ]);
  if (closed) {
    // 이미 쓴 md 는 실패해도 보관함·파일 카드로 남긴다(보관이 실패해 닫힌 경우는 다시 하지 않는다).
    const kept = deps.store && code !== 'storage_failed' ? s.files.size : 0;
    // 피클이 이미 답으로 사정을 말했으면(결과 없음·파일 못 씀) 고정 문구는 겹쳐 붙이지 않는다. 카드의 「실패」로 충분하고,
    // 남긴 문서는 뒤따르는 파일 카드가 보여 준다(문서가 남았을 때도 말풍선이 둘이 되어 뜻이 겹쳤다, S22).
    const silent = d.answered && (code === 'no_result' || code === 'file_not_saved');
    // 주·월·년 한도로 멈췄으면 그 한도와 다시 쓸 수 있는 때를 말한다.
    const stop = code === 'usage_over' ? await periodStopText(db, userId, d.now()) : null;
    const text = stop ?? taskFailedText(code, kept, !(s.permitted ? s.touchedAfterAnswer : s.everTouched));
    if (!silent) await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text, [SYSTEM_BODY_FLAG]: true, taskCardId: d.card.id }, clientId: `task-failed:${taskId}` }).catch((pe) => console.error('[worker] 실패 안내 실패', { taskId }, pe));
    if (kept > 0) await saveResultFiles({ db, redis, store: deps.store!, userId, taskId, files: s.files.list() }).catch((se) => logFailure('task_files_not_kept', { taskId }, se));
    await d.notify(false, oneLine(text));
  }
}
