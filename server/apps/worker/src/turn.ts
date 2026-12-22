import type { ModelMessage } from 'ai';
import { and, desc, eq, gt, inArray, isNotNull, isNull, like, notLike, or, lte, max, sql } from 'drizzle-orm';
import { cards, messages, permissionRequests, tasks, users, type Db } from '@pickle/db';
import {
  ASK_PERMISSION,
  buildSystemPrompt,
  permissionToolSet,
  computerToolSet,
  keywordTitle,
  REQUEST_ACCESS,
  REQUEST_CARD,
  vaultTurnToolSet,
  isComputerToolName,
  LlmNotConfiguredError,
  logFailure,
  ModelTimeoutError,
  NOT_CONFIGURED_TEXT,
  runAgentStep,
  suggestTaskTitle,
  titleSource,
  SYSTEM_BODY_FLAG,
  toModelMessages,
  TURN_FAILED_TEXT,
  TURN_NO_RESPONSE_TEXT,
  isSettingToolName,
  isSmallTalk,
  followUpOfReply,
  replacedBy,
  isApartOrder,
  type FollowUp,
  settingToolSet,
  dropWaitingToolSet,
  SETTING_GUIDE,
  toolResultMessage,
  type HistoryItem,
  type ModelRouter,
} from '@pickle/agent';
import { VAULT_CARD_REF } from '@pickle/protocol';
import type { VaultCardState } from '@pickle/vault';
import { clearPending, createTaskCard, patchCard, postMessage, publishStatus, STATUS_TTL_SECONDS, waitNonePending, type PermissionCardState, type TaskCardState } from '@pickle/events';
import type { ChatDeps } from './chat.js';
import { answerByChat, applyChange, askBack, CLASSIFY_TIMEOUT_MS, type Ask } from './chatAnswer.js';
import { doneWork, promptState } from './promptState.js';
import { actionsDone, runningTasks } from './interrupt.js';
import { optionLabelOf } from './permission.js';
import { runSettingTools } from './settings.js';
import { ACTIVE_STATUSES, transitionTask } from './taskState.js';
import type { Handoff } from './task.js';
import { INPUT_WAITING_LABEL, vaultSecrets } from './vaultInput.js';
import { taskFailedText, taskRecordText, permissionRecordText, vaultRecordText, stoppedText, TASK_STATUS_TEXT } from './texts.js';

/** 모델 입력에 넣는 최근 말풍선 수. */
export const HISTORY_LIMIT = 30;
/**
 * 대화 차례 하나가 쓸 수 있는 시간. 넘으면 끊고 실패 말풍선을 낸다. 짧은 말에 몇 분씩 「생각 중...」이 이어지지 않게 한다
 * (리뷰 F12: 연결이 늦게 실패하면 SDK 재시도까지 3분이 걸렸다).
 */
export const TURN_DEADLINE_MS = 60_000;

const THINKING = '생각 중...';
const TYPING = '입력 중…';
/** 대화 차례 하나의 모델 호출 상한. */
const MAX_TURN_CALLS = 3;

/** 판정 뒤, 잡혀 있던 버튼 답이 확정되기를 기다리는 최장 시간. */
const HELD_ANSWER_WAIT_MS = 2_000;

/** 대화가 열린 온보딩 단계(자율 수준 고르기부터). */
const CHAT_STEPS = new Set(['autonomy', 'done']);

/**
 * 대화 차례(명세 §8): 지금까지의 이력으로 모델 호출(컴퓨터 도구 없음) → 피클 말풍선.
 * 상태 줄은 「생각 중...」 → 「입력 중…」 → 없음. 같은 말에는 답이 한 번만 나간다(고정 clientId).
 *
 * 이력은 말풍선 하나 기준이 아니라 지금까지의 전체(최근 HISTORY_LIMIT 개)다. 앞 차례의 답도 보여야 모델이
 * 이미 답한 말에 거듭 답하지 않는다. 더 나중 사용자 말이 이미 있으면 이 차례는 건너뛴다 — 그 말의 차례가
 * 밀린 말을 한꺼번에 보고 한 번만 답한다.
 * 모델 호출이 안 되면(자격 없음·오류) 그 이유를 말풍선으로 알린다(`body.system` — 이력에는 넣지 않는다).
 */
export interface TurnOptions {
  /** 있으면 컴퓨터 도구를 모델에 보이고, 첫 호출에서 차례를 끝내고 작업을 넘긴다. 없으면 도구 없이 답만 한다. */
  computerQueue?: {
    enqueue(taskId: string, userId: string): Promise<void>;
    /** 채팅 답을 확정했는데 컨테이너가 이미 내려갔을 때 이어 갈 job. */
    enqueueResume?(taskId: string, userId: string, requestId: string): Promise<void>;
  };
  /** 차례 하나의 시간 한도(ms). 시험에서 당긴다. */
  deadlineMs?: number;
  /** 채팅 답 판정의 시간 한도(ms, 기본 10초). */
  classifyTimeoutMs?: number;
  /** 모델에 알리는 지금 시각. 시험에서 당긴다. */
  now?: () => Date;
  /** 비밀 보관이 연결돼 있다: 비밀 목록을 프롬프트에 넣고 접근 도구를 보인다. */
  vault?: boolean;
}


/** `ids` 호출의 도구 결과를 뺀다. 빈 도구 메시지는 버린다. */
function withoutResults(messages: ModelMessage[], ids: string[]): ModelMessage[] {
  return messages.flatMap((m): ModelMessage[] => {
    if (m.role !== 'tool') return [m];
    const content = m.content.filter((p) => p.type !== 'tool-result' || !ids.includes(p.toolCallId));
    return content.length > 0 ? [{ ...m, content }] : [];
  });
}
export function createTurnRunner(router: ModelRouter, opts: TurnOptions = {}) {
  const run = createTurn(router, opts);
  return async (deps: ChatDeps, userId: string, messageId: string): Promise<void> => {
    try {
      await run(deps, userId, messageId);
    } finally {
      // 건너뛴 차례도 잡아 둔 버튼 답을 놓아 준다.
      await clearPending(deps.redis, 'judging', userId, messageId);
    }
  };
}

function createTurn(router: ModelRouter, opts: TurnOptions) {
  return async (deps: ChatDeps, userId: string, messageId: string): Promise<void> => {
    const { db, redis } = deps;
    const [m] = await db.select().from(messages).where(and(eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
    if (!m || m.role !== 'user' || m.seq == null) return;
    const replyId = `turn:${messageId}`;
    const [done] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, replyId))).limit(1);
    if (done) return; // 이미 답했다
    if ((m.body as { answered?: unknown }).answered) return; // 이미 허락의 답으로 처리했다
    const [handed] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, userId), eq(tasks.messageId, messageId))).limit(1);
    if (handed) return; // 이미 작업으로 넘겼다

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u || !CHAT_STEPS.has(u.onboardingStep)) return; // 온보딩 전에는 모델을 부르지 않는다
    // 더 나중 사용자 말(선택·허락 버튼 말풍선 제외)이 있으면 그 차례가 대신 답한다.
    const [latest] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.userId, userId), eq(messages.role, 'user'), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%')))))
      .orderBy(desc(messages.seq))
      .limit(1);
    if (latest && latest.id !== messageId) return;

    let text: string;
    let system = false;
    let reasked: FollowUp | null = null;
    let current: string | null = THINKING;
    await publishStatus(redis, userId, current);
    // 차례가 길어져도 상태가 TTL 로 사라지지 않게 갱신한다. worker 가 죽으면 TTL 뒤에 저절로 지워진다.
    const keepAlive = setInterval(() => void publishStatus(redis, userId, current).catch(() => undefined), (STATUS_TTL_SECONDS * 1000) / 3);
    keepAlive.unref();
    const startedAt = Date.now();
    const deadline = AbortSignal.timeout(opts.deadlineMs ?? TURN_DEADLINE_MS);
    try {
      try {
        // 도는 작업을 먼저 읽는다: 두 조회 사이에 카드가 뜬 작업이 어느 쪽에도 없는 일이 없게.
        const reachable = await runningTasks(db, userId);
        let state = await promptState(db, userId);
        const running = reachable.filter((r) => !state.open.some((w) => w.taskId === r.taskId));
        // 열린 카드를 닫을지는 판정이 정한다. 대화 모델의 `drop_waiting` 은 판정하지 못한 말에만 준다(#274).
        let judgeFailed = false;
        /** 아직 답하지 않은 말 전부. */
        let pendingText = (m.body as { text?: string }).text ?? '';
        let ask: Ask | null = null;
        /** 직전 피클 말풍선이 되묻고 남긴 것. */
        let followUp: FollowUp | undefined;
        /** 판정·바꾸는 말 전달에 넘기는 입력. */
        let answering: Parameters<typeof answerByChat>[1] | undefined;
        let saidIds: string[] = [];
        if (state.open.length > 0 || running.length > 0) {
          // 답하기 전에 이어 보낸 말은 함께 판정한다(앞 차례는 건너뛰었다).
          const { rows, pending: said } = await answeringView(db, m);
          const text = said.map((r) => (r.body as { text?: string }).text ?? '').filter(Boolean).join('\n');
          pendingText = text;
          const before = rows.findLast((r) => r.role === 'pickle' && r.kind === 'text')?.body as { text?: string; followUp?: FollowUp } | undefined;
          followUp = before?.followUp;
          saidIds = said.map((r) => r.id);
          answering = { router, userId, messageId, text, open: state.open, running, before: before?.text, followUp, timeoutMs: opts.classifyTimeoutMs ?? CLASSIFY_TIMEOUT_MS, computerQueue: opts.computerQueue };
          const judged = await answerByChat(deps, answering);
          judgeFailed = judged === 'failed';
          if (typeof judged === 'object') {
            await markAlso(db, messageId, saidIds);
            ask = judged;
          }
          if (judged === 'handled') {
            await markAlso(db, messageId, said.map((r) => r.id));
            await clearPending(redis, 'judging', userId, messageId);
            await applySettingsFromAnswer(deps, router, { userId, messageId, text, deadline }).catch((e) => logFailure('answer_settings_failed', { userId, messageId }, e));
            return;
          }
        }
        if (ask) {
          await clearPending(redis, 'judging', userId, messageId);
          await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: ask.ask, ...(ask.followUp ? { followUp: ask.followUp } : {}) }, clientId: replyId });
          return;
        }
        // 판정이 끝났다: 잡아 둔 버튼 답을 놓아 주고, 그 답이 확정된 뒤의 상태로 답한다.
        await clearPending(redis, 'judging', userId, messageId);
        if (state.open.length > 0 || running.length > 0) {
          await waitNonePending(redis, 'held', userId, HELD_ANSWER_WAIT_MS);
          state = await promptState(db, userId); // 판정하는 사이 버튼으로 닫혔을 수 있다
        }
        const userText = (m.body as { text?: string }).text ?? '';
        const active = await activeTasks(deps, userId);
        // 판정하는 사이 저장된 카드도 담게 여기서 다시 읽는다.
        let modelMessages: ModelMessage[] = toModelMessages(await historyOf(deps, (await answeringView(db, m)).rows));
        // 인사·감사로는 새 작업을 만들지 않는다(#299).
        const smallTalk = isSmallTalk(pendingText);
        const baseTools = { ...(opts.computerQueue && !smallTalk ? { ...computerToolSet(), ...permissionToolSet(), ...(opts.vault ? vaultTurnToolSet() : {}) } : {}), ...settingToolSet() };
        let said = '';
        let settingsRun = false;
        /** 새 부탁이 기다리는 일을 대신해 닫은 작업: 새 일은 그 내용을 이어받는다. */
        const dropped: Array<{ taskId: string; task: string }> = [];
        // `set_*` 는 그 자리에서 실행하고 결과를 돌려 다시 부른다. 차례를 끝내는 것은 도구 없는 답·컴퓨터 도구·호출 상한이다.
        for (let n = 1; ; n += 1) {
          const lateAnswers = await buttonAnswersAfter(deps, userId, m.seq);
          const canDrop = judgeFailed && state.open.length > 0;
          const step = await runAgentStep({
            router,
            system: buildSystemPrompt({ userName: u.name ?? '사용자', pickleName: state.pickleName, activeTasks: active, computer: opts.computerQueue !== undefined, notDelivered: true, apart: isApartOrder(pendingText), autonomy: state.autonomy, rules: state.rules, records: state.records, addresses: state.addresses, done: await doneWork(db, userId), settingTools: true, waiting: state.waiting, dropWaiting: canDrop, lateAnswers, running: running.length > 0, ...(opts.vault ? { vault: { secrets: await vaultSecrets(db, userId), turn: opts.computerQueue !== undefined } } : {}) }),
            messages: modelMessages,
            tools: canDrop ? { ...baseTools, ...dropWaitingToolSet() } : baseTools,
            abortSignal: deadline,
            now: opts.now?.() ?? new Date(),
          });
          const settingCalls = step.calls.filter((c) => isSettingToolName(c.name));
          const calls = smallTalk ? [] : step.calls.filter((c) => isComputerToolName(c.name) || c.name === ASK_PERMISSION || (opts.vault && c.name === REQUEST_ACCESS || (opts.vault && c.name === REQUEST_CARD)));
          const results = await runSettingTools({ db, redis, userId, messageId, userText, waiting: canDrop ? state.open : undefined }, settingCalls);
          settingsRun ||= settingCalls.length > 0;
          dropped.push(...results.flatMap((r) => r.dropped ?? []));
          // 주지 않은 도구를 부르면 SDK 가 오류 결과를 붙인다. 결과는 우리가 붙이므로 겹치지 않게 뺀다.
          const responses = withoutResults(step.responseMessages, settingCalls.map((c) => c.id));
          // 서버 알림 말풍선이 나간 응답에서 모델이 도구 앞에 한 말은 같은 안내다(#192).
          const spoken = results.some((r) => r.noticed) ? '' : step.text;
          if (calls.length > 0 && opts.computerQueue) {
            // 새 작업이 열린 카드를 대신하면 옛 카드의 바꾸는 말로 전한다. 어느 것인지 모르면 새 카드를 띄우지 않고 되묻는다(#306).
            const replaced = answering && dropped.length === 0 ? replacedBy(pendingText, state.open, running) : null;
            if (replaced?.kind === 'one') {
              if ((await applyChange(deps, answering!, replaced.id, pendingText)) === 'handled') {
                await markAlso(db, messageId, saidIds);
                return;
              }
              // 그사이 카드가 닫혔다: 새 일로 넘긴다.
            } else if (replaced) {
              const again = askBack(replaced.ask, pendingText);
              await markAlso(db, messageId, saidIds);
              await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: again.ask, followUp: again.followUp }, clientId: replyId });
              return;
            }
            // 첫 컴퓨터 도구 호출: 대화 차례는 여기서 끝나고 작업이 이어받는다.
            await handOff(deps, opts.computerQueue, router, { userId, messageId, userText, deadline, leadIn: spoken, replaced: dropped.length > 0, apartFrom: state.open.map((w) => w.requestId), messageSeq: m.seq, handoff: { messages: [...modelMessages, ...responses], calls, ...(step.truncated ? { truncated: true } : {}), ...(results.length > 0 ? { doneResults: results } : {}) } });
            return;
          }
          // 답을 만드는 사이에 눌린 버튼은 그 답이 모른다: 도구를 부르지 않은 답은 버리고 다시 만든다.
          if (step.calls.length === 0 && n < MAX_TURN_CALLS && (await buttonAnswersAfter(deps, userId, m.seq)).length > lateAnswers.length) continue;
          said = spoken || said;
          if (settingCalls.length === 0 || n >= MAX_TURN_CALLS) break;
          // 알림 말풍선으로 답이 끝난 말은 다시 부르지 않는다: 이어 부른 답은 알림을 다른 말로 되풀이했다(#251).
          if (results.every((r) => r.answersAll)) break;
          modelMessages = [...modelMessages, ...responses, toolResultMessage(results)];
          state = await promptState(db, userId);
        }
        text = said;
        // 대화 모델이 바꾸는 말을 두고 되물었으면 다음 말이 그 답인지 볼 수 있게 남긴다.
        if (answering && dropped.length === 0) {
          // 앞의 되물음에 답하다 다시 「바꿀까요?」라고 물었으면 앞의 부탁을 잇는다(두 번 되묻기).
          const chained = followUp && /바꿀|바꿔|변경|대신/.test(text) && !/주문해|시켜|알려/.test(pendingText) ? followUp.asked : undefined;
          reasked = followUpOfReply(pendingText, text, state.open, running, chained);
        }
        // 카드를 닫고 모델이 말이 없으면 닫았다는 것을 알린다: 버튼 거절에는 답이 오는데 채팅 거절만 조용했다(#274).
        if (!text) text = (await Promise.all(dropped.map(async (d) => stoppedText(d.task, await actionsDone(db, d.taskId))))).join('\n');
        if (!text && smallTalk && !settingsRun) text = '별말씀을요.';
        // `set_*` 를 실행한 차례는 빈 답이 정상이다(말풍선 없음).
        if (!text && settingsRun) {
          // 말풍선 없이 끝난 말에도 처리 표식을 남긴다: 다음 말의 판정에 다시 섞이지 않게.
          await db.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { settings: true } })}::jsonb` }).where(eq(messages.id, messageId));
          return;
        }
        if (!text) throw new Error('모델이 빈 답을 돌려줬다');
        current = TYPING;
        await publishStatus(redis, userId, current);
      } catch (e) {
        system = true;
        const noResponse = e instanceof ModelTimeoutError || (deadline.aborted && e === deadline.reason);
        text = e instanceof LlmNotConfiguredError ? NOT_CONFIGURED_TEXT : noResponse ? TURN_NO_RESPONSE_TEXT : TURN_FAILED_TEXT;
        if (!(e instanceof LlmNotConfiguredError)) logFailure('turn_failed', { userId, messageId, elapsedMs: Date.now() - startedAt, deadlineHit: deadline.aborted }, e);
      }
      await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: system ? { text, [SYSTEM_BODY_FLAG]: true } : { text, ...(reasked ? { followUp: reasked } : {}) }, clientId: replyId });
    } finally {
      clearInterval(keepAlive);
      await publishStatus(redis, userId, null);
    }
  };
}

type MessageRow = typeof messages.$inferSelect;

/**
 * 지금 답하는 말 [m] 기준의 이력. `pending` 은 아직 답하지 않은 사용자 말(m 까지)이고, `rows` 에서 맨 뒤에 온다.
 * 저장 순서는 믿지 않는다: 앞 차례의 답·카드와 작업의 허락 카드는 이어 보낸 말보다 뒤에 저장된다(#268).
 * m 보다 나중의 사용자 말은 그 말의 차례가 답하므로 뺀다.
 */
export async function answeringView(db: Db, m: MessageRow): Promise<{ rows: MessageRow[]; pending: MessageRow[] }> {
  const all = (await db.select().from(messages).where(eq(messages.userId, m.userId)).orderBy(desc(messages.seq)).limit(HISTORY_LIMIT)).reverse();
  const replies = new Set(all.flatMap((r) => /^(?:turn|lead|confirm|autonomy):([^:]+)/.exec(r.clientId ?? '')?.[1] ?? []));
  const earlier = all.filter((r) => r.role === 'user' && r.seq! < m.seq! && !r.clientId?.startsWith('perm:'));
  const handed = earlier.length > 0 ? await db.select({ id: tasks.messageId }).from(tasks).where(inArray(tasks.messageId, earlier.map((r) => r.id))) : [];
  for (const t of handed) replies.add(t.id!);
  const done = (r: MessageRow) => replies.has(r.id) || !!(r.body as { answered?: unknown }).answered || !!r.clientId?.startsWith('choice:');
  const pending = [...earlier.slice(earlier.findLastIndex(done) + 1), m];
  const ids = new Set(pending.map((r) => r.id));
  const rest = all.filter((r) => !ids.has(r.id) && !(r.role === 'user' && r.seq! > m.seq! && !r.clientId?.startsWith('perm:')));
  return { rows: [...rest, ...pending], pending };
}

/** 허락의 답에 규칙 말이 섞였을 수 있어(「응 해줘, 앞으로 …」) `set_*` 만 허용한 가벼운 호출을 한 번 돌린다. 답 말풍선은 내지 않는다. */
async function applySettingsFromAnswer(deps: ChatDeps, router: ModelRouter, o: { userId: string; messageId: string; text: string; deadline: AbortSignal }): Promise<void> {
  const { rules } = await promptState(deps.db, o.userId);
  const system = [
    '사용자의 말은 허락 요청에 대한 답이고 이미 처리했습니다. 그 말에 앞으로의 규칙을 정하거나 지우라는 뜻이 함께 있으면 set_* 도구를 부릅니다. 없으면 아무 도구도 부르지 않습니다.',
    SETTING_GUIDE,
    ...rules.map((r) => `[${r.no}] ${r.text}`),
  ].join('\n');
  const step = await runAgentStep({ router, role: 'light', system, messages: [{ role: 'user', content: o.text }], tools: settingToolSet(), maxOutputTokens: 1_000, abortSignal: o.deadline });
  await runSettingTools({ db: deps.db, redis: deps.redis, userId: o.userId, messageId: o.messageId, userText: o.text }, step.calls.filter((c) => isSettingToolName(c.name)));
}

/**
 * 말풍선을 모델 이력으로 바꾼다. 사용자에게 보인 안내(실패·오류)는 원문 대신 짧은 기록으로 넣고, 작업 카드는 제목·상태·한 일(카드 단계) 한 줄로 넣는다.
 * 실패를 이력에서 통째로 빼면 모델은 맡은 일이 아직 안 끝난 줄 알고 「안녕」에도 그 일을 다시 시작했다(리뷰 F12).
 * 오류로 답하지 못한 차례는 「답하지 못함」으로 닫는다 — 답 없는 요청으로 남아 다음 차례가 이어받지 않게.
 */
export async function historyOf(deps: Pick<ChatDeps, 'db'>, rows: Array<typeof messages.$inferSelect>): Promise<HistoryItem[]> {
  const cardIds = rows.filter((r) => r.kind === 'card').map((r) => (r.body as { cardId?: unknown }).cardId).filter((id): id is string => typeof id === 'string');
  const cardRows = cardIds.length > 0 ? await deps.db.select({ id: cards.id, state: cards.state, requestId: cards.requestId, bundleRef: cards.bundleRef }).from(cards).where(inArray(cards.id, cardIds)) : [];
  const cardById = new Map(cardRows.map((c) => [c.id, c]));
  const requestIds = cardRows.map((c) => c.requestId).filter((id): id is string => id !== null);
  const requestRows = requestIds.length > 0 ? await deps.db.select({ id: permissionRequests.id, options: permissionRequests.options, optionId: permissionRequests.optionId, answeredAt: permissionRequests.answeredAt }).from(permissionRequests).where(inArray(permissionRequests.id, requestIds)) : [];
  const optionLabels = new Map(requestRows.map((q) => [q.id, optionLabelOf(q)]));
  const answeredAt = new Map(requestRows.map((q) => [q.id, q.answeredAt]));
  const out: HistoryItem[] = [];
  for (const r of rows) {
    const body = r.body as Record<string, unknown>;
    if (r.kind === 'text' && typeof body.text === 'string') {
      if (!body[SYSTEM_BODY_FLAG]) out.push({ role: r.role as 'user' | 'pickle', text: body.text });
      else if (r.clientId?.startsWith('turn:')) out.push({ role: 'pickle', text: '[기록] 이 말에는 오류로 답하지 못했다.' });
      else if (r.clientId?.startsWith('task-failed:')) out.push({ role: 'pickle', text: `[기록] 작업이 끝나지 못했다: ${body.text}` });
    } else if (r.kind === 'choice' && typeof body.text === 'string' && Array.isArray(body.options)) {
      // 선택 말풍선도 피클이 한 질문이다. 사용자가 버튼 대신 번호로 답해도 무슨 질문이었는지 알게 번호를 붙여 넣는다(#118).
      const opts = (body.options as Array<{ title?: string; description?: string }>).map((o, i) => `${i + 1}. ${o.title ?? ''}: ${o.description ?? ''}`);
      out.push({ role: 'pickle', text: `${body.text}\n${opts.join('\n')}` });
    } else if (r.kind === 'card') {
      const card = cardById.get(String(body.cardId));
      if (card?.bundleRef === VAULT_CARD_REF) out.push({ role: 'pickle', text: vaultRecordText(card.state as VaultCardState) });
      else if (card) out.push({ role: 'pickle', text: card.requestId ? permissionRecordText(card.state as PermissionCardState, optionLabels.get(card.requestId), answeredAt.get(card.requestId)) : taskRecordText(card.state as TaskCardState) });
    } else if (r.kind === 'file' && typeof body.name === 'string') {
      out.push({ role: 'pickle', text: `[기록] 문서 ${body.name} 을 보관함에 남겼다.` });
    }
  }
  return out;
}

/** 이 말보다 먼저 떠 있던 허락 카드 가운데, 말을 보낸 뒤에 버튼으로 답한 것. 그 말은 반영되지 않았다. */
async function buttonAnswersAfter(deps: ChatDeps, userId: string, seq: number): Promise<Array<{ title: string; rows: Array<{ label: string; value: string }>; answer: string }>> {
  const bubbles = await deps.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), like(messages.clientId, 'perm:%'), gt(messages.seq, seq)));
  const ids = bubbles.map((b) => (b.body as { permission?: { requestId?: string } }).permission?.requestId).filter((id): id is string => !!id);
  if (ids.length === 0) return [];
  const rows = await deps.db
    .select({ title: permissionRequests.title, rows: permissionRequests.rows, answer: permissionRequests.answerText })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.userId, userId), inArray(permissionRequests.id, ids)));
  return rows.map((r) => ({ title: r.title, rows: r.rows as Array<{ label: string; value: string }>, answer: r.answer ?? '' }));
}

/** 진행 중인 작업의 제목과 현재 단계 줄(모델이 새 말에 답할 때 본다). */
async function activeTasks(deps: ChatDeps, userId: string): Promise<Array<{ title: string; step: string | null; told?: string }>> {
  const rows = await deps.db
    .select({ id: tasks.id, title: tasks.title, status: tasks.status, state: cards.state, interrupt: tasks.interrupt })
    .from(tasks)
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, [...ACTIVE_STATUSES])))
    .orderBy(tasks.queuedAt);
  const told = await toldToTasks(deps, userId);
  return rows.map((r) => ({
    ...(told.has(r.id) ? { told: told.get(r.id) } : {}),
    title: r.title ?? '작업',
    // 그만두라고 전한 일은 아직 안 닫혔어도 「준비하는 중」이 아니다(#306).
    step: r.interrupt?.kind === 'cancel' ? '그만두는 중' : r.status === 'running' ? ((r.state as TaskCardState | null)?.currentLabel ?? null) : r.status === 'awaiting_permission' ? ((r.state as TaskCardState | null)?.currentLabel === INPUT_WAITING_LABEL ? '입력 대기' : TASK_STATUS_TEXT.awaiting_permission!) : '준비하는 중',
  }));
}

/** 채팅으로 작업에 전한 말(허락의 답·도는 작업의 취소·변경). 작업마다 가장 최근 것. */
async function toldToTasks(deps: ChatDeps, userId: string): Promise<Map<string, string>> {
  const said = await deps.db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.userId, userId), eq(messages.role, 'user'), sql`(${messages.body}->'answered') ?| array['requestId', 'taskId']`))
    .orderBy(desc(messages.seq))
    .limit(HISTORY_LIMIT);
  const bodies = said.map((m) => m.body as { text?: string; answered: { requestId?: string; taskId?: string } });
  const requestIds = bodies.flatMap((b) => b.answered.requestId ?? []);
  const requests = requestIds.length > 0 ? await deps.db.select({ id: permissionRequests.id, taskId: permissionRequests.taskId }).from(permissionRequests).where(inArray(permissionRequests.id, requestIds)) : [];
  const taskOf = new Map(requests.map((r) => [r.id, r.taskId]));
  const out = new Map<string, string>();
  for (const b of bodies) {
    const taskId = b.answered.taskId ?? taskOf.get(b.answered.requestId ?? '');
    if (taskId && b.text && !out.has(taskId)) out.set(taskId, b.text);
  }
  return out;
}

/** 함께 판정한 앞선 말에도 같은 처리 표식을 남긴다: 뒤의 작업 제목에 섞이지 않게. */
async function markAlso(db: Db, messageId: string, ids: string[]): Promise<void> {
  const others = ids.filter((id) => id !== messageId);
  if (others.length === 0) return;
  const [latest] = await db.select({ body: messages.body }).from(messages).where(eq(messages.id, messageId));
  const answered = (latest?.body as { answered?: unknown } | undefined)?.answered;
  if (answered) await db.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered })}::jsonb` }).where(inArray(messages.id, others));
}

interface HandOffInput {
  userId: string;
  messageId: string;
  userText: string;
  /** 모델이 도구를 부르기 전에 한 말(있으면 말풍선으로 먼저 나간다). */
  leadIn: string;
  /** 차례의 시간 한도. 제목 짓기도 이 안에서 끝낸다. */
  deadline: AbortSignal;
  handoff: Handoff;
  /** 답을 기다리는 허락 요청들. */
  apartFrom: string[];
  /** 새 부탁이 기다리는 일을 대신해 닫았다. */
  replaced: boolean;
  /** 이번 말의 번호. */
  messageSeq: number;
}

/**
 * 새 일의 제목에 쓰는 말: 따로 기다리는 일의 허락 카드나 마친 작업의 카드 가운데 마지막 것이 뜬 뒤의 사용자 말. 그 앞의 말은
 * 그 일들의 부탁이라, 넣으면 두 일이 한 제목으로 합쳐진다(#219, #245). 그런 카드가 없거나 새 부탁이 기다리는 일을 대신하면 null.
 */
async function saidSinceOtherWork(db: Db, o: HandOffInput): Promise<string[] | null> {
  if (o.replaced) return null;
  const [card] = await db
    .select({ seq: max(messages.seq) })
    .from(cards)
    .innerJoin(messages, eq(messages.id, cards.messageId))
    .innerJoin(tasks, eq(tasks.id, cards.taskId))
    .where(and(eq(tasks.userId, o.userId), or(and(isNull(cards.requestId), or(eq(tasks.status, 'succeeded'), isNotNull(tasks.interrupt))), o.apartFrom.length > 0 ? inArray(cards.requestId, o.apartFrom) : undefined)));
  if (card?.seq == null) return null;
  const rows = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(eq(messages.userId, o.userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), gt(messages.seq, card.seq), lte(messages.seq, o.messageSeq), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%')))))
    .orderBy(messages.seq);
  // 다른 일에 전한 말(허락의 답·그만두거나 바꾸라는 말)은 새 일의 말이 아니다.
  return rows.map((r) => r.body as { text?: string; answered?: unknown }).filter((b) => !b.answered).map((b) => b.text ?? '').filter(Boolean);
}

/** 작업 행·카드를 만들고 `computer` 큐에 넣는다. 큐에 못 넣으면 그 자리에서 실패로 닫는다. */
async function handOff(deps: ChatDeps, queue: NonNullable<TurnOptions['computerQueue']>, router: ModelRouter, o: HandOffInput): Promise<void> {
  const { db, redis } = deps;
  const userTexts = (await saidSinceOtherWork(db, o)) ?? o.handoff.messages.filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content as string);
  const suggested = await suggestTaskTitle(router, titleSource(userTexts.length > 0 ? userTexts : [o.userText], o.handoff.calls), o.deadline, (attempts) => logFailure('task_title_empty', { userId: o.userId, messageId: o.messageId, attempts }, new Error('제목 모델이 두 번 모두 빈 제목을 냈다'))).catch((e) => (logFailure('task_title_failed', { userId: o.userId, messageId: o.messageId }, e), null));
  const title = suggested || keywordTitle(o.userText || userTexts.at(-1) || '', o.handoff.calls);
  // 도구를 부르며 「묻지 않았어요」처럼 하지 않았다는 말을 앞세우면 한 일과 어긋난다(#299).
  if (o.leadIn && !/않았|안 했|못 했/.test(o.leadIn)) await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.leadIn }, clientId: `lead:${o.messageId}` });
  const [task] = await db.insert(tasks).values({ userId: o.userId, messageId: o.messageId, title, status: 'queued', handoff: o.handoff }).returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  const card = await createTaskCard(db, redis, { userId: o.userId, taskId: task!.id, state });
  try {
    await queue.enqueue(task!.id, o.userId);
  } catch (e) {
    console.error('[worker] 컴퓨터 큐에 넣지 못했다', { taskId: task!.id }, e);
    const finishedAt = new Date();
    if (await transitionTask(db, task!.id, 'failed', { errorCode: 'queue_error', finishedAt })) {
      await patchCard(db, redis, { userId: o.userId, cardId: card.cardId, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] });
      await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('queue_error'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${task!.id}` });
    }
  }
}
