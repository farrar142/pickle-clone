/** 이 job 이 시작할 자리: 대화 차례가 넘긴 것이거나, 대기에 남긴 `tasks.resume` 이거나. */
import { and, asc, eq, sql } from 'drizzle-orm';
import { cards, permissionRequests, tasks, taskSteps } from '@pickle/db';
import { ASK_PERMISSION, PC_TAKEOVER_DISMISSED_TEXT, PC_TAKEOVER_DONE_TEXT, PC_TAKEOVER_TIMEOUT_TEXT, toolResultMessage } from '@pickle/agent';
import { cancelRequested, declinesOption, isSuspended, patchCard } from '@pickle/events';
import { DISCONNECTED_TEXT, mcpPinOf } from '@pickle/core/mcp/cards.js';
import { usedComputer } from '@pickle/core/schedule/taskRun.js';
import { consentOf } from '@pickle/core/task/consent.js';
import { asOfHandoff, resumeNotice } from '../../base/history.js';
import { recordPcCommand, redactPcRequest, screenProgram } from '../../pc/pc.js';
import { PcOfflineError, StoppedError } from './base.js';
import type { Desk } from './desk.js';
import { isAsk } from './route.js';
import { restore, type State } from './state.js';
import { afterAnswer, applyAnswer } from './wait.js';

/** 사용자가 거절해 PC 에서 실행하지 않았다. */
const PC_REFUSED_TEXT = '사용자가 거절해 실행하지 않았다. 같은 일을 다른 방법으로 시도하지 않는다.';
const PC_CHANGED_TEXT = '사용자가 바꿔 말해 실행하지 않았다.';
const TOOL_EXPIRED_TEXT = '카드가 만료돼 실행하지 않았다. 했다고 말하지 않는다.';
const TOOL_DISCONNECTED_TEXT = '연결이 끊겨서 하지 않았다. 했다고 말하지 말고, 끊겨서 하지 않았다고 말한다.';
const pcPausedText = ({ type, typed }: { type: 'busy' | 'locked'; typed?: number }): string =>
  `${type === 'locked' ? 'PC 가 잠겨서' : '사용자가 PC 를 만져서'} 멈췄다.${typed === undefined ? '' : ` ${typed}자까지 적었다.`} 화면을 다시 읽은 뒤 남은 일만 이어 간다.`;

/**
 * 내 PC 에서 `onPc` 없이 남긴 `tasks.resume` 은 옮길 때의 상태가 빠져 있을 수 있어, 모르는 값은 보수적으로 채운다.
 */
const lacksState = (d: Desk): boolean => d.pcMode && d.resume !== null && !d.resume.state.onPc;

/** 컴퓨터를 열기 전에 되살린다: 여는 도중 실패하거나 그만둬도 결과 파일과 안전 표시는 남는다. */
export function restoreEarly(d: Desk, s: State): void {
  const moved = d.handoff?.moved;
  if (d.resume) restore(s, d.resume, (_, keep) => keep.early === true);
  else if (moved) restore(s, { messages: [], state: moved }, (_, keep) => keep.moved === true);
  if (lacksState(d)) {
    s.mustAsk = true;
    s.changedAt ??= d.request?.createdAt ?? d.now();
    s.permitted ||= moved?.flags.permitted === true;
  }
  s.permitted ||= d.request?.kind === 'permission' && !d.request.choice && !mcpPinOf(d.request);
  s.freeAnswer = d.request?.answeredBy === 'chat' && !d.request.optionId;
}

const stepRows = (d: Desk) => d.db.select().from(taskSteps).where(eq(taskSteps.taskId, d.taskId)).orderBy(asc(taskSteps.seq));

export async function restoreRest(d: Desk, s: State): Promise<void> {
  if (await isSuspended(d.db, d.userId)) throw new Error('정지한 계정이다');
  const { request, resume } = d;
  if (request && resume && request.kind === 'pc') await fromPcWait(d, s);
  else if (request && resume?.pc && mcpPinOf(request)) await fromToolCard(d, s);
  else if (request && resume) await fromAnswer(d, s);
  else return fromHandoff(d, s);
  // 옮길 때의 값을 합친다.
  if (lacksState(d) && d.handoff?.moved) {
    s.everTouched ||= d.handoff.moved.flags.everTouched === true;
    s.touchedAfterAnswer ||= d.handoff.moved.flags.touched === true;
  }
}

/** 내려놓은 PC 호출을 답에 맞춰 다시 건다. */
async function fromPcWait(d: Desk, s: State): Promise<void> {
  const { db, redis, userId, taskId } = d;
  const request = d.request!;
  const saved = d.resume!;
  const data = request.pc!;
  const held = saved.pc!;
  const paused = data.type === 'busy' || data.type === 'locked';
  if (request.answeredBy === 'expired' && paused) throw new StoppedError();
  if (request.answeredBy === 'expired' && data.type !== 'approve' && data.type !== 'takeover') throw new PcOfflineError('꺼진 PC 를 하루 동안 기다렸다');
  const declinedByButton = request.answeredBy === 'button' && declinesOption(request.options, request.optionId);
  if (declinedByButton && data.type !== 'approve' && data.type !== 'takeover') {
    // 카드의 「그만두기」는 사용자의 취소다.
    await db.update(tasks).set({ cancelRequestedAt: cancelRequested(d.now()) }).where(eq(tasks.id, taskId));
    throw new StoppedError();
  }
  const steps = await stepRows(d);
  restore(s, saved, (_, keep) => !keep.early);
  s.seq = Math.max(s.seq, steps.at(-1)?.seq ?? 0);
  const pcResume: NonNullable<State['pcResume']> = { callId: held.call.id, seq: held.seq };
  s.pcResume = pcResume;
  if (data.type === 'pick') {
    const picked = data.choices.find((c) => c.optionId === request.optionId)?.pcId;
    if (picked) await db.update(tasks).set({ pcId: picked }).where(eq(tasks.id, taskId));
  }
  // 멈춘 행동은 다시 하지 않는다. 모델이 지금 화면을 보고 정한다.
  if (data.type === 'busy' || data.type === 'locked') pcResume.refused = pcPausedText(data);
  if (data.type === 'takeover') {
    if (declinedByButton) pcResume.refused = PC_TAKEOVER_DISMISSED_TEXT;
    else if (request.answeredBy === 'expired') pcResume.refused = PC_TAKEOVER_TIMEOUT_TEXT;
    else if (request.answeredBy === 'button') pcResume.handedBack = PC_TAKEOVER_DONE_TEXT;
  }
  if (data.type === 'approve') {
    if (declinedByButton) {
      pcResume.refused = PC_REFUSED_TEXT;
      s.declined = true;
      await recordPcCommand(db, { userId, pcId: data.request.pcId, taskId, seq: held.seq, tool: data.request.tool, input: data.request.input, program: screenProgram(data.request.screen), outcome: 'rejected' });
    } else if (request.answeredBy === 'button' && data.signature) pcResume.approval = { nonce: data.request.nonce, signature: data.signature };
    // 답이 온 뒤에는 원문을 남기지 않는다.
    // 화면 카드는 답을 적는 자리에서 이미 가렸다(`applyPermissionAnswerTx`).
    const hidden = data.request.screen ? data.request : redactPcRequest(data.request);
    await db.update(permissionRequests).set({ pc: { ...data, request: hidden } }).where(eq(permissionRequests.id, request.id));
    const [asked] = await db.select({ id: cards.id }).from(cards).where(eq(cards.requestId, request.id));
    if (asked) await patchCard(db, redis, { userId, cardId: asked.id, ops: [{ op: 'replace', path: '/pc/input', value: hidden.input }, ...(hidden.targets ? [{ op: 'replace' as const, path: '/pc/targets', value: hidden.targets }] : [])] });
  }
  const instruction = await afterAnswer(d, s, request.id);
  if (request.answeredBy === 'chat' && !request.optionId) pcResume.refused = PC_CHANGED_TEXT + instruction;
  s.pending = [held.call, ...held.rest];
  s.carried = saved.results ?? [];
}

/** 연결한 앱의 도구 카드의 답: 승인이면 고정한 인자 그대로 부르고, 아니면 부르지 않는다. */
async function fromToolCard(d: Desk, s: State): Promise<void> {
  const request = d.request!;
  const saved = d.resume!;
  const held = saved.pc!;
  const steps = await stepRows(d);
  restore(s, saved, (_, keep) => !keep.early);
  s.seq = Math.max(s.seq, steps.at(-1)?.seq ?? 0);
  const instruction = await afterAnswer(d, s, request.id);
  const approved = request.answeredBy !== 'expired' && request.optionId !== null && !declinesOption(request.options, request.optionId);
  const refusedText = request.answeredBy === 'expired' ? (request.answerText === DISCONNECTED_TEXT ? TOOL_DISCONNECTED_TEXT : TOOL_EXPIRED_TEXT) : request.answeredBy === 'chat' && !request.optionId ? PC_CHANGED_TEXT : PC_REFUSED_TEXT;
  s.pcResume = { callId: held.call.id, seq: held.seq, ...(approved ? { approved: { ...mcpPinOf(request)!, requestId: request.id } } : { refused: refusedText + instruction }) };
  s.cutOff = refusedText === TOOL_DISCONNECTED_TEXT && !approved;
  s.pending = [held.call, ...held.rest];
  s.carried = saved.results ?? [];
}

/** 허락·입력 카드의 답을 도구 결과로 붙인다. */
async function fromAnswer(d: Desk, s: State): Promise<void> {
  const request = d.request!;
  const saved = d.resume!;
  const steps = await stepRows(d);
  restore(s, saved, (_, keep) => !keep.early);
  s.seq = Math.max(s.seq, steps.at(-1)?.seq ?? 0);
  s.everTouched ||= s.touchedAfterAnswer;
  const result = await applyAnswer(d, s, request, { resumed: true });
  const [drove] = await d.db
    .select({ id: permissionRequests.id })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.taskId, d.taskId), eq(permissionRequests.kind, 'takeover'), sql`${permissionRequests.takeover}->>'result' = 'done'`))
    .limit(1);
  // 모델이 부르지 않은 허락 카드의 답은 붙일 도구 호출이 없다.
  const consent = consentOf(request);
  s.messages = [
    ...saved.messages,
    consent && consent.tool === undefined ? { role: 'user', content: result.text } : toolResultMessage([...(saved.results ?? []), { call: { id: request.callId, name: result.name, input: {} }, ok: true, text: result.text }]),
    { role: 'user', content: resumeNotice(steps.filter((step) => !isAsk(d, step.tool) && step.tool !== 'vault_confirm' && step.tool !== ASK_PERMISSION), { input: request.kind === 'vault', drove: drove !== undefined, computer: request.kind !== 'permission' || drove !== undefined || (await usedComputer(d.db, d.taskId)) }) },
  ];
}

async function fromHandoff(d: Desk, s: State): Promise<void> {
  const handoff = d.handoff!;
  // 이어지는 도구 결과와 한 덩이로 합쳐져 그 응답의 모든 tool_use 에 결과가 대응한다.
  s.messages = [...asOfHandoff(handoff.messages), ...(handoff.doneResults?.length ? [toolResultMessage(handoff.doneResults)] : [])];
  s.pending = handoff.calls;
  s.truncated = handoff.truncated === true;
  Object.assign(s, handoff.marks);
  // 옮긴 상태는 `restoreEarly` 가 되살렸다. 순번은 마지막 단계보다 뒤에서 잇는다.
  if (handoff.moved) s.seq = Math.max(s.seq, (await stepRows(d)).at(-1)?.seq ?? 0);
}
