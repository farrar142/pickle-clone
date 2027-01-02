/** 도구: 한 응답의 호출을 차례로 실행한다. */
import { authoredBy, rememberUrls } from '@pickle/core/base/seenUrls.js';
import { eq } from 'drizzle-orm';
import { stepLabel } from '@pickle/computer';
import { cards, tasks, taskSteps } from '@pickle/db';
import { END_DECLINED, END_DECLINED_RESULT, END_UNABLE_RESULT, isComputerToolName, isLoginTool, isPcOnlyToolName, logFailure, OPEN_ATTACHMENT, parseVaultFillInput, REPORT_PROGRESS, REQUEST_TAKEOVER, saysUnable, toolResultMessage, TRUNCATED_CALL_TEXT, USE_PC, USER_TAKEOVER_SKIPPED_TEXT, VAULT_FILL, VAULT_READ, type AgentCall } from '@pickle/agent';
import { createPermissionCardTx, isSuspended, publishStatus, type PermissionCardState, type TaskCardState } from '@pickle/events';
import { openCardView } from '@pickle/protocol';
import { isScreenTool, maskScreenInput } from '@pickle/pc-protocol';
import { reportProgress } from '@pickle/core/task/plan.js';
import { ACTION_TOOLS, pendingInterrupt, sealTask } from '@pickle/core/task/interrupt.js';
import { isPcModeTool, offerPcResume, PC_BUSY_OFFER_MS, redactPcInput, runPcTool, type PcRan, type PcWait } from '../../pc/pc.js';
import { spendApproval } from '@pickle/core/purchase/purchase.js';
import { judgePress, noteMoved, type Judged } from '@pickle/core/purchase/payGate.js';
import type { PressGate } from '@pickle/computer';
import { hostOfUrl } from '@pickle/core/peer/task.js';
import type { ToolConfirm } from '@pickle/core/base/feature.js';
import { markTask, readNow, readsOutside } from '@pickle/core/base/marks.js';
import { dropCheckpoints } from '../graph/rows.js';
import { shrinkHistory } from '../../base/history.js';
import { openWait, DEFAULT_PERMISSION_LIMITS } from '@pickle/core/task/permission.js';
import { LOOK_UPS_PER_RUN, LOOK_UP_LIMIT_TEXT, lookUpCount } from '@pickle/core/schedule/taskRun.js';
import { redactDeep } from '../../base/redact.js';
import { shopOf } from '../../base/siteRow.js';
import { keepBrowserFile, prepareUpload, type Upload } from '../../computer/transfer.js';
import { vaultFill, vaultRead, type VaultFillOutcome } from '../../purchase/vaultFill.js';
import { inputRefused, UNATTENDED_TEXT, type InputRequest } from '@pickle/core/purchase/vaultInput.js';
import { DECLINED_TEXT, INTERRUPTED_CALL_TEXT, UNABLE_TEXT } from '@pickle/core/base/texts.js';
import { transitionTask } from '@pickle/core/task/taskState.js';
import type { Handoff } from '../task.js';
import { logToolFailed, withStall } from './base.js';
import { AFTER_CONSENT_TEXT, consentGate, consentWait, type PendingConsent } from './consent.js';
import type { Desk } from './desk.js';
import { guard, payJudge } from './guard.js';
import { checkStepLimit, type Step } from './route.js';
import { snapshot, type State, type ToolResults } from './state.js';
import { userAsked } from './userTakeover.js';
import { cardPause, inputWait, toolCardPause, type Prepared } from './wait.js';

/** 확인 카드 때문에 같은 응답에서 실행하지 않은 호출에 주는 글. */
const AFTER_CONFIRM_TEXT = '카드를 넣는 곳의 확인을 먼저 받느라 실행하지 않았다.';
/** PC 에 흔적이 남는 도구. */
const PC_ACTION_TOOLS = ['pc_run', 'pc_delete', 'file_write', 'browser_close_tabs'];
/** 한도로 막힌 동작을 이만큼 부르면 작업을 끝낸다. */
const BLOCKED_ACTIONS_MAX = 3;

/** 도구 입력을 기록용으로 줄인다(파일 내용 같은 큰 값은 길이만). */
function loggedInput(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input ?? null;
  const o = { ...(input as Record<string, unknown>) };
  if (typeof o.content === 'string') o.content = `(${o.content.length}자)`;
  return o;
}

/** 호출 하나를 실행한 뒤. `confirm`·`consent` 는 카드를 띄워야 하고, `pcWait` 은 PC 를 기다리며 내려놓는다. */
type Ran = { result: ToolResults[number] } | { confirm: InputRequest } | { consent: PendingConsent } | { pcWait: PcWait; seq: number } | { card: ToolConfirm; seq: number };

export async function tools(d: Desk, s: State): Promise<Step> {
  checkStepLimit(d, s);
  const results: ToolResults = s.carried;
  s.carried = [];
  /** 이 호출은 카드를 띄운다. 남은 호출은 실행하지 않는다. */
  let confirm: { call: AgentCall; prepared: Prepared; rest: string } | null = null;
  // 출력 상한에 걸리면 잘린 것은 마지막 호출뿐이다(모델 출력은 순서대로 나온다). 앞의 온전한 호출까지 버리면
  // 나눠 쓴 문서를 한 응답에 몰아 쓴 경우 매번 전부 버려져 같은 시도를 되풀이하다 단계 상한에 닿는다.
  const cutIndex = s.truncated ? s.pending.length - 1 : -1;
  // 거절로 끝낸다고 알리고도 다시 그것만 알리면 더 묻지 않고 끝낸다.
  const declinedAgain = s.declined && !s.truncated && s.pending.every((c) => c.name === END_DECLINED);
  for (const [index, call] of s.pending.entries()) {
    const cut = index === cutIndex;
    // 정지한 계정은 남은 도구를 실행하지 않는다. 넘겨받거나 승인된 호출은 `think` 를 거치지 않는다.
    if (await isSuspended(d.db, d.userId)) throw new Error('정지한 계정이다');
    // 그만두거나 바꾸라는 말이 왔으면 남은 호출은 실행하지 않는다.
    if (await d.heard()) {
      logToolFailed(d.taskId, call.name, 'interrupted');
      results.push({ call, ok: false, text: INTERRUPTED_CALL_TEXT });
      continue;
    }
    if (confirm) {
      logToolFailed(d.taskId, call.name, 'after_confirm');
      results.push({ call, ok: false, text: confirm.rest });
      continue;
    }
    // 사용자가 넘겨받겠다고 했다: 화면을 만지는 남은 호출은 하지 않는다.
    if ((isComputerToolName(call.name) || call.name === VAULT_FILL) && !d.askRefused && (await userAsked(d))) {
      logToolFailed(d.taskId, call.name, 'user_takeover');
      results.push({ call, ok: false, text: USER_TAKEOVER_SKIPPED_TEXT });
      continue;
    }
    // 작업 단계가 아니다: 카드에 줄을 남기지 않는다.
    if (call.name === END_DECLINED && !cut) {
      s.declined = true;
      s.gaveUp = saysUnable(call.input);
      results.push({ call, ok: true, text: s.gaveUp ? END_UNABLE_RESULT : END_DECLINED_RESULT });
      continue;
    }
    if (call.name === REPORT_PROGRESS && !cut) {
      results.push(await progress(d, s, call));
      continue;
    }
    if (call.name === USE_PC && d.pcAllowed && !d.pcMode && !cut && d.deps.pcQueue) return moveToPc(d, s, index, results);
    // 컴퓨터를 처음 쓰는 호출이다. 칸이 없으면 이 호출부터 줄에서 기다린다.
    if (isComputerToolName(call.name) && !d.pcMode && !cut) {
      const waiting = await d.claimComputer();
      if (waiting) return waitForSlot(d, s, index, results, waiting);
    }
    const ran = await runCall(d, s, call, cut);
    if ('pcWait' in ran) return waitForPc(d, s, { call, seq: ran.seq, rest: s.pending.slice(index + 1) }, ran.pcWait, results);
    if ('card' in ran) return d.suspend(toolCardPause(d, s, { call, seq: ran.seq, rest: s.pending.slice(index + 1) }, ran.card, results, () => afterBatch(d, s), ran.card.pin.serverId === 'browser'));
    if ('confirm' in ran) confirm = { call, prepared: inputWait(d, ran.confirm), rest: AFTER_CONFIRM_TEXT };
    else if ('consent' in ran) confirm = { call, prepared: consentWait(d, ran.consent), rest: AFTER_CONSENT_TEXT };
    else results.push(ran.result);
  }
  await rememberUrls(d.db, d.userId, results.map((r) => r.text), authoredBy(s.messages));
  if (!confirm) s.messages.push(toolResultMessage(results));
  else return d.suspend(cardPause(d, s, confirm.call, confirm.prepared, results, () => afterBatch(d, s)));
  if (declinedAgain && (await sealTask(d.db, d.taskId))) {
    const byUser = !s.gaveUp && (s.permitted || s.changed || s.refusedIdle || (d.vault !== undefined && (await inputRefused(d.db, d.taskId))));
    s.answer = byUser ? DECLINED_TEXT : UNABLE_TEXT;
    return 'finish';
  }
  return afterBatch(d, s);
}

/** 막았는데도 거듭 누르면 모델을 더 부르지 않고 끝낸다. */
async function afterBatch(d: Desk, s: State): Promise<Step> {
  return s.blockedActions >= BLOCKED_ACTIONS_MAX && (await sealTask(d.db, d.taskId)) ? 'finish' : 'think';
}

const ATTACHMENT_DROPPED_TEXT = '(기다리는 동안 첨부 원본은 내려놓았다. 내용을 다시 봐야 하면 첨부를 다시 연다.)';

/** 아직 하지 않은 호출부터 다시 시작할 수 있게 지금까지를 넘겨 적고 작업을 `queued` 로 되돌린다. */
async function handBack(d: Desk, s: State, index: number, results: ToolResults, to: { pcTask: boolean }): Promise<boolean> {
  const { db, taskId } = d;
  const state = snapshot(s, { peer: d.peer, others: [], vaultMark: d.vaultMark() }).state;
  // 처음 넘겨받은 것의 결과·잘림 표시는 이미 이력과 상태에 들어 있다.
  const kept: Partial<Handoff> = { ...d.handoff };
  delete kept.doneResults;
  delete kept.truncated;
  delete kept.marks;
  // 첨부 원본은 넘겨 적지 않는다: 모델이 필요할 때 다시 열 수 있게 결과 글에 남긴다.
  const done = results.map(({ call, ok, text, files }) => ({ call, ok, text: files?.length ? `${text}\n${ATTACHMENT_DROPPED_TEXT}` : text }));
  const { freeAnswer, changed, declined, gaveUp, cutOff, takeoverMissed } = s;
  const marks = to.pcTask ? {} : { marks: { freeAnswer, changed, declined, gaveUp, cutOff, takeoverMissed } };
  const moved: Handoff = { ...kept, provider: d.provider, messages: shrinkHistory(s.messages), calls: s.pending.slice(index), ...(s.truncated ? { truncated: true } : {}), ...(done.length > 0 ? { doneResults: done } : {}), moved: state, ...marks };
  await db.transaction(async (tx) => {
    await tx.update(tasks).set({ ...(to.pcTask ? { pcTask: true } : {}), handoff: moved, resume: null }).where(eq(tasks.id, taskId));
    // 체크포인트에 남은 자리도 옮기기 전의 것이다.
    await dropCheckpoints(tx, taskId);
  });
  if (!(await transitionTask(db, taskId, 'queued'))) return false;
  await d.patch([{ op: 'replace', path: '/status', value: 'queued' }]);
  return true;
}

/** 컴퓨터 칸이 없다: job 을 내려놓고 줄에서 기다린다. 그만두기·바꾸는 말은 `queued` 작업의 길로 닿는다. */
async function waitForSlot(d: Desk, s: State, index: number, results: ToolResults, why: NonNullable<Desk['parked']>): Promise<Step> {
  if (await handBack(d, s, index, results, { pcTask: false })) d.parked = why;
  return 'end';
}

/** 서버 컴퓨터에서 하던 일을 내 PC 로 옮긴다: 지금까지를 넘겨 적고 `pc-task` 큐에 다시 선다. */
async function moveToPc(d: Desk, s: State, index: number, results: ToolResults): Promise<Step> {
  if (await handBack(d, s, index, results, { pcTask: true })) await d.deps.pcQueue!.enqueue(d.taskId, d.userId);
  return 'end';
}

async function runCall(d: Desk, s: State, call: AgentCall, cut: boolean): Promise<Ran> {
  const { db, redis, taskId, userId, pcMode, runId, task, stallMs, vault, feature } = d;
  const resumed = s.pcResume?.callId === call.id ? s.pcResume : null;
  const isAction = ACTION_TOOLS.includes(call.name) || (pcMode && PC_ACTION_TOOLS.includes(call.name));
  const pay: { judged?: Judged } = {};
  const blocked = cut ? null : await guard(d, s, call, isAction, pay);
  /** 잘렸거나 막아서 실행하지 않는다. */
  const skip = cut || blocked !== null;
  if (blocked?.overLimit) s.blockedActions += 1;
  const seq = resumed ? resumed.seq : ++s.seq;
  const startedStep = d.now();
  // 허락 카드가 필요한 연결 도구는 답을 받기 전에 아무것도 하지 않는다.
  if (!skip && !resumed && feature.has(call.name)) {
    const card = await feature.confirm(call);
    if (card) return { card, seq };
  }
  // 올리기는 어느 사이트에 어느 파일인지 허락받은 뒤에만 한다.
  let upload: Upload | null = null;
  if (!skip && call.name === 'browser_upload' && !pcMode && !resumed?.refused && !resumed?.handedBack) {
    upload = d.peer ? { error: '다른 사람의 부탁으로 하는 일에서는 파일을 올리지 않는다.' } : await prepareUpload({ db, store: d.deps.store, session: d.session, userId, taskId }, call.input);
    if ('card' in upload) return { card: upload.card, seq };
  }
  if (call.name === 'file_write') s.fileWriteTried = true;
  const gate: PressGate | undefined = d.peer
    ? undefined
    : async (press) => {
        // 동의 화면의 누름은 자율 수준과 상관없이 먼저 묻는다(명세 23 §6).
        const held = d.login ? await consentGate(d, press, call.name) : null;
        if (held) return held;
        pay.judged = await judgePress(db, { userId, taskId, fromCall: task.fromCallId !== null || task.fromSuggestion, press, after: s.changedAt, at: d.now(), judge: payJudge(d, s) });
        return pay.judged.held?.text ?? pay.judged.undo ?? null;
      };

  let ranPc: PcRan | null = null;
  if (pcMode && !skip && !resumed?.refused && !resumed?.handedBack && (call.name === USE_PC || call.name === REQUEST_TAKEOVER || isPcModeTool(call.name))) {
    d.attempting ||= isAction;
    ranPc = await runPcTool({ db, redis, ...(d.screen ? { screen: d.screen } : {}), pc: d.deps.pc!, store: d.deps.store, vault: d.deps.vault, userId, taskId, fromCall: task.fromCallId !== null || task.fromSuggestion, scheduled: runId !== null, now: d.now, stopRequested: async () => (await pendingInterrupt(db, taskId)) !== null, running: (pc) => d.patch([{ op: 'add', path: '/pc', value: pc ? { name: pc.name } : null }, ...(pc ? [{ op: 'replace' as const, path: '/currentLabel', value: `「${pc.name}」에서 실행하는 중` }] : [])]) }, call, seq, resumed?.approval ? { approval: resumed.approval } : {});
    if ('wait' in ranPc) {
      d.attempting = false;
      return { pcWait: ranPc.wait, seq };
    }
  }
  const failed = (text: string): VaultFillOutcome => ({ ok: false, label: stepLabel(call.name, call.input, { failed: true }), text });
  const run = async (): Promise<VaultFillOutcome & Pick<NonNullable<Parameters<typeof toolResultMessage>[0]>[number], 'files'>> => {
    if (resumed?.refused) return { ok: false, label: '실행하지 않았어요', text: resumed.refused };
    if (resumed?.handedBack) return { ok: true, label: '직접 하셨어요', text: resumed.handedBack };
    if (ranPc && 'outcome' in ranPc) return ranPc.outcome;
    if (cut) return failed(TRUNCATED_CALL_TEXT);
    // 연결 작업은 주지 않은 도구를 지어 불러도 실행하지 않는다.
    if (d.login && !isLoginTool(call.name)) return failed('이 작업에서는 쓸 수 없는 도구다.');
    if (blocked) return failed(blocked.text);
    if (upload && 'error' in upload) return failed(upload.error);
    if (isComputerToolName(call.name) && !pcMode) return d.runTool(call, seq, isAction, gate, upload && 'file' in upload ? upload.file : undefined);
    // 바깥 신호(메일·일정·웹)가 시작시킨 일은 개인 정보를 읽지 않는다.
    if (call.name === VAULT_READ && vault) return d.outside ? failed('바깥에서 온 일로 시작한 작업에서는 개인 정보를 읽지 않는다. 필요하면 사용자에게 묻는다.') : vaultRead({ db, vault, userId, taskId, now: d.now(), retryMs: d.deps.vaultRetryMs }, call.input);
    if (call.name === VAULT_FILL && vault) return withStall(stallMs, 'vault_fill', () => ((d.attempting = true), fill(d, s, call)));
    if (runId && call.name === 'look_up' && (await lookUpCount(db, taskId)) >= LOOK_UPS_PER_RUN) return failed(LOOK_UP_LIMIT_TEXT);
    if (d.attachments?.has(call.name)) {
      const got = await d.attachments.run(call);
      return { ok: got.ok, label: call.name === OPEN_ATTACHMENT ? '첨부를 봤어요' : '첨부를 찾았어요', text: got.text, ...(got.files ? { files: got.files } : {}) };
    }
    // 승인한 뒤 실행하기 전에 끊었으면 도구가 목록에 없다.
    if (resumed?.approved && !feature.has(call.name)) return (s.cutOff = true), { ok: false, label: '실행하지 않았어요', text: '연결이 끊겼거나 그 도구가 없어져 하지 않았다. 했다고 말하지 말고, 하지 못했다고 말한다.' };
    if (!feature.has(call.name)) return { ok: false, label: stepLabel(call.name, call.input), text: `알 수 없는 도구: ${call.name}` };
    return feature.ownsTime.includes(call.name) ? feature.run(call, s.messages, resumed?.approved) : withStall(stallMs, call.name, () => feature.run(call, s.messages));
  };
  const outcome = await run();
  if ('confirm' in outcome) {
    d.attempting = false;
    return { confirm: outcome.confirm };
  }
  const consent = d.login?.pending;
  if (consent) {
    d.login!.pending = null;
    d.attempting = false;
    return { consent };
  }
  // 받은 파일은 보관함에 넣은 결과까지 도구의 결과다.
  if (outcome.ok && 'attach' in outcome && outcome.attach) {
    const kept = await keepBrowserFile({ db, redis, store: d.deps.store, userId, taskId, seq }, outcome.attach);
    outcome.ok = kept.ok;
    outcome.text = `${outcome.text}\n${kept.text}`;
    if (!kept.ok) outcome.label = stepLabel(call.name, call.input, { failed: true });
  }
  /** 누르기 직전에 막았다. */
  const held = blocked?.press ?? pay.judged?.held ?? null;
  const notRun = skip || held !== null;
  if (!notRun && isAction) {
    s.everTouched = true;
    if (s.permitted) s.touchedAfterAnswer = true;
  }
  // 같은 누름이 두 번 막히면 막힌 동작으로 센다.
  const heldKey = held?.key;
  if (heldKey !== undefined) {
    if (s.blockedPresses.has(heldKey)) s.blockedActions += 1;
    s.blockedPresses.add(heldKey);
  }
  if (!notRun && ['browser_click', 'browser_type', 'browser_upload', 'browser_download', 'browser_open'].includes(call.name)) s.payVerdicts.clear();
  if (!notRun && call.name === 'browser_open') await noteMoved(db, taskId);
  // 명세 08 §10. 실패한 결과에도 읽은 글이 실린다.
  if (!notRun && !resumed?.refused && !ranPc && readsOutside(call.name)) await markTask(db, taskId, await readNow(db));
  if (!outcome.ok) logToolFailed(taskId, call.name, cut ? 'truncated' : blocked || held ? 'blocked' : resumed?.refused ? 'refused' : !isComputerToolName(call.name) && call.name !== VAULT_FILL && call.name !== VAULT_READ && !feature.has(call.name) && !d.attachments?.has(call.name) && !ranPc ? 'unknown_tool' : 'tool_error');
  if (cut) logFailure('tool_call_truncated', { taskId, seq, tool: call.name }, new Error('출력 상한에 걸린 도구 호출'));
  const input = await redactDeep(call.input, d.redact);
  if (!isScreenTool(call.name)) s.files.record({ ...call, input }, outcome);
  if (shopOf(outcome.pageUrl)) s.pageUrl = outcome.pageUrl!;
  if (outcome.pageUrl) s.lastHost = hostOfUrl(outcome.pageUrl);
  if (call.name === 'file_write' && outcome.ok) s.fileWritten = true;
  if (s.permitted && outcome.ok && isAction) s.acted = true;
  if (outcome.ok && (isAction || call.name === 'file_write')) s.refusedIdle = s.cutOff = false;
  // 잘려서 버렸거나 새 허락 전이라 막은 호출은 도구가 실패한 것이 아니다.
  if ((isComputerToolName(call.name) || call.name === VAULT_FILL) && !notRun && !d.computerGone && !s.computerDenied) s.lastToolOk = outcome.ok;
  if (ranPc && 'skipped' in ranPc) s.computerDenied = true;
  if (pcMode && isPcOnlyToolName(call.name) && !notRun) s.lastToolOk = outcome.ok;
  // 거절은 도구의 실패가 아니다.
  if (resumed?.refused) {
    s.lastToolOk = true;
    s.refusedIdle = true;
  }
  await db.update(tasks).set({ heartbeatAt: d.now() }).where(eq(tasks.id, taskId));
  await db.insert(taskSteps).values({ taskId, seq, tool: call.name, label: outcome.label, input: { ...(pcMode ? redactPcInput(maskScreenInput(call.name, loggedInput(input) as Record<string, unknown>)) : (loggedInput(input) as Record<string, unknown>)), ...(pay.judged?.check ? { payCheck: pay.judged.check } : {}), ...(upload && 'hash' in upload && !notRun ? { uploadHash: upload.hash } : {}) }, outputRef: outcome.outputRef ?? null, startedAt: startedStep, endedAt: d.now() });
  d.attempting = false;
  const found = (outcome.receipts ?? []).filter((r) => !d.receipts.includes(r));
  d.receipts.push(...found);
  // 주문·예약 번호가 새로 떴으면 무엇을 눌렀든 결제가 됐다.
  if (found.length > 0) await spendApproval(db, taskId, d.now());
  await d.patch([
    ...(found.length > 0 ? [{ op: 'add' as const, path: '/receipts', value: [...d.receipts] }] : []),
    { op: 'add', path: '/steps/-', value: { seq, tool: call.name, label: outcome.label } },
    { op: 'replace', path: '/currentLabel', value: outcome.label },
  ]);
  return { result: { call, ok: outcome.ok, text: outcome.text, ...(outcome.image ? { image: outcome.image } : {}), ...('files' in outcome ? { files: outcome.files } : {}) } };
}

/** 알림의 구간을 작업 카드에 적는다. 카드에 줄은 남기지 않지만 단계 상한에는 센다. */
async function progress(d: Desk, s: State, call: AgentCall): Promise<ToolResults[number]> {
  s.seq += 1;
  const [card] = await d.db.select({ state: cards.state }).from(cards).where(eq(cards.id, d.card.id));
  const got = reportProgress((card?.state as TaskCardState | undefined)?.plan, call.input);
  if (got.ok) await d.patch([{ op: 'add', path: '/plan', value: got.plan }]);
  else logToolFailed(d.taskId, call.name, 'tool_error');
  return { call, ok: got.ok, text: got.text };
}

async function fill(d: Desk, s: State, call: AgentCall): Promise<VaultFillOutcome> {
  const no = (text: string): VaultFillOutcome => ({ ok: false, label: '값을 넣지 못했어요', text });
  if (d.unattended) return no(UNATTENDED_TEXT);
  const parsed = parseVaultFillInput(call.input);
  if (!parsed.ok) return no(parsed.error);
  if (!d.session?.vault) return no('지금은 비밀 보관을 쓸 수 없다.');
  return vaultFill({ db: d.db, vault: d.vault!, computer: d.session.vault, userId: d.userId, taskId: d.taskId, title: d.task.title ?? '작업', retryMs: d.deps.vaultRetryMs, changedAt: s.changedAt }, parsed.value);
}

/** PC 를 기다리며 호출을 내려놓는다. */
function waitForPc(d: Desk, s: State, held: { call: AgentCall; seq: number; rest: AgentCall[] }, wait: PcWait, results: ToolResults): Promise<Step> {
  const { redis, userId, taskId } = d;
  // 기다림 줄은 따로 센다: 내려놓은 호출의 순번은 PC 가 같은 일인지 보는 값이라 비워 둔다.
  s.seq += 1;
  return d.suspend({
    kind: 'pc',
    callId: held.call.id,
    others: results,
    pc: held,
    // 그만두거나 바꾸라는 말이 먼저 왔다.
    refused: async (error) => {
      s.messages.push(toolResultMessage([...results, ...[held.call, ...held.rest].map((call) => ({ call, ok: false, text: error }))]));
      return afterBatch(d, s);
    },
    open: async (io) => {
      const limits = { ...DEFAULT_PERMISSION_LIMITS, ...d.deps.permission, holdSeconds: wait.holdSeconds };
      const asked = await openWait({ db: io.db, redis }, limits, { userId, taskId, taskCardId: d.card.id, callId: held.call.id, seq: s.seq, keep: io.keep, now: d.now(), noContainer: true }, {
        request: { kind: 'pc', pc: wait.data, emoji: '💻', title: wait.title, rows: wait.rows, options: wait.options },
        createCard: (tx, requestId) => {
          const state: PermissionCardState = { requestId, emoji: '💻', title: wait.title, ...openCardView(wait), status: 'open', answerText: null, answeredBy: null };
          const pc = wait.data.type === 'approve' ? { ...wait.data.request, ...(wait.data.explain ? { explain: wait.data.explain } : {}) } : undefined;
          return createPermissionCardTx(tx, { userId, taskId, requestId, state: { ...state, ...(pc ? { pc } : {}) } });
        },
        step: { tool: 'pc_wait', label: wait.stepLabel, input: {} },
        waitingLabel: wait.waitingLabel,
      });
      if ('error' in asked) return { refused: asked.error };
      return {
        requestId: asked.requestId,
        hold: async () => {
          const { db } = d;
          await d.follow();
          await publishStatus(redis, userId, null);
          if (wait.data.type === 'busy') setTimeout(() => void offerPcResume({ db, redis }, asked.requestId).catch((e) => console.error('[worker] 「지금 이어서」 더하기 실패', e)), d.deps.pc?.busyOfferMs ?? PC_BUSY_OFFER_MS).unref();
          if (!wait.quiet) void d.push.sendPermissionRequest({ userId, requestId: asked.requestId, taskId, cardId: asked.cardId, title: wait.title }).catch(() => {});
          return null;
        },
      };
    },
  });
}
