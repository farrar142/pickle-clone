import { and, asc, eq, isNull } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import type { Redis } from 'ioredis';
import { receiptsInLabels, stepLabel, type ToolOutcome } from '@pickle/computer';
import { cards, permissionRequests, taskSteps, tasks, users, type Db } from '@pickle/db';
import { buildSystemPrompt, logFailure, TRUNCATED_CALL_TEXT, computerToolSet, isComputerToolName, ASK_PERMISSION, parsePermissionInput, PERMISSION_ALONE_TEXT, permissionResultText, permissionToolSet, declineToolSet, END_DECLINED, END_DECLINED_RESULT, END_UNABLE_RESULT, LlmNotConfiguredError, ModelTimeoutError, runAgentStep, SYSTEM_BODY_FLAG, toolResultMessage, type AgentCall, type ModelRouter } from '@pickle/agent';
import type { ObjectStore } from '@pickle/storage';
import { patchCard, postMessage, publishStatus, waitNonePending } from '@pickle/events';
import { ResultFiles, saveResultFiles } from './artifacts.js';
import type { ComputerProvider, ComputerSession } from './computer.js';
import { promptState } from './promptState.js';
import { changeNotice, DECLINED_TEXT, INTERRUPTED_CALL_TEXT, STARTING_LABEL, STOP_NOTICE, stoppedText, taskFailedText, withReceipts } from './texts.js';
import { actionsDone, pendingInterrupt, sealTask, takeCancel, takeInterrupt } from './interrupt.js';
import { transitionTask } from './taskState.js';
import { cardTitleOps, retitleOps } from './retitle.js';
import { shopOf, withSiteRow } from './siteRow.js';
import { askPermission, awaitAnswer, DEFAULT_PERMISSION_LIMITS, isResumable, markReleased, optionLabelOf, type PermissionLimits, type ResumeState } from './permission.js';
import { resumeNotice, shrinkHistory } from './history.js';
import { noopPush, oneLine, type PushSender } from './push.js';

/** 대화 차례가 작업에 넘긴 것(`tasks.handoff`). */
export interface Handoff {
  /** 모델 이력: 사용자 말 … 방금 모델이 도구를 부른 메시지까지. */
  messages: ModelMessage[];
  /** 아직 실행하지 않은 도구 호출. */
  calls: AgentCall[];
  /** 대화 차례의 모델 출력이 상한에 걸려 `calls` 의 입력이 잘려 있다. */
  truncated?: boolean;
  /** 대화 차례가 같은 응답에서 먼저 실행한 `set_*` 의 결과. */
  doneResults?: Array<{ call: AgentCall; ok: boolean; text: string }>;
}

export interface TaskDeps {
  db: Db;
  redis: Redis;
  router: ModelRouter;
  computer: ComputerProvider;
  /** 결과 md 를 보관할 객체 저장소. 없으면 결과 파일은 보관하지 않는다(답 말풍선만). */
  store?: ObjectStore;
  /** 이 시간 안에 모델 호출·도구 실행 하나가 끝나지 않으면 멈춘 것(기본 5분). 시험에서 당긴다. */
  stallMs?: number;
  /** 한 작업의 최대 도구 호출 수. */
  maxSteps?: number;
  /** 작업 끝(성공·실패)·허락 요청 푸시 발송기. 없으면 보내지 않는다. */
  push?: PushSender;
  now?: () => Date;
  /** 허락 요청 한도와 다시 읽는 간격. */
  permission?: Partial<PermissionLimits>;
  /** worker 가 내려가는 중(SIGTERM): 허락을 기다리는 job 은 컨테이너를 내리고 끝낸다. */
  stop?: AbortSignal;
}

export const DEFAULT_STALL_MS = 5 * 60_000;
export const DEFAULT_MAX_STEPS = 40;

export class StalledError extends Error {}

/** `fn` 이 `ms` 안에 끝나지 않으면 신호를 보내 멈추고 `StalledError`. */
async function withStall<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new StalledError(`${ms}ms 동안 진행이 없다`));
    }, ms);
  });
  try {
    return await Promise.race([fn(ac.signal), stalled]);
  } finally {
    clearTimeout(timer);
  }
}

const errorCodeOf = (e: unknown): string =>
  e instanceof StalledError ? 'stalled' : e instanceof ModelTimeoutError ? 'model_timeout' : e instanceof LlmNotConfiguredError ? 'model_unavailable' : e instanceof StorageError ? 'storage_failed' : e instanceof StepLimitError ? 'step_limit' : e instanceof UnableError ? 'unable' : e instanceof FileNotSavedError ? 'file_not_saved' : e instanceof NoResultError ? 'no_result' : 'error';
class StepLimitError extends Error {}
/** 사용자가 채팅으로 그만두라고 했다. */
class StoppedError extends Error {}
/** 새 말의 판정을 기다리는 상한. 표시 자체의 수명이 더 짧다. */
const JUDGE_WAIT_MS = 20_000;
/** 문서를 쓰려 했는데(`file_write`) 하나도 남기지 못하고 끝났다. 완료로 닫지 않는다(리뷰 F1). */
class FileNotSavedError extends Error {}
/** 결과 파일이 없고 마지막 도구 단계가 실패로 끝났다 — 일을 이루지 못했는데 모델은 말로만 마무리했다(리뷰 F1′). */
class NoResultError extends Error {}
/** 찾는 것이 없는 것처럼 할 수 없어서 끝났다. 「그만뒀어요」로 읽히지 않게 실패로 닫는다(#268). */
class UnableError extends Error {}
class StorageError extends Error {
  constructor(readonly cause: unknown) {
    super('결과 파일을 보관하지 못했다');
  }
}
class ComputerOpenError extends Error {
  constructor(readonly cause: unknown) {
    super('컴퓨터를 열지 못했다');
  }
}

/** 도구 입력을 기록용으로 줄인다(파일 내용 같은 큰 값은 길이만). */
function loggedInput(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input ?? null;
  const o = { ...(input as Record<string, unknown>) };
  if (typeof o.content === 'string') o.content = `(${o.content.length}자)`;
  return o;
}

/**
 * computer 큐 작업 하나(명세 §8·§9). queued 가 아니면(이미 돌았거나 닫힘) 아무것도 하지 않는다.
 * 어떤 길로 끝나도 컴퓨터는 내리고, 실패하면 카드·안내 말풍선·오류 코드를 남긴다.
 */
export async function runTask(deps: TaskDeps, taskId: string): Promise<void> {
  await execute(deps, taskId, null);
}

/**
 * 컨테이너를 내린 뒤에 온 답으로 이어 간다(둘째 조각 명세 §8 「재개」). 사용자 락을 얻은 채 부른다.
 * 재개 대상이 아니면(이미 이어 갔거나 끝남) 아무것도 하지 않는다.
 */
export async function resumeTask(deps: TaskDeps, taskId: string, requestId: string): Promise<void> {
  if (!(await isResumable(deps.db, taskId, requestId))) return;
  await execute(deps, taskId, requestId);
}

async function execute(deps: TaskDeps, taskId: string, resumeRequestId: string | null): Promise<void> {
  const { db, redis } = deps;
  const now = deps.now ?? (() => new Date());
  const stallMs = deps.stallMs ?? DEFAULT_STALL_MS;
  const maxSteps = deps.maxSteps ?? DEFAULT_MAX_STEPS;

  const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  if (!task || task.status !== (resumeRequestId ? 'awaiting_permission' : 'queued')) return;
  const [card] = await db.select().from(cards).where(and(eq(cards.taskId, taskId), isNull(cards.requestId))).limit(1);
  if (!card) throw new Error(`작업 카드가 없다: ${taskId}`);
  const userId = task.userId;
  const handoff = task.handoff as Handoff | null;
  const saved = task.resume as ResumeState | null;
  const [request] = resumeRequestId ? await db.select().from(permissionRequests).where(eq(permissionRequests.id, resumeRequestId)).limit(1) : [];
  // 사용자 락을 얻었다는 것은 이 컨테이너를 쥔 job 이 없다는 증거다(죽은 job 이 남긴 빈 칸을 채운다).
  if (request) await markReleased(db, request.id, now());
  const push = deps.push ?? noopPush;
  const notify = (ok: boolean, summary: string) => push.sendTaskDone({ userId, taskId, cardId: card.id, title: task.title ?? '작업', ok, summary }).catch(() => {});
  const patch = (ops: Parameters<typeof patchCard>[2]['ops']) => patchCard(db, redis, { userId, cardId: card.id, ops });

  const retitle = (done?: string) => retitleOps({ db, router: deps.router }, task, done);

  let session: ComputerSession | null = null;
  // 실패해도 이미 쓴 md 는 남긴다(명세 §8 — 리뷰 F13). 그래서 try 밖에 둔다.
  const resultFiles = new ResultFiles();
  /** 모델의 마지막 답 말풍선이 이미 나갔다(실패 고정 문구를 겹쳐 붙이지 않는다 — 리뷰 S13). */
  let answered = false;
  /** 사이트에서 누르거나 입력하려 한 적(실패한 것 포함): 한 번이라도 / 허락 답을 받은 뒤. */
  let touched = false;
  let touchedAfterAnswer = false;
  let permissionAnswered = Boolean(request);
  let messages: ModelMessage[] = [];
  let system = '';
  /** 누르기·입력을 시작했는데 결과를 적지 못했다. */
  let attempting = false;
  /** 새 말을 판정하는 중이면 끝나기를 기다린 뒤 읽는다: 되돌릴 수 없는 일 앞에서만 쓴다. */
  const heard = async () => {
    await waitNonePending(redis, 'judging', userId, JUDGE_WAIT_MS);
    return pendingInterrupt(db, taskId);
  };

  /**
   * 그만두라는 말로 끝낸다(둘째 조각 명세 §4). 누르거나 입력한 적이 있고 [report] 면 모델이 한 일을 말하고,
   * 되돌릴 수 없는 일이 됐는지(`end_declined` 를 부르지 않음)로 카드를 가른다.
   */
  const receipts = async (): Promise<string[]> =>
    receiptsInLabels((await db.select({ label: taskSteps.label }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq))).map((s) => s.label));

  const finishStopped = async (report: boolean): Promise<void> => {
    const actions = await actionsDone(db, taskId);
    let declined = true;
    let text = '';
    if (report && actions.length > 0) {
      declined = false;
      try {
        const history: ModelMessage[] = [...messages, { role: 'user', content: STOP_NOTICE }];
        for (let n = 0; n < 2 && !text; n += 1) {
          const step = await withStall(stallMs, (signal) => runAgentStep({ router: deps.router, system, messages: history, tools: declineToolSet(), abortSignal: signal, now: now() }));
          text = step.text;
          if (step.calls.length === 0) break;
          declined ||= step.calls.some((c) => c.name === END_DECLINED);
          history.push(...step.responseMessages, toolResultMessage(step.calls.map((call) => ({ call, ok: call.name === END_DECLINED, text: call.name === END_DECLINED ? END_DECLINED_RESULT : INTERRUPTED_CALL_TEXT }))));
        }
      } catch (e) {
        logFailure('task_stop_report_failed', { taskId }, e);
      }
    }
    text ||= stoppedText(task.title ?? '작업', actions, attempting);
    text = withReceipts(text, await receipts());
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: `task-final:${taskId}` });
    if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: resultFiles.list() }).catch((e) => logFailure('task_files_not_kept', { taskId }, e));
    const finishedAt = now();
    if (!(await transitionTask(db, taskId, 'succeeded', { finishedAt }))) return;
    await patch([
      ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
      { op: 'replace', path: '/status', value: 'succeeded' },
      { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
    ]);
    if (!declined) await notify(true, oneLine(text));
  };

  try {
    if (!(await transitionTask(db, taskId, 'provisioning'))) return;
    await patch([{ op: 'replace', path: '/status', value: 'provisioning' }]);
    if (resumeRequestId ? !saved : !handoff) throw new Error('넘겨받은 이력이 없다');
    if (saved && resumeRequestId) resultFiles.restore(saved.state.resultFiles);
    // 컴퓨터를 열기 전에 온 그만두라는 말.
    if (await takeCancel(db, taskId)) throw new StoppedError();

    const openSession = async (): Promise<ComputerSession> => {
      try {
        return await withStall(stallMs, () => deps.computer.open({ taskId, userId }));
      } catch (e) {
        // 여는 도중 멈췄으면 여는 쪽이 자기 흔적을 못 지우니 여기서 뒷정리를 부탁한다.
        if (e instanceof StalledError) await deps.computer.cleanup?.({ taskId }).catch(() => {});
        throw new ComputerOpenError(e);
      }
    };
    // 첫 호출이 허락 요청 하나면 컨테이너를 열지 않고 묻는다(명세 §6).
    const asksFirst = !resumeRequestId && !handoff!.truncated && handoff!.calls.length === 1 && handoff!.calls[0]!.name === ASK_PERMISSION && parsePermissionInput(handoff!.calls[0]!.input).ok;
    // 재개는 같은 taskId 의 남은 흔적을 먼저 지운다.
    if (resumeRequestId) await deps.computer.cleanup?.({ taskId });
    if (!asksFirst) session = await openSession();
    // 경과 시간에서 허락을 기다린 시간은 뺀다.
    let startedAt = request && task.startedAt ? new Date(task.startedAt.getTime() + (now().getTime() - request.createdAt.getTime())) : now();
    await transitionTask(db, taskId, 'running', { startedAt });
    await patch([
      ...(resumeRequestId ? await retitle() : []),
      { op: 'replace', path: '/status', value: 'running' },
      { op: 'replace', path: '/startedAt', value: startedAt.toISOString() },
      { op: 'replace', path: '/currentLabel', value: STARTING_LABEL },
    ]);
    await publishStatus(redis, userId, task.title ?? null);

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    // 모델을 부를 때마다 다시 만든다: 작업 중에 바뀐 자율 수준이 다음 호출부터 반영된다(둘째 조각 명세 §6).
    const systemNow = async (): Promise<string> => {
      const { pickleName, autonomy, rules, records, addresses, waiting } = await promptState(db, userId, taskId);
      return buildSystemPrompt({ userName: u?.name ?? '사용자', pickleName, computer: true, autonomy, rules, records, addresses, waiting });
    };
    const tools = { ...computerToolSet(), ...permissionToolSet(), ...declineToolSet() };
    /** 모델이 「거절됐거나 되묻느라 하지 않았다」고 알렸다. 그 뒤에 다시 허락을 받으면 거둔다. */
    let declined = false;
    /** 그 까닭이 「할 수 없다」다. */
    let cannot = false;
    /** 마지막 답이 어느 선택지와도 뜻이 같지 않은 채팅 말이다(허락이 확실하지 않다). */
    let freeAnswer = request?.answeredBy === 'chat' && !request.optionId;
    /** 허락 답을 받은 뒤 사이트에서 누르거나 입력한 적이 있다. */
    let acted = false;
    const limits = { ...DEFAULT_PERMISSION_LIMITS, ...deps.permission };
    let pending: AgentCall[] = [];
    let truncated = false;
    let fileWriteTried = false;
    let fileWritten = false;
    let lastToolOk = true;
    let seq = 0;
    let answer = '';
    /** 지금 연 가게 페이지(허락 카드의 사이트 줄). */
    let pageUrl: string | null = null;
    if (request && saved) {
      const steps = await db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
      seq = Math.max(saved.state.stepCount, steps.at(-1)?.seq ?? 0);
      ({ fileWriteTried, fileWritten, lastToolOk } = saved.state.flags);
      acted = saved.state.flags.acted === true;
      touched = touchedAfterAnswer = saved.state.flags.touched === true;
      messages = [
        ...saved.messages,
        toolResultMessage([{ call: { id: request.callId, name: ASK_PERMISSION, input: {} }, ok: true, text: permissionResultText(request.answeredBy, request.answerText!, optionLabelOf(request)) }]),
        { role: 'user', content: resumeNotice(steps.filter((s) => s.tool !== ASK_PERMISSION)) },
      ];
    } else {
      // 이어지는 도구 결과와 한 덩이로 합쳐져 그 응답의 모든 tool_use 에 결과가 대응한다.
      messages = [...handoff!.messages, ...(handoff!.doneResults?.length ? [toolResultMessage(handoff!.doneResults)] : [])];
      pending = handoff!.calls;
      truncated = handoff!.truncated === true;
    }

    for (;;) {
      if (pending.some((c) => c.name === ASK_PERMISSION)) {
        if (seq + pending.length > maxSteps) throw new StepLimitError(`도구 호출이 ${maxSteps}번을 넘는다`);
        const refuse = (text: string) => messages.push(toolResultMessage(pending.map((call) => ({ call, ok: false, text }))));
        const call = pending[0]!;
        seq += pending.length;
        if (await heard()) refuse(INTERRUPTED_CALL_TEXT);
        else if (truncated) refuse(TRUNCATED_CALL_TEXT);
        else if (pending.length > 1) refuse(PERMISSION_ALONE_TEXT);
        else {
          const parsed = parsePermissionInput(call.input);
          if (!parsed.ok) refuse(parsed.error);
          else {
            const askedAt = now();
            const input = await withSiteRow(db, { userId, messageId: task.messageId, pageUrl, input: parsed.value });
            const asked = await askPermission({ db, redis }, limits, {
              userId,
              taskId,
              taskCardId: card.id,
              callId: call.id,
              input,
              resume: { messages: shrinkHistory(messages), state: { seq, resultFiles: resultFiles.list(), flags: { fileWriteTried, fileWritten, lastToolOk, acted, touched: touchedAfterAnswer }, stepCount: seq } },
              now: askedAt,
              noContainer: !session,
            });
            if ('error' in asked) refuse(asked.error);
            else {
              const titled = await cardTitleOps({ db }, task, parsed.value);
              if (titled.length > 0) await patch(titled);
              await publishStatus(redis, userId, null);
              // 기다림을 늦추지 않게 발송은 따로 둔다.
              void push.sendPermissionRequest({ userId, requestId: asked.requestId, taskId, cardId: asked.cardId, title: parsed.value.title }).catch(() => {});
              // 컨테이너를 쥐지 않는 대기: job 을 끝내고 답이 오면 재개 job 이 잇는다.
              if (!asked.held) return;
              const resumed = await awaitAnswer(
                { db, redis },
                { userId, taskId, requestId: asked.requestId, startedAt, askedAt, holdUntil: asked.holdUntil, pollMs: limits.pollMs, now, stop: deps.stop, alive: session!.alive?.bind(session) },
              );
              // 이어 갈 수 없다: 작업은 허락 대기에 남고 컴퓨터만 내린다.
              if (!resumed) return;
              startedAt = resumed.startedAt;
              permissionAnswered = true;
              declined = false;
              cannot = false;
              freeAnswer = resumed.answeredBy === 'chat' && !resumed.optionId;
              await patch([
                ...(await retitle()),
                { op: 'replace', path: '/status', value: 'running' },
                { op: 'replace', path: '/startedAt', value: startedAt.toISOString() },
              ]);
              await publishStatus(redis, userId, task.title ?? null);
              messages.push(toolResultMessage([{ call, ok: true, text: permissionResultText(resumed.answeredBy, resumed.answer, resumed.optionLabel) }]));
            }
          }
        }
      } else if (pending.length > 0) {
        if (seq + pending.length > maxSteps) throw new StepLimitError(`도구 호출이 ${maxSteps}번을 넘는다`);
        const results: Parameters<typeof toolResultMessage>[0] = [];
        // 출력 상한에 걸리면 잘린 것은 마지막 호출뿐이다(모델 출력은 순서대로 나온다). 앞의 온전한 호출까지 버리면
        // 나눠 쓴 문서를 한 응답에 몰아 쓴 경우 매번 전부 버려져 같은 시도를 되풀이하다 단계 상한에 닿는다.
        const cutIndex = truncated ? pending.length - 1 : -1;
        for (const [index, call] of pending.entries()) {
          const cut = index === cutIndex;
          // 그만두거나 바꾸라는 말이 왔으면 남은 호출은 실행하지 않는다.
          if (await heard()) {
            results.push({ call, ok: false, text: INTERRUPTED_CALL_TEXT });
            continue;
          }
          // 작업 단계가 아니다: 카드에 줄을 남기지 않는다.
          if (call.name === END_DECLINED && !cut) {
            declined = true;
            cannot = (call.input as { cannot?: unknown } | null)?.cannot === true;
            results.push({ call, ok: true, text: cannot ? END_UNABLE_RESULT : END_DECLINED_RESULT });
            continue;
          }
          seq += 1;
          const startedStep = now();
          if (call.name === 'file_write') fileWriteTried = true;
          if (!cut && (call.name === 'browser_click' || call.name === 'browser_type')) {
            touched = true;
            if (permissionAnswered) touchedAfterAnswer = true;
          }
          const outcome: ToolOutcome = cut
            ? { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: TRUNCATED_CALL_TEXT }
            : isComputerToolName(call.name)
              ? await withStall(stallMs, () => ((attempting ||= call.name === 'browser_click' || call.name === 'browser_type'), session!.run(call.name, call.input, { seq })))
              : { ok: false, label: stepLabel(call.name, call.input, { failed: true }), text: `알 수 없는 도구: ${call.name}` };
          if (cut) logFailure('tool_call_truncated', { taskId, seq, tool: call.name }, new Error('출력 상한에 걸린 도구 호출'));
          resultFiles.record(call, outcome);
          if (shopOf(outcome.pageUrl)) pageUrl = outcome.pageUrl!;
          if (call.name === 'file_write' && outcome.ok) fileWritten = true;
          if (permissionAnswered && outcome.ok && (call.name === 'browser_click' || call.name === 'browser_type')) acted = true;
          if (isComputerToolName(call.name) && !cut) lastToolOk = outcome.ok; // 잘려서 버린 호출은 도구가 실패한 것이 아니다
          await db.update(tasks).set({ heartbeatAt: now() }).where(eq(tasks.id, taskId));
          await db.insert(taskSteps).values({ taskId, seq, tool: call.name, label: outcome.label, input: loggedInput(call.input), outputRef: outcome.outputRef ?? null, startedAt: startedStep, endedAt: now() });
          attempting = false;
          await patch([
            { op: 'add', path: '/steps/-', value: { seq, tool: call.name, label: outcome.label } },
            { op: 'replace', path: '/currentLabel', value: outcome.label },
          ]);
          results.push({ call, ok: outcome.ok, text: outcome.text, ...(outcome.image ? { image: outcome.image } : {}) });
        }
        messages.push(toolResultMessage(results));
      }
      const note = await takeInterrupt(db, taskId);
      system = await systemNow();
      if (note?.kind === 'cancel') throw new StoppedError();
      if (note) {
        messages.push({ role: 'user', content: changeNotice(note.texts) });
        declined = false;
        cannot = false;
      }
      // 묻지 못하고 이어 가는데 아직 컴퓨터가 없으면 이제 연다.
      session ??= await openSession();
      const step = await withStall(stallMs, (signal) => runAgentStep({ router: deps.router, system, messages, tools, abortSignal: signal, now: now() }));
      messages.push(...step.responseMessages);
      truncated = step.truncated;
      if (step.calls.length === 0) {
        // 답을 만드는 사이에 온 말이 있으면 그 답은 버리고 말을 받아 다시 한다.
        await waitNonePending(redis, 'judging', userId, JUDGE_WAIT_MS);
        if (!(await sealTask(db, taskId))) {
          pending = [];
          continue;
        }
        answer = step.text;
        break;
      }
      pending = step.calls;
    }
    if (!answer) throw new Error('모델이 빈 답을 돌려줬다');
    answer = withReceipts(answer, await receipts());

    // 요약 말풍선 → 파일 카드 순서(채팅에서 요약 밑에 카드가 붙는다). 보관에 실패하면 작업은 실패로 닫힌다.
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: answer }, clientId: `task-final:${taskId}` });
    answered = true;
    if (fileWriteTried && !fileWritten) throw new FileNotSavedError('file_write 가 하나도 성공하지 못했다');
    // 마지막 도구가 실패한 채 말로만 끝난 일(페이지를 못 열어 문서를 못 만든 경우)은 완료가 아니다.
    // 중간에 한 번 실패해도 뒤 단계가 성공했으면(다른 페이지로 돌아간 경우 등) 요약 답만으로 성립한다(명세 §8).
    // 파일이 하나 남았어도 마지막 도구가 실패했으면 요청의 나머지를 못 한 것이다(메모만 쓰고 열지 못한 주소 같은 경우, S17): 완료가 아니다. 쓴 문서는 실패 뒤에도 남는다.
    // 허락 답 없이 알린 「하지 않았다」는 도구 실패를 덮지 않는다.
    if (!lastToolOk && !(declined && permissionAnswered)) throw new NoResultError(fileWritten ? '문서는 남겼지만 마지막 도구가 실패로 끝났다' : '결과 파일 없이 마지막 도구가 실패로 끝났다');
    if (declined && cannot) throw new UnableError('할 수 없는 일이다');
    if (deps.store) await saveResultFiles({ db, redis, store: deps.store, userId, taskId, files: resultFiles.list() }).catch((e) => { throw new StorageError(e); });
    // 허락이 확실하지 않은 답 뒤에 아무 동작도 하지 않고 끝났으면 「완료」로 보이지 않게 한다(명세 §6).
    if (freeAnswer && !acted && !fileWritten) declined = true;
    const finishedAt = now();
    // 하지 않고 끝난 일의 제목은 마지막 부탁 그대로 둔다.
    const retitled = declined ? [] : await retitle(answer);
    await transitionTask(db, taskId, 'succeeded', { finishedAt });
    await patch([
      ...retitled,
      // 작업 상태는 `succeeded` 그대로다(옛 앱도 읽는다). 거절로 끝난 것은 카드 상태의 `declined` 로 가른다.
      ...(declined ? [{ op: 'add' as const, path: '/declined', value: true }] : []),
      { op: 'replace', path: '/status', value: 'succeeded' },
      { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
    ]);
    await notify(true, oneLine(declined ? `${DECLINED_TEXT} · ${answer}` : answer));
  } catch (e) {
    // 그만두라는 말이 온 작업은 그 뒤 오류가 나도 실패가 아니다.
    if (e instanceof StoppedError || (await takeCancel(db, taskId))) {
      if (!(e instanceof StoppedError)) logFailure('task_stopped_after_error', { taskId }, e);
      await finishStopped(e instanceof StoppedError);
      return;
    }
    const code = e instanceof ComputerOpenError ? 'computer_unavailable' : errorCodeOf(e);
    logFailure('task_failed', { taskId, code }, e instanceof ComputerOpenError ? e.cause : e);
    const finishedAt = now();
    if (await transitionTask(db, taskId, 'failed', { errorCode: code, finishedAt })) {
      await patch([
        { op: 'replace', path: '/status', value: 'failed' },
        { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() },
      ]).catch((pe) => console.error('[worker] 실패 카드 패치 실패', { taskId }, pe));
      // 이미 쓴 md 는 실패해도 보관함·파일 카드로 남긴다(보관이 실패해 닫힌 경우는 다시 하지 않는다).
      const kept = deps.store && code !== 'storage_failed' ? resultFiles.size : 0;
      // 피클이 이미 답으로 사정을 말했으면(결과 없음·파일 못 씀) 고정 문구는 겹쳐 붙이지 않는다. 카드의 「실패」로 충분하고,
      // 남긴 문서는 뒤따르는 파일 카드가 보여 준다(문서가 남았을 때도 말풍선이 둘이 되어 뜻이 겹쳤다, S22).
      const silent = answered && (code === 'unable' || code === 'no_result' || code === 'file_not_saved');
      const failed = taskFailedText(code, kept, !(permissionAnswered ? touchedAfterAnswer : touched));
      const text = answered ? failed : withReceipts(failed, await receipts().catch(() => []));
      if (!silent) await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text, [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${taskId}` }).catch((pe) => console.error('[worker] 실패 안내 실패', { taskId }, pe));
      if (kept > 0) await saveResultFiles({ db, redis, store: deps.store!, userId, taskId, files: resultFiles.list() }).catch((se) => logFailure('task_files_not_kept', { taskId }, se));
      await notify(false, oneLine(text));
    }
  } finally {
    // 끝났든 실패했든 컴퓨터는 바로 내린다.
    if (session) await session.close().catch((ce) => console.error('[worker] 컴퓨터 내리기 실패', { taskId }, ce));
    await publishStatus(redis, userId, null).catch(() => {});
  }
}
