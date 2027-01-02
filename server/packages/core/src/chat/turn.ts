import { keepSample } from '@pickle/events';
import { historyClean, promptClean } from '../base/sample.js';
import type { ModelMessage, ToolSet } from 'ai';
import { authoredBy, rememberUrls } from '../base/seenUrls.js';
import { TRAVEL_TOOLS } from '../travel/feature.js';
import { planText } from '../task/plan.js';
import { fallbackOf, type RoundResult } from '../base/retried.js';
import { and, desc, eq, gt, inArray, isNotNull, isNull, like, lt, notLike, or, lte, max, sql } from 'drizzle-orm';
import { automations, cards, messages, pendingActions, permissionRequests, schedules, tasks, users, type Db, notRewound } from '@pickle/db';
import {
  ASK_PERMISSION,
  PHONE_CALL,
  CREATE_AUTOMATION,
  LOOK_UP, MAIL_FILE, SHOW_SCHEDULED,
  FIND_PHONEBOOK, SHOW_PHONE_NUMBER,
  type AgentCall,
  buildSystemPrompt,
  permissionToolSet,
  USE_PC, usePcToolSet, computerToolSet,
  keywordTitle,
  REQUEST_ACCESS,
  REQUEST_CARD,
  REQUEST_SECRET,
  vaultTurnToolSet,
  isComputerToolName,
  LlmNotConfiguredError,
  logFailure,
  ModelTimeoutError,
  NOT_CONFIGURED_TEXT,
  pickRouter,
  runAgentStep,
  splitDrafts,
  withoutInternalMarks,
  BUTTON_MISSED_NOTE,
  BUTTON_MISSED_TEXT,
  claimsButton,
  claimsMissingContact,
  CONTACT_MISSED_NOTE,
  CONTACT_MISSED_TEXT,
  offersRelay,
  offersScreen,
  pointsAtButton,
  RELAY_ASKED_NOTE,
  relaysOnly,
  screenRecordText,
  TALK_TO_CONTACT,
  OFFER_INVITE,
  CARD_MISSED_NOTE,
  CARD_MISSED_TEXT,
  CHANGE_MISSED_NOTE,
  RECORD_COPIED_NOTE,
  CHANGE_MISSED_TEXT,
  askedStyle,
  asksRemember,
  claimsRemember,
  claimsStyle,
  rememberText,
  REMEMBER_FACT,
  REMEMBER_MISSED_TEXT,
  SET_SPEECH_STYLE,
  STYLE_MISSED_NOTE,
  STYLE_MISSED_TEXT,
  cardRecordText,
  claimsChange,
  claimsDid,
  DID_MISSED_TEXT,
  claimsCard,
  asksPress,
  NO_OPEN_CARD_NOTE,
  suggestTaskTitle,
  titleSource,
  SYSTEM_BODY_FLAG,
  toModelMessages,
  TURN_FAILED_TEXT,
  TURN_NO_RESPONSE_TEXT,
  isSettingToolName,
  isOwnerPeerToolName,
  ownerPeerToolSet,
  READ_ERRAND,
  asksLookNow,
  isSmallTalk,
  splitAsks,
  cardToolSet,
  isCardToolName,
  isUnavailable,
  TURN_UNAVAILABLE_TEXT,
  settingToolSet,
  speechStyleToolSet,
  lookToolSet,
  OPEN_ATTACHMENT,
  OPEN_SCREEN,
  appScreenToolSet,
  toolResultMessage,
  ATTACHMENT_GUIDE,
  type HistoryItem,
  type ModelRouter,
} from '@pickle/agent';
import { material } from '@pickle/agent';
import { isText, languageOf, localize, PERMISSION_CARD_REF, TAKEOVER_CARD_REF, TASK_CARD_REF, VAULT_CARD_REF, isPeerCardRef, PHONE_NIGHT_CARD_TEXT, PHONE_CARD_CLOSED_TEXT, PHONE_NUMBER_CHANGED_CARD_TEXT, PHONE_NUMBERS_CARD_REF, SCREEN_CARD_REF, MCP_ADD_CARD_REF, PROFILE_INTRO_CARD_REF, type ProfileIntroCardState, quotableText, saidText, type McpAddCardState, type ScreenCardState, UNANSWERED_MARK, usageExhaustedText } from '@pickle/protocol';
import type { VaultCardState } from '@pickle/vault';
import { clearPending, type InviteNoticeQueue, createTaskCard, hasOpenPhoneCard, identityKey, markPending, closeTask, postMessage, ensureUsage, publishReceipt, publishStatus, quoteText, readUsage, STATUS_TTL_SECONDS, usagePromptLine, usageStanding, userLocale, waitNonePending, type PeerDeps, type PermissionCardState, type TaskCardState } from '@pickle/events';
import type { ChatDeps } from './chat.js';
import { attachmentSession, seesOf, withAttachments, withoutAttachmentFiles, type AttachmentDeps } from './attachmentContent.js';
import { readNow } from '../base/marks.js';
import { confirmedAppointments } from '../base/appointments.js';
import { peerRecords } from '../peer/history.js';
import { peerState, relayRefusals, runPeerTools } from '../peer/turn.js';
import { approveAtOnce, runCardCalls, type CardTurn } from './chatAnswer.js';
import { peerRecordText, peerStatusText, peerTasksOf } from '../peer/task.js';
import { doneWork, promptState } from './promptState.js';
import { runningTasks } from '../task/interrupt.js';
import { optionLabelOf } from '../task/permission.js';
import { runSettingTools } from '../base/settings.js';
import { contactRefusals } from '../base/contactGate.js';
import { onlyOneRequest } from '../base/oneRequest.js';
import { REAL_CALL_CARD_TEXT, REAL_CARD_TEXT, SAME_CARD_TEXT } from '../phone/realPhoneTools.js';
import { CALL_CARD_TEXT as PRACTICE_CALL_CARD_TEXT, CARD_TEXT as PRACTICE_CARD_TEXT } from '../phone/phoneFeature.js';
import { CARD_TEXT as CALL_SCREEN_CARD_TEXT } from '../phone/cardText.js';
import { answerWaitingPhone } from './phoneChatAnswer.js';
import { alreadyWatching, AHEAD_TEXT, answerAhead, leftOutWatch } from '../automation/ahead.js';
import { loadChatTools, type ChatToolResult, type Features } from '../base/feature.js';
import { runScreenTools, screenOptions, usesIphone } from './screen.js';
import { asksList, unaskedList } from './scheduledList.js';
import { ACTIVE_STATUSES } from '../task/taskState.js';
import type { Handoff } from '../task/handoff.js';
import { INPUT_WAITING_LABEL, vaultSecrets } from '../purchase/vaultInput.js';
import { CHOICE_WAITING_LABEL } from '../task/permission.js';
import { historyMarks, joinMarks, markColumns, NO_MARKS, type Marks } from '../base/marks.js';
import { kstStamp, taskFailedText, taskRecordText, permissionRecordText, vaultRecordText, mcpAddRecordText, profileIntroRecordText, TARGETS_KEPT_TEXT, TASK_STATUS_TEXT } from '../base/texts.js';
import { saidWithAttachments } from './attachments.js';

/** 이력에 기록 줄로 남기는 카드 묶음(판은 따지지 않는다). */
const RECORDED_CARDS = new Set([TASK_CARD_REF, PERMISSION_CARD_REF, VAULT_CARD_REF, TAKEOVER_CARD_REF, MCP_ADD_CARD_REF, PROFILE_INTRO_CARD_REF].map((ref) => ref.split('@')[0]!));

/** 번호 카드로 끝난 차례는 답 말풍선이 없다. 이 줄이 없으면 앞의 번호 부탁이 다음 말과 한 덩이가 된다. */
const NUMBERS_CARD_RECORD = '[기록] 도구를 불러 번호 카드를 올렸다. 앞의 번호 부탁은 끝났다.';

/** 모델 입력에 넣는 최근 말풍선 수. */
export const HISTORY_LIMIT = 30;
/** 작업에 넘기는 이력. 작업에는 마친 일의 목록이 없어, 앞에서 답한 것은 이력에 있어야 쓴다. */
export const HANDOFF_HISTORY_LIMIT = 100;
/**
 * 대화 차례 하나가 쓸 수 있는 시간. 넘으면 끊고 실패 말풍선을 낸다. 짧은 말에 몇 분씩 「생각 중...」이 이어지지 않게 한다
 * (리뷰 F12: 연결이 늦게 실패하면 SDK 재시도까지 3분이 걸렸다).
 */
export const TURN_DEADLINE_MS = 60_000;

const THINKING = '생각 중...';
const TYPING = '입력 중…';
/** 대화 차례 하나의 모델 호출 상한. */
const MAX_TURN_CALLS = 3;

/** 카드를 처리한 뒤, 잡혀 있던 버튼 답이 확정되기를 기다리는 최장 시간. */
const HELD_ANSWER_WAIT_MS = 2_000;

/** 이어 보낸 말을 부탁 단위로 나누는 판정의 시간 한도. */
const SPLIT_DEADLINE_MS = 10_000;

/** 대화가 열린 온보딩 단계(자율 수준 고르기부터). */
const CHAT_STEPS = new Set(['autonomy', 'done']);

/**
 * 대화 차례(명세 §8): 지금까지의 이력으로 모델 호출(컴퓨터 도구 없음) → 피클 말풍선.
 * 상태 줄은 「생각 중...」 → 「입력 중…」 → 없음. 같은 말에는 답이 한 번만 나간다(고정 clientId).
 *
 * 이력은 말풍선 하나 기준이 아니라 지금까지의 전체(최근 HISTORY_LIMIT 개)다. 앞 차례의 답도 보여야 모델이
 * 이미 답한 말에 거듭 답하지 않는다. 더 나중 사용자 말이 이미 있으면 이 차례는 건너뛴다 — 그 말의 차례가
 * 밀린 말을 함께 처리한다. 앞 차례를 처리하는 사이에 온 말(`cameDuringTurn`)은 건너뛰지 않는다.
 * 밀린 말은 부탁 단위로 나눠(`groupAsks`) 부탁마다 차례를 돈다: 한 차례는 카드·작업 하나로 끝날 수 있고 모델은 한 말에만 답하기도 한다.
 * 나눠 보낸 말과 정정은 한 묶음이라 함께 읽고, 도구의 검사는 묶음의 말 전부를 본다.
 * 모델 호출이 안 되면(자격 없음·오류) 그 이유를 말풍선으로 알린다(`body.system` — 이력에는 넣지 않는다).
 */
export interface TurnOptions {
  noticeQueue?: InviteNoticeQueue;
  /** 있으면 컴퓨터 도구를 모델에 보이고, 첫 호출에서 차례를 끝내고 작업을 넘긴다. 없으면 도구 없이 답만 한다. */
  computerQueue?: {
    enqueue(taskId: string, userId: string): Promise<void>;
    /** 채팅 답을 확정했는데 컨테이너가 이미 내려갔을 때 이어 갈 job. */
    enqueueResume?(taskId: string, userId: string, requestId: string): Promise<void>;
  };
  /** 차례 하나의 시간 한도(ms). 시험에서 당긴다. */
  deadlineMs?: number;
  /** 모델에 알리는 지금 시각. 시험에서 당긴다. */
  now?: () => Date;
  /** 참이면 `use_pc` 를 보인다(내 PC 를 켠 배포). */
  pc?: boolean;
  /** 비밀 보관이 연결돼 있다: 비밀 목록을 프롬프트에 넣고 접근 도구를 보인다. */
  vault?: boolean;
  /** 계정 삭제를 켠 서버다(명세 16 §7). */
  accountDeletion?: boolean;
  /** 피클끼리 대화의 용건 서비스. 없으면 `talk_to_contact`·`cancel_errand` 를 주지 않는다. */
  peer?: PeerDeps;
  /** 여섯째 조각 기능의 도구. */
  features?: Features;
  /** 첨부를 모델에 싣고 다시 여는 데 쓴다(명세 15 §3.4). 없으면 이름 줄만 싣는다. */
  files?: Omit<AttachmentDeps, 'db'>;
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
  const one = async (deps: ChatDeps, userId: string, messageId: string, due = false): Promise<void> => {
    try {
      await run(deps, userId, messageId, due);
    } finally {
      // 건너뛴 차례도 잡아 둔 버튼 답을 놓아 준다.
      await clearPending(deps.redis, 'judging', userId, messageId);
    }
  };
  return async (deps: ChatDeps, userId: string, messageId: string): Promise<void> => {
    await publishReceipt(deps.redis, userId, [messageId], 'delivered');
    // 소진이면 말을 묶는 판정도 하지 않는다.
    if ((await usageStanding(deps.db, userId, opts.now?.() ?? new Date())) !== 'ok') return one(deps, userId, messageId);
    const turns = await dueTurns(deps.db, pickRouter(router, userId).router, userId, messageId, opts.deadlineMs);
    if (!turns) return one(deps, userId, messageId);
    try {
      for (const id of turns) await one(deps, userId, id, true);
    } finally {
      await clearPending(deps.redis, 'judging', userId, messageId);
    }
  };
}

/** 말 [m] 뒤에 피클의 말·카드가 저장됐다: 앞 차례를 처리하는 사이에 온 말이다. */
async function cameDuringTurn(db: Db, m: MessageRow): Promise<boolean> {
  const [after] = await db.select({ id: messages.id }).from(messages).where(and(notRewound, eq(messages.userId, m.userId), eq(messages.role, 'pickle'), gt(messages.seq, m.seq!))).limit(1);
  return !!after;
}

/** 마지막 사용자 말(선택·허락 버튼·통화 말풍선 제외). */
async function latestSaid(db: Db, userId: string): Promise<MessageRow | undefined> {
  const [latest] = await db
    .select()
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%'), notLike(messages.clientId, 'call:%')))))
    .orderBy(desc(messages.seq))
    .limit(1);
  return latest;
}

/** 답했거나, 허락의 답으로 처리했거나, 작업으로 넘긴 말이다. */
async function handled(db: Db, m: MessageRow): Promise<boolean> {
  if ((m.body as { answered?: unknown }).answered) return true;
  // rewound-ok: 이미 답했는지 본다
  const [done] = await db.select({ id: messages.id }).from(messages).where(and(eq(messages.userId, m.userId), eq(messages.clientId, `turn:${m.id}`))).limit(1);
  if (done) return true;
  const [handed] = await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, m.userId), eq(tasks.messageId, m.id))).limit(1);
  return !!handed;
}

/**
 * [messageId] 의 job 이 돌 차례들(묶음의 마지막 말, 보낸 순서). 잠금을 기다리던 앞 말의 job 보다 뒤 말의 job 이 먼저 돌 수 있어
 * 앞 묶음부터 돈다. 버튼·통화의 말이나 건너뛸 말이면 null.
 */
async function dueTurns(db: Db, router: ModelRouter, userId: string, messageId: string, deadlineMs?: number): Promise<string[] | null> {
  const [m] = await db.select().from(messages).where(and(notRewound, eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
  if (!m || m.role !== 'user' || m.seq == null || /^(choice|perm|call):/.test(m.clientId ?? '') || (await handled(db, m))) return null;
  const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
  if (!u || !CHAT_STEPS.has(u.step)) return null;
  const latest = (await latestSaid(db, userId)) ?? m;
  if (latest.id !== m.id && !(await cameDuringTurn(db, m))) return null;
  // 뒤의 말이 이미 처리됐으면 이 말도 함께 처리한 것이다.
  if (latest.id !== m.id && (await handled(db, latest))) return [];
  const { pending } = await answeringView(db, latest);
  if (!pending.some((r) => r.id === m.id)) return [];
  const groups = await groupAsks(db, router, pending, deadlineMs);
  return groups.slice(0, groups.findIndex((g) => g.some((r) => r.id === m.id)) + 1).map((g) => g.at(-1)!.id);
}

/** 밀린 말을 부탁 단위의 묶음으로 나눈다. 판정이 안 되면 처리 중에 온 말만 따로 두고 나머지는 함께 본다. */
async function groupAsks(db: Db, router: ModelRouter, pending: MessageRow[], deadlineMs?: number): Promise<MessageRow[][]> {
  if (pending.length < 2) return [pending];
  try {
    const starts = await splitAsks(router, pending.map((r) => (r.body as { text?: string }).text || '[첨부]'), AbortSignal.timeout(deadlineMs ?? SPLIT_DEADLINE_MS));
    return starts.map((from, i) => pending.slice(from, starts[i + 1]));
  } catch (e) {
    console.warn(JSON.stringify({ level: 'warn', event: 'turn_split_failed', messageId: pending.at(-1)!.id, error: e instanceof Error ? e.name : 'unknown' }));
    const held = await Promise.all(pending.map((r) => cameDuringTurn(db, r)));
    const rest = pending.filter((_, i) => !held[i]);
    return [...pending.filter((_, i) => held[i]).map((r) => [r]), ...(rest.length > 0 ? [rest] : [])];
  }
}

function createTurn(shared: ModelRouter, opts: TurnOptions) {
  return async (deps: ChatDeps, userId: string, messageId: string, due: boolean): Promise<void> => {
    const { db, redis } = deps;
    const [m] = await db.select().from(messages).where(and(notRewound, eq(messages.id, messageId), eq(messages.userId, userId))).limit(1);
    if (!m || m.role !== 'user' || m.seq == null) return;
    const replyId = `turn:${messageId}`;
    if (await handled(db, m)) return;

    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u || !CHAT_STEPS.has(u.onboardingStep)) return; // 온보딩 전에는 모델을 부르지 않는다
    // 더 나중 사용자 말이 있으면 그 차례가 함께 처리한다. 지금 돌릴 차례로 고른 것(`due`)은 빼고.
    if (!due) {
      const latest = await latestSaid(db, userId);
      if (latest && latest.id !== messageId && !(await cameDuringTurn(db, m))) return;
    }
    const now = opts.now?.() ?? new Date();
    if (!/^(choice|perm|call):/.test(m.clientId ?? '') && !(await ensureUsage(db, redis, userId, now))) return refuseExhausted(deps, m, now);

    const picked = pickRouter(shared, userId);
    const { provider } = picked;
    let { router } = picked;
    // 통화가 답을 기다리는 동안 온 말은 그 물음의 답으로 먼저 본다. 버튼·통화의 말풍선은 아니다.
    // 글 없이 첨부만 보낸 말은 물음의 답이 아니다.
    if ((m.body as { text?: string }).text && !/^(choice|perm|call):/.test(m.clientId ?? '')) {
      const phone = await answerWaitingPhone(deps, { userId, said: (m.body as { text?: string }).text ?? '', router, now: opts.now?.() ?? new Date() });
      if (phone) {
        await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { ...phone }, clientId: replyId });
        return;
      }
    }
    let text: string;
    let system = false;
    /** 답이 도중에 끊겼다: 앱이 표시하고 이어서 답하게 한다(명세 21 §16.2). */
    let interrupted = false;
    let invite = false;
    /** 시험용 읽기 제공자를 거쳤으면 답에 붙일 표시(명세 18 §4). */
    let stubMark: string | null = null;
    let current: string | null = THINKING;
    await publishStatus(redis, userId, current);
    // 차례가 길어져도 상태가 TTL 로 사라지지 않게 갱신한다. worker 가 죽으면 TTL 뒤에 저절로 지워진다.
    const keepAlive = setInterval(() => void publishStatus(redis, userId, current).catch(() => undefined), (STATUS_TTL_SECONDS * 1000) / 3);
    keepAlive.unref();
    const startedAt = Date.now();
    const turnMs = opts.deadlineMs ?? router.patience?.turnMs ?? TURN_DEADLINE_MS;
    const deadline = AbortSignal.timeout(turnMs);
    // 느린 공급자는 판정이 끝나기 전에 「판정 중」 표시가 사라지지 않게 늘린다(작업이 「그만」을 놓치지 않게).
    if (router.patience) await markPending(redis, 'judging', userId, messageId, turnMs);
    const post = (body: Record<string, unknown>, sampleOk = false) => postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body, clientId: replyId, sampleOk, ...marks });
    /** 열린 카드·도는 작업이 있는 말이다. */
    let hasTargets = false;
    /** 카드·작업을 움직였다. */
    let moved = false;
    /** 모델에 실린 이력의 표시(명세 08 §10). 답과 넘기는 일이 물려받는다. */
    let marks: Marks = NO_MARKS;
    /** 이 답은 개선용 표본에 담지 않는다. */
    let dirty = false;
    /** 도구가 실행할 때 보는 표시. 프롬프트를 다 실은 뒤의 값으로 채운다. */
    const toolMarks: Marks = { ...NO_MARKS };
    const originsOnly = opts.pc ?? false;
    try {
      try {
        // 도는 작업을 먼저 읽는다: 두 조회 사이에 카드가 뜬 작업이 어느 쪽에도 없는 일이 없게.
        const reachable = await runningTasks(db, userId);
        let state = await promptState(db, userId, undefined, { originsOnly });
        const idle = () => reachable.filter((r) => !state.open.some((w) => w.taskId === r.taskId));
        let running = idle();
        hasTargets = state.open.length > 0 || running.length > 0;
        // 이번 차례의 말: 아직 답하지 않은 말 전부(나눠 보낸 말·정정). 도구의 검사도 이것을 본다.
        const view = await answeringView(db, m);
        const pendingText = view.pending.map((r) => (r.body as { text?: string }).text ?? '').filter(Boolean).join('\n');
        const saidIds = view.pending.map((r) => r.id);
        await publishReceipt(redis, userId, saidIds, 'read');
        /** `quote` 검사가 보는 말: 둘러보기 「제안」에서 온 것은 뺀다. */
        // 제안에서 온 말의 차례는 앞의 말도 근거로 옮기지 않는다(카드·작업을 가리키는 때는 빼고).
        const quotable = hasTargets || quotableText(m.body) ? view.pending.map((r) => quotableText(r.body)).filter(Boolean).join('\n') : '';
        const lastSaid = view.rows.findLast((r) => r.role === 'pickle' && (r.kind === 'text' || r.kind === 'choice'));
        const cardTurn = (): CardTurn => ({
          userId,
          messageId,
          text: quotable,
          firstSeq: view.pending[0]!.seq!,
          said: lastSaid ? { seq: lastSaid.seq!, text: modelTextOf(lastSaid.body) } : null,
          open: state.open,
          running,
          buttons: state.buttons,
          computerQueue: opts.computerQueue,
        });
        if (hasTargets && view.pending.length === 1 && (await approveAtOnce(deps, cardTurn()))) return;

        const active = await activeTasks(deps, userId);
        let modelMessages: ModelMessage[] = toModelMessages(await historyOf(deps, view.rows, new Set(saidIds)));
        const historyLength = modelMessages.length;
        // 첨부의 내용은 모델 호출에만 붙인다. 이력에는 이름 줄만 남는다(명세 15 §3.4).
        const attachments = opts.files ? await attachmentSession({ db, ...opts.files }, userId, seesOf(router, shared, provider)) : null;
        const attached = attachments ? await attachments.load(view.pending) : { parts: [], content: false };
        /** 첨부의 내용이 실린 호출은 다른 공급자로 넘기지 않는다. */
        const keepProvider = () => void (router = shared.use?.(provider, userId, { noOverflow: true }) ?? router);
        if (attached.content) keepProvider();
        /** 메일·일정을 카드 없이 해도 되는지 보는 값. 제안·통화·받아쓰기의 말은 근거가 아니다. */
        const latest = {
          text: quotable ? quotableText(view.pending.at(-1)!.body) : '',
          dictated: view.pending.some((r) => !!(r.body as { dictated?: unknown[] }).dictated?.length),
          // 남의 글이 실린 피클의 말에 답한 것도 읽은 것으로 친다.
          read: attached.content || view.pending.some((r) => !!r.replyTo),
        };
        const shownRows = await withRewound(db, view.rows);
        dirty = !historyClean(shownRows) || attached.parts.length > 0 || attached.content;
        marks = joinMarks(await historyMarks(db, shownRows), state.marks);
        /** 이번 말보다 앞의 주인 말(받는 사람 검사가 함께 본다). */
        const before = view.rows.findLast((r) => r.role === 'user' && r.kind === 'text' && !saidIds.includes(r.id) && !r.clientId?.startsWith('perm:') && !r.clientId?.startsWith('choice:') && !isCallBubble(r));
        /** 알림 말풍선 없이 답이 끝나도 되는 용건 도구의 대답. */
        const spokenFor: RoundResult[] = [];
        // 인사·감사로는 새 작업을 만들지 않는다(#299).
        const smallTalk = isSmallTalk(pendingText);
        const baseTools = { ...(opts.computerQueue && !smallTalk ? { ...computerToolSet(), ...permissionToolSet(), ...(opts.vault ? vaultTurnToolSet() : {}), ...(opts.pc ? usePcToolSet() : {}) } : {}), ...settingToolSet(), ...speechStyleToolSet(), ...lookToolSet(), ...appScreenToolSet({ ...screenOptions(), ios: await usesIphone(db, userId) }), ...attachments?.tools };
        let said = '';
        let settingsRun = false;
        let watching = false;
        /** 찾기만 부른 응답 뒤: 지켜보기를 마저 켠다. */
        let ahead = false;
        let askedAgain = false;
        /** 다시 시키는 답이 서버가 지우는 표시로만 돼 있었다. */
        let copiedRecord = false;
        /** 도구 없이 카드를 올렸다고 해 한 번 다시 시켰다. */
        let askedCard = false;
        let claimed = false;
        /** 이번 차례에 카드를 만들었거나 움직인 도구가 있다. */
        const cardMade = () => moved || spokenFor.some((r) => r.ok && r.noticed);
        /** 낼 말이 없는 카드를 가리킨다: 올렸다고 하거나, 열린 카드가 없는데 「걸기」를 누르라고 한다. */
        const untrueCard = async (text: string) => claimsCard(text) || (asksPress(text) && !(await hasOpenPhoneCard(db, userId)));
        /** 도구 없이 단추를 말하거나 화면을 열지 되물어 한 번 다시 시켰다. */
        let askedButton = false;
        /** 다음 호출은 `open_screen` 만 준다. */
        let screenOnly = false;
        let claimedButton = false;
        let buttonMade = false;
        /** 앞에 올려 둔 단추가 있다: 누르라는 말이 가리킬 것이 있다. */
        const hadButton = state.open.length > 0 || view.rows.some((r) => r.kind === 'choice') || (await hasScreenCard(db, view.rows)) || (await hasOpenPhoneCard(db, userId));
        const untrueButton = (text: string) => !buttonMade && !invite && !cardMade() && (claimsButton(text) || (!hadButton && pointsAtButton(text)));
        /** 전해 달라는 말에 전할지 되물어 한 번 다시 시켰다. */
        let askedRelay = false;
        /** 이번 차례에 무엇을 바꾸거나 만든 도구가 있다. */
        let changed = false;
        /** 도구 없이 바꿨다고 해 한 번 다시 시켰다. */
        let askedChange = false;
        let claimedChange = false;
        const untrueChange = (text: string) => !changed && !moved && !settingsRun && (claimsChange(text, quotable) || claimsDid(text, quotable));
        /** 말로 부탁한 말투. 저장된 것과 같으면 할 일이 없다. */
        const askedFor = askedStyle(quotable);
        const wantedStyle = askedFor === state.speechStyle ? null : askedFor;
        let styleSet = false;
        /** 저장하지 않고 말투를 바꾸겠다고 해 한 번 다시 시켰다. */
        let retriedStyle = false;
        let claimedStyle = false;
        const answered = () => db.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { settings: true } })}::jsonb` }).where(eq(messages.id, messageId));
        /** 그만둔 것이 있다: 함께 시킨 새 일의 제목은 앞의 부탁까지 본다. */
        let cancelled = false;
        let released = false;
        /** 이번 차례에 `find_phonebook` 에 준 이름. 말 전하기의 받는 사람 검사가 본다(명세 17 §7). */
        const sought: string[] = [];
        /** 이번 차례에 `find_phonebook` 을 불렀다. */
        let looked = false;
        /** 찾아보지 않고 연락처에 없다고 해 한 번 다시 시켰다. */
        let askedContact = false;
        /** 다음 호출은 `find_phonebook` 만 준다. */
        let lookOnly = false;
        let claimedContact = false;
        const bookKey = identityKey();
        // `set_*`·카드 도구는 그 자리에서 실행한다. 차례를 끝내는 것은 도구 없는 답·카드 처리·컴퓨터 도구·호출 상한이다.
        for (let n = 1; ; n += 1) {
          const lateAnswers = await buttonAnswersAfter(deps, userId, m.seq);
          const movable = (hasTargets && (state.open.length > 0 || running.length > 0)) || state.buttons.length > 0;
          const peer = await peerState(db, userId, opts.now?.() ?? new Date());
          const appointments = await confirmedAppointments(db, userId, opts.now?.() ?? new Date());
          // 연락처가 없는 사람에게는 보이지 않는다.
          const known = peer.contacts.length > 0;
          // 통화에서는 상대의 말을 읽지 않는다(명세 21 §4).
          const canRead = !!opts.features && !isCallBubble(m) && (peer.errands.length > 0 || !!peer.past);
          const peerTools = ownerPeerToolSet({ talk: known && !!opts.peer, cancel: peer.errands.length > 0 && !!opts.peer, remember: true, invite: !!opts.peer, allow: peer.errands.length > 0 || reachable.length > 0, read: canRead });
          // 도구를 올릴 때부터 이력의 표시를 본다.
          Object.assign(toolMarks, marks);
          const feature = await loadChatTools(opts.features, { userId, messageId, userText: quotable, said: pendingText, marks: toolMarks, latest, ...(isCallBubble(m) ? { call: true as const } : {}), ...(opts.computerQueue ? {} : { noComputer: true as const }), ...((m.body as { browser?: unknown }).browser === 'server' ? { browser: 'server' as const } : {}) });
          marks = joinMarks(marks, feature.marks);
          Object.assign(toolMarks, marks);
          const notes = [...(feature.running ? [`켜 둔 것: ${feature.running.join(', ') || '없음'}`] : []), ...(askedCard ? [(await hasOpenPhoneCard(db, userId)) ? CARD_MISSED_NOTE : NO_OPEN_CARD_NOTE] : []), ...(screenOnly ? [BUTTON_MISSED_NOTE] : []), ...(lookOnly ? [CONTACT_MISSED_NOTE] : []), ...(askedRelay ? [RELAY_ASKED_NOTE] : []), ...(askedChange ? [CHANGE_MISSED_NOTE] : []), ...(retriedStyle && !styleSet ? [STYLE_MISSED_NOTE] : []), ...(copiedRecord ? [RECORD_COPIED_NOTE] : [])];
          const done = await doneWork(db, userId);
          const secrets = opts.vault ? await vaultSecrets(db, userId) : [];
          dirty ||= done.hidden > 0 || !!peer.past || !promptClean(feature.plainGuides, [state.records, state.addresses, state.waiting, state.buttons, running, active, done.lines, lateAnswers, appointments, peer.contacts, peer.errands, secrets]);
          const step = await runAgentStep({
            router,
            system: buildSystemPrompt({ said: languageOf(quotableText(m.body), u.locale) ?? languageOf(quotable, u.locale) ?? u.locale, locale: u.locale, country: u.country, ...(opts.peer ? { peer: { ...peer, phonebook: feature.has(FIND_PHONEBOOK), canRead } } : {}), appointments, usage: await usagePromptLine(db, userId, opts.now?.() ?? new Date()), userName: u.name ?? '사용자', pickleName: state.pickleName, speechStyle: state.speechStyle, activeTasks: active, computer: opts.computerQueue !== undefined, autonomy: state.autonomy, rules: state.rules, records: state.records, addresses: state.addresses, done, settingTools: true, drafts: true, ...(opts.accountDeletion ? { accountDeletion: true } : {}), waiting: state.waiting, buttonCards: state.buttons, running, lateAnswers, connected: feature.connected, guides: [...feature.guides, ...(attachments ? [ATTACHMENT_GUIDE] : [])], ...(opts.vault ? { vault: { secrets, turn: opts.computerQueue !== undefined } } : {}) }),
            messages: withAttachments(modelMessages, historyLength - 1, attached.parts),
            tools: screenOnly ? { [OPEN_SCREEN]: baseTools[OPEN_SCREEN]! } : lookOnly ? { [FIND_PHONEBOOK]: feature.tools[FIND_PHONEBOOK]! } : { ...baseTools, ...peerTools, ...(ahead ? without(feature.tools, LOOK_UP) : feature.tools), ...(movable ? cardToolSet() : {}) },
            abortSignal: deadline,
            now: opts.now?.() ?? new Date(),
            nowAfterSaid: true,
            said: languageOf(quotableText(m.body), u.locale) ?? languageOf(quotable, u.locale) ?? u.locale ?? undefined,
            ...(notes.length > 0 ? { nowNote: notes.join('\n') } : {}),
            urgent: true,
          });
          screenOnly = false;
          lookOnly = false;
          /** 작업에 넘겨도 표본에 담을 수 있다: 여기까지 읽은 것이 없다. */
          const handOffClean = !dirty && !marks.tainted && step.calls.every((c) => isComputerToolName(c.name) || c.name === ASK_PERMISSION);
          dirty ||= step.calls.length > 0;
          looked ||= step.calls.some((c) => c.name === FIND_PHONEBOOK);
          // 찾아보지 않고 연락처에 없다고 하면 한 번 다시 시킨다. 초대 단추만 함께 부른 답도 같다.
          if (!looked && feature.has(FIND_PHONEBOOK) && step.calls.every((c) => c.name === OFFER_INVITE) && claimsMissingContact(step.text)) {
            if (!askedContact) {
              askedContact = true;
              lookOnly = true;
              console.warn(JSON.stringify({ level: 'warn', event: 'turn_contact_claim_retry', messageId, retries: 1 }));
              n -= 1;
              continue;
            }
            claimedContact = true;
          }
          // 도구 없이 카드를 올렸다고 하면 한 번 다시 시킨다. 그래도면 못 올렸다고 알린다.
          if (step.calls.length === 0 && !cardMade() && (await untrueCard(step.text))) {
            if (!askedCard) {
              askedCard = true;
              console.warn(JSON.stringify({ level: 'warn', event: 'turn_card_claim_retry', messageId, retries: 1 }));
              n -= 1;
              continue;
            }
            claimed = true;
          }
          if (step.calls.length === 0 && (untrueButton(step.text) || (!askedButton && !buttonMade && !cardMade() && offersScreen(step.text)))) {
            if (!askedButton) {
              askedButton = true;
              screenOnly = true;
              console.warn(JSON.stringify({ level: 'warn', event: 'turn_button_claim_retry', messageId, retries: 1 }));
              n -= 1;
              continue;
            }
            claimedButton = true;
          }
          // 받는 사람은 `talk_to_contact` 가 가린다. 두 번째에도 물으면 그 물음을 낸다.
          if (!askedRelay && step.calls.length === 0 && TALK_TO_CONTACT in peerTools && state.rules.length === 0 && spokenFor.length === 0 && relaysOnly(quotable) && offersRelay(step.text)) {
            askedRelay = true;
            console.warn(JSON.stringify({ level: 'warn', event: 'turn_relay_offer_retry', messageId, retries: 1 }));
            n -= 1;
            continue;
          }
          if (step.calls.length === 0 && wantedStyle && !styleSet && claimsStyle(step.text)) {
            if (!retriedStyle) {
              retriedStyle = true;
              console.warn(JSON.stringify({ level: 'warn', event: 'turn_style_claim_retry', messageId, retries: 1 }));
              n -= 1;
              continue;
            }
            claimedStyle = true;
          }
          if (step.calls.length === 0 && untrueChange(step.text)) {
            if (!askedChange) {
              askedChange = true;
              console.warn(JSON.stringify({ level: 'warn', event: 'turn_change_claim_retry', messageId, retries: 1 }));
              n -= 1;
              continue;
            }
            claimedChange = true;
          }
          const settingCalls = step.calls.filter((c) => isSettingToolName(c.name));
          const cardCalls = movable ? step.calls.filter((c) => isCardToolName(c.name)) : [];
          const cardOutcome = await runCardCalls(deps, cardTurn(), cardCalls);
          if (cardOutcome.moved) {
            moved = true;
            cancelled ||= cardOutcome.cancelled;
            await markAlso(db, messageId, saidIds);
          }
          const attachmentResults = [];
          for (const c of step.calls.filter((c) => attachments?.has(c.name))) attachmentResults.push(await attachments!.run(c));
          if (attachmentResults.length > 0) {
            latest.read = true;
            // 파일 이름·내용은 바깥 글이다(명세 15 §4).
            marks = joinMarks(marks, await readNow(db));
            Object.assign(toolMarks, marks);
            keepProvider();
          }
          const places = appointments.flatMap((a) => a.place ?? []);
          const settingResults = [
            ...(await runSettingTools({ db, redis, userId, messageId, userText: quotable, places, marks, ...(opts.noticeQueue ? { noticeQueue: opts.noticeQueue } : {}) }, settingCalls)),
            ...(await runScreenTools({ db, redis, userId, said: pendingText }, step.calls.filter((c) => c.name === OPEN_SCREEN))),
          ];
          styleSet ||= settingResults.some((r) => r.ok && r.call.name === SET_SPEECH_STYLE);
          buttonMade ||= settingResults.some((r) => r.ok && r.call.name === OPEN_SCREEN);
          for (const c of step.calls.filter((c) => c.name === FIND_PHONEBOOK && feature.has(c.name))) {
            const name = (c.input as { name?: unknown } | null)?.name;
            if (typeof name === 'string') sought.push(name);
          }
          const peerCalls = step.calls.filter((c) => isOwnerPeerToolName(c.name) && c.name in peerTools);
          const peerContext = { db, redis, userId, messageId, saidAt: m.createdAt, said: quotable, before: quotableText(before?.body), router, peer: opts.peer, ...(bookKey ? { book: { secret: bookKey, sought } } : {}), ...(canRead ? { reader: { db, redis, now: opts.features!.deps.now, router: opts.features!.deps.router, personalDataProviders: opts.features!.deps.connect.personalDataProviders } } : {}) };
          const peerResults = await runPeerTools(peerContext, peerCalls);
          // 상대 피클의 말을 읽었다: 바깥 글이다(명세 21 §4).
          if (peerResults.some((r) => r.ok && r.call.name === READ_ERRAND)) {
            latest.read = true;
            marks = joinMarks(marks, await readNow(db));
            Object.assign(toolMarks, marks);
            keepProvider();
          }
          const wanted = smallTalk || cardOutcome.changing ? [] : step.calls.filter((c) => isComputerToolName(c.name) || (c.name === USE_PC && c.name in baseTools) || c.name === ASK_PERMISSION || (opts.vault && c.name === REQUEST_ACCESS) || (opts.vault && c.name === REQUEST_CARD) || (opts.vault && c.name === REQUEST_SECRET) || feature.startsTask.includes(c.name) || feature.handsOff(c));
          const contactBlocked = contactRefusals(wanted, pendingText, feature.has(PHONE_CALL), feature.numberAsked && onlyOneRequest(pendingText));
          const blocked = contactBlocked.length === 0 && TALK_TO_CONTACT in peerTools ? await relayRefusals(peerContext, wanted, state.rules.length > 0) : contactBlocked;
          const calls = blocked.length > 0 ? [] : wanted;
          // 컴퓨터 도구와 함께 부른 것 가운데 작업 안에서 돌 것은 그대로 넘긴다.
          const toTask = calls.length > 0 && opts.computerQueue ? step.calls.filter((c) => feature.runsInTask.includes(c.name)) : [];
          // 메일 자동화를 만드는 말은 지금 있는 것을 찾아 달라는 말이 아니면 찾지 않는다.
          watching ||= step.calls.some(createsMailWatch);
          const unasked = watching && !asksLookNow(quotable) ? step.calls.filter((c) => c.name === LOOK_UP) : [];
          // 메일·첨부를 읽은 차례다(명세 21 §7): 함께 부른 도구도 카드 없이 하지 않는다.
          if (step.calls.some((c) => (c.name === LOOK_UP && !unasked.includes(c)) || c.name === MAIL_FILE)) latest.read = true;
          const made = await feature.run(step.calls.filter((c) => feature.has(c.name) && c.name !== SHOW_SCHEDULED && !toTask.includes(c) && !calls.includes(c) && !unasked.includes(c)));
          // 만들고 고친 답이 나갔거나 지켜보기의 답이 나갈 차례다: 묻지 않은 목록은 내지 않는다.
          const answersWatch = ahead || leftOutWatch(step.calls, quotable);
          const unlisted = answersWatch ? step.calls.filter((c) => c.name === SHOW_SCHEDULED && !asksList(quotable)) : unaskedList(step.calls, quotable, [...spokenFor, ...made]);
          // 켠 뒤에 부탁하지 않은 찾기·목록만 부르면 그 결과에 덧붙일 말이 없다(「해당 없음.」).
          const extra = [...unasked, ...unlisted];
          if (!ahead && extra.length > 0 && extra.length === step.calls.length && spokenFor.some((r) => r.ok)) {
            if (!settingsRun) said = withoutInternalMarks(step.text, pendingText, !!said) || said;
            break;
          }
          const featureResults: ChatToolResult[] = [
            ...made,
            ...(await feature.run(step.calls.filter((c) => c.name === SHOW_SCHEDULED && feature.has(c.name) && !unlisted.includes(c)))),
            ...unasked.map((call) => ({ call, ok: false, text: '지금 있는 것을 찾아 달라는 말이 없어 찾지 않았다. 찾았다거나 없다고 말하지 않는다.' })),
            ...unlisted.map((call) => ({ call, ok: true, answersAll: true, text: '목록을 묻지 않아 내지 않았다.' })),
          ];
          // 도구가 가져온 첨부는 같은 결과에 내용까지 싣는다: 따로 열면 답할 호출이 남지 않는다.
          const toOpen = featureResults.filter((r) => r.opens?.length);
          const opener = toOpen.length > 0 && opts.files ? (attachments ?? (await attachmentSession({ db, ...opts.files }, userId, seesOf(router, shared, provider)))) : null;
          if (opener) {
            for (const r of toOpen) {
              for (const id of r.opens!) {
                const got = await opener.run({ id: `open:${id}`, name: OPEN_ATTACHMENT, input: { id } });
                r.text += `\n${got.text}`;
                if (got.files) r.files = [...(r.files ?? []), ...got.files];
              }
            }
            latest.read = true;
            marks = joinMarks(marks, await readNow(db));
            Object.assign(toolMarks, marks);
            keepProvider();
          }
          // 연락처의 이름·별명은 바깥 글이다(명세 15 §4).
          // MCP 결과도 바깥 글이다(명세 18 §9).
          if (featureResults.some((r) => r.call.name.startsWith('mcp__'))) latest.read = true;
          if (featureResults.some((r) => r.call.name === FIND_PHONEBOOK || r.call.name.startsWith('mcp__'))) {
            marks = joinMarks(marks, await readNow(db));
            Object.assign(toolMarks, marks);
            keepProvider();
          }
          settingsRun ||= settingCalls.length > 0 || [...peerResults, ...featureResults].some((r) => r.noticed);
          invite ||= peerResults.some((r) => r.invite);
          changed ||= [...peerResults, ...featureResults].some((r) => r.ok && r.call.name !== LOOK_UP && r.call.name !== SHOW_SCHEDULED && r.call.name !== FIND_PHONEBOOK && r.call.name !== SHOW_PHONE_NUMBER && !TRAVEL_TOOLS.includes(r.call.name));
          spokenFor.push(...[...peerResults, ...featureResults].map((r) => ({ ...r, round: n })));
          spokenFor.push(...blocked.map((r) => ({ ...r, round: n })));
          const results = [...cardOutcome.results, ...settingResults, ...peerResults, ...featureResults, ...blocked, ...attachmentResults];
          // 첫 응답의 처리가 끝났다: 잡아 둔 버튼 답을 놓아 주고, 그 답이 확정된 뒤의 상태를 본다.
          if (!released) {
            released = true;
            await clearPending(redis, 'judging', userId, messageId);
            if (hasTargets) await waitNonePending(redis, 'held', userId, HELD_ANSWER_WAIT_MS);
          }
          if (ahead) {
            await answerAhead({ ...opts.features!.deps, run: feature.run }, { userId, messageId, said: quotable, results: featureResults });
            await answered();
            return;
          }
          // 주지 않은 도구를 부르면 SDK 가 오류 결과를 붙인다. 결과는 우리가 붙이므로 겹치지 않게 뺀다.
          const responses = withoutResults(step.responseMessages, results.map((r) => r.call.id));
          await rememberUrls(db, userId, results.map((r) => r.text), authoredBy([...modelMessages, ...step.responseMessages]));
          // 카드를 움직였으면 작업이 말한다. 서버 알림 말풍선이 나간 응답의 말도 같은 안내다(#192).
          const spoken = blocked.length > 0 || cardOutcome.moved || cardOutcome.refused || [...settingResults, ...peerResults, ...featureResults].some((r) => r.noticed) ? '' : step.text;
          if (cardOutcome.refused) await post({ text: cardOutcome.refused });
          if (calls.length > 0 && opts.computerQueue) {
            // 첫 컴퓨터 도구 호출: 대화 차례는 여기서 끝나고 작업이 이어받는다.
            const turnMessages = withoutAttachmentFiles([...modelMessages, ...responses]);
            const wide = await answeringView(db, m, HANDOFF_HISTORY_LIMIT);
            const handed = [...toModelMessages(await historyOf(deps, wide.rows)), ...turnMessages.slice(historyLength)];
            marks = joinMarks(marks, await historyMarks(db, await withRewound(db, wide.rows)));
            await handOff(deps, opts.computerQueue, router, { sampleOk: handOffClean, userId, messageId, userText: pendingText, deadline, leadIn: claimsCard(spoken) ? '' : withoutInternalMarks(spoken, pendingText, true), replaced: cancelled, apartFrom: state.open.map((w) => w.requestId), messageSeq: m.seq, marks, titleFrom: turnMessages, handoff: { provider, messages: handed, calls: step.calls.filter((c) => calls.includes(c) || toTask.includes(c)), ...(appointments.length > 0 ? { appointments: appointments.map((a) => a.id) } : {}), ...(step.truncated ? { truncated: true } : {}), ...(results.length > 0 ? { doneResults: results.map((r) => ({ call: r.call, ok: r.ok, text: r.text })) } : {}) } });
            return;
          }
          if (cardOutcome.refused || (cardOutcome.moved && !cardOutcome.otherRequest)) return;
          // 도구가 말풍선을 내고 차례를 끝냈다(답은 뒤의 job 이 낸다). 이 말에는 처리 표식을 남긴다.
          if (featureResults.some((r) => r.endsTurn)) {
            if (n < MAX_TURN_CALLS && feature.has(CREATE_AUTOMATION) && leftOutWatch(step.calls, quotable)) {
              const watched = await alreadyWatching(opts.features!.deps, userId, quotable);
              if (watched) await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: watched }, clientId: `watch:${messageId}`, ...marks });
              else {
                ahead = true;
                modelMessages = [...modelMessages, ...responses, toolResultMessage(results.map((r) => (r.call.name === LOOK_UP ? { ...r, text: AHEAD_TEXT } : r)))];
                continue;
              }
            }
            await answered();
            return;
          }
          // 답을 만드는 사이에 눌린 버튼은 그 답이 모른다: 도구를 부르지 않은 답은 버리고 다시 만든다.
          if (step.calls.length === 0 && n < MAX_TURN_CALLS && (await buttonAnswersAfter(deps, userId, m.seq)).length > lateAnswers.length) continue;
          said = withoutInternalMarks(spoken, pendingText, settingsRun || !!said) || said;
          // 내보낼 말도 처리한 도구도 없으면 한 번만 다시 부른다.
          if (!askedAgain && results.length === 0 && !said && !moved && !settingsRun && !fallbackOf(spokenFor) && n < MAX_TURN_CALLS && !deadline.aborted) {
            askedAgain = true;
            const kind = step.calls.length > 0 ? 'unhandled_call' : step.text ? 'filtered' : 'empty';
            copiedRecord = kind === 'filtered';
            console.warn(JSON.stringify({ level: 'warn', event: 'turn_empty_retry', messageId, retries: 1, kind }));
            n -= 1;
            continue;
          }
          if (results.length === 0 || n >= MAX_TURN_CALLS) break;
          // 알림 말풍선으로 답이 끝난 말은 다시 부르지 않는다: 이어 부른 답은 알림을 다른 말로 되풀이했다(#251).
          if ((blocked.length === 0 || featureResults.some((r) => r.ok)) && cardCalls.length === 0 && peerResults.length === 0 && attachmentResults.length === 0 && featureResults.every((r) => r.answersAll) && settingResults.every((r) => r.answersAll)) break;
          modelMessages = [...modelMessages, ...responses, toolResultMessage(results)];
          state = await promptState(db, userId, undefined, { originsOnly });
          marks = joinMarks(marks, state.marks);
          running = idle();
        }
        text = said || (fallbackOf(spokenFor) ?? '');
        if (!cardMade() && (claimed || (await untrueCard(text)))) text = CARD_MISSED_TEXT;
        else if (claimedButton || untrueButton(text)) text = BUTTON_MISSED_TEXT;
        else if (claimedStyle && !styleSet) text = STYLE_MISSED_TEXT;
        else if (claimedChange || untrueChange(text)) text = claimsDid(text, quotable) && !claimsChange(text, quotable) ? DID_MISSED_TEXT : CHANGE_MISSED_TEXT;
        else if (claimedContact) text = CONTACT_MISSED_TEXT;
        // 부탁한 기억은 모델이 저장하지 않았어도 이 차례에 저장한다. 저장하지 않았으면 저장했다고 답하지 않는다.
        let remembered = spokenFor.some((r) => r.ok && r.call.name === REMEMBER_FACT);
        const fact = !remembered && asksRemember(quotable) ? rememberText(quotable) : null;
        if (fact) {
          const call = { id: `remember:${messageId}`, name: REMEMBER_FACT, input: { text: fact, category: 'other' } };
          const [r] = await runPeerTools({ db, redis, userId, messageId, saidAt: m.createdAt, said: quotable, before: '' }, [call]);
          remembered = !!r?.ok;
          // 알림 말풍선이 나갔으면 같은 말의 답은 되풀이다.
          if (r?.noticed && claimsRemember(text, quotable)) {
            text = '';
            settingsRun = true;
          }
        }
        if (!remembered && !settingsRun && !/[?？]\s*$/.test(quotable) && claimsRemember(text, quotable)) text = REMEMBER_MISSED_TEXT;
        if (!text && moved) return;
        if (!text && smallTalk && !settingsRun) text = '별말씀을요.';
        // `set_*` 를 실행한 차례는 빈 답이 정상이다(말풍선 없음).
        if (!text && settingsRun) {
          // 말풍선 없이 끝난 말에도 처리 표식을 남긴다: 다음 말에 다시 섞이지 않게.
          await db.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered: { settings: true } })}::jsonb` }).where(eq(messages.id, messageId));
          return;
        }
        stubMark = attachments?.stubMark() ?? null;
        if (!text) throw new Error('모델이 빈 답을 돌려줬다');
        current = TYPING;
        await publishStatus(redis, userId, current);
      } catch (e) {
        system = true;
        const noResponse = e instanceof ModelTimeoutError || (deadline.aborted && e === deadline.reason);
        const unavailable = isUnavailable(e);
        // 카드가 남아 있으면 「주문하지 않았어요」라고 하지 않고 그대로라고만 말한다.
        const kept = hasTargets && !moved;
        text = e instanceof LlmNotConfiguredError ? NOT_CONFIGURED_TEXT : unavailable ? TURN_UNAVAILABLE_TEXT : noResponse && !hasTargets ? TURN_NO_RESPONSE_TEXT : TURN_FAILED_TEXT;
        interrupted = text === TURN_FAILED_TEXT;
        if (kept) text = `${text} ${TARGETS_KEPT_TEXT}`;
        if (!(e instanceof LlmNotConfiguredError)) logFailure(unavailable ? 'turn_unavailable' : 'turn_failed', { userId, messageId, elapsedMs: Date.now() - startedAt, deadlineHit: deadline.aborted }, e);
      }
      if (stubMark && !system) text = `${text}\n\n${localize(u.locale, stubMark)}`;
      const reply = system ? null : splitDrafts(text);
      const sampleOk = !!reply && !dirty && !marks.tainted;
      const posted = await post(reply ? { text: reply.text, ...(reply.drafts.length > 0 ? { drafts: reply.drafts } : {}), ...(invite ? { invite: true } : {}) } : { text, [SYSTEM_BODY_FLAG]: true, ...(interrupted ? { interrupted: true } : {}) }, sampleOk);
      if (sampleOk && posted.created && reply!.text) await keepSample(db, userId, posted.message.id, reply!.text, 'pickle');
    } finally {
      clearInterval(keepAlive);
      await publishStatus(redis, userId, null);
    }
  };
}

type MessageRow = typeof messages.$inferSelect;

/** 모델 없이 고정 말풍선으로 답하고, 밀린 말을 「답하지 않은 말」로 남긴다(명세 21 §3). */
async function refuseExhausted(deps: ChatDeps, m: MessageRow, now: Date): Promise<void> {
  const { db, redis } = deps;
  const ids = (await answeringView(db, m)).pending.map((r) => r.id);
  await db.update(messages).set({ body: sql`${messages.body} || '{"unanswered":true}'::jsonb` }).where(inArray(messages.id, ids));
  const { resetAt, tickets, period } = await readUsage(db, m.userId, now);
  await postMessage(db, redis, { userId: m.userId, role: 'pickle', kind: 'text', body: { text: usageExhaustedText(new Date(resetAt), now, period), usageLimit: { resetAt, tickets } }, clientId: `turn:${m.id}` });
}

async function hasScreenCard(db: Db, rows: MessageRow[]): Promise<boolean> {
  const ids = rows.filter((r) => r.kind === 'card').map((r) => (r.body as { cardId?: unknown }).cardId).filter((id): id is string => typeof id === 'string');
  if (ids.length === 0) return false;
  const [found] = await db.select({ id: cards.id }).from(cards).where(and(inArray(cards.id, ids), eq(cards.bundleRef, SCREEN_CARD_REF))).limit(1);
  return !!found;
}

const createsMailWatch = (c: AgentCall): boolean => c.name === CREATE_AUTOMATION && (c.input as { trigger?: { type?: unknown } } | null)?.trigger?.type === 'mail';

const without = (tools: ToolSet, name: string): ToolSet => Object.fromEntries(Object.entries(tools).filter(([k]) => k !== name));
const isCallBubble = (r: MessageRow): boolean => !!r.clientId?.startsWith('call:');

/** 메일·일정의 글을 옮긴 말풍선(`body.external`)은 모델에 원문을 싣지 않는다(명세 06 §7). */
export const EXTERNAL_RECORD = '[기록] 메일·일정을 보고 답함';
export const PHONE_RECORD = '[기록] 연습 전화(실제 아님)';
const REAL_PHONE_RECORD = '[기록] 전화 대행';
export function modelTextOf(body: unknown): string {
  const b = body as { text?: string; external?: unknown; fromCall?: unknown; record?: string; modelText?: string };
  // 연습 전화의 결과는 상대의 말에서 나온 값이라 고정 한 줄만 싣는다(명세 07 §8).
  // 실제 전화의 기록 줄에는 `previous` 로 가리킬 식별자를 싣는다(명세 14 §6.1).
  if (b.fromCall) return b.record?.startsWith(REAL_PHONE_RECORD) ? `${b.record} · 전화 id ${String(b.fromCall)}` : (b.record ?? PHONE_RECORD);
  // `modelText` 는 화면 글에서 바깥 글(페이지 이름)을 뺀 것이다(명세 11 §9).
  return b.external ? (b.record ?? EXTERNAL_RECORD) : (b.modelText ?? b.text ?? '');
}

/**
 * 지금 답하는 말 [m] 기준의 이력. `pending` 은 아직 답하지 않은 사용자 말(m 까지)이고, `rows` 에서 맨 뒤에 온다.
 * 저장 순서는 믿지 않는다: 앞 차례의 답·카드와 작업의 허락 카드는 이어 보낸 말보다 뒤에 저장된다(#268).
 * m 보다 나중의 사용자 말은 그 말의 차례가 답하므로 뺀다.
 * 통화의 말(`call:`)은 이력에만 남고 답 안 한 말이 아니다. 통화 차례의 답할 말은 지금 말 하나다(명세 07 §6).
 */
export async function answeringView(db: Db, m: MessageRow, limit = HISTORY_LIMIT): Promise<{ rows: MessageRow[]; pending: MessageRow[] }> {
  const all = (await db.select().from(messages).where(and(eq(messages.userId, m.userId), notRewound)).orderBy(desc(messages.seq)).limit(limit)).reverse();
  const replies = new Set(all.flatMap((r) => /^(?:turn|lead|confirm|autonomy):([^:]+)/.exec(r.clientId ?? '')?.[1] ?? []));
  const earlier = isCallBubble(m) ? [] : all.filter((r) => r.role === 'user' && r.seq! < m.seq! && !r.clientId?.startsWith('perm:') && !isCallBubble(r));
  const handed = earlier.length > 0 ? await db.select({ id: tasks.messageId }).from(tasks).where(inArray(tasks.messageId, earlier.map((r) => r.id))) : [];
  for (const t of handed) replies.add(t.id!);
  const done = (r: MessageRow) => replies.has(r.id) || !!(r.body as { answered?: unknown }).answered || !!r.clientId?.startsWith('choice:');
  const pending = [...earlier.slice(earlier.findLastIndex(done) + 1), m];
  const ids = new Set(pending.map((r) => r.id));
  const rest = all.filter((r) => !ids.has(r.id) && !(r.role === 'user' && r.seq! > m.seq! && !r.clientId?.startsWith('perm:') && !isCallBubble(r)));
  return { rows: [...rest, ...pending], pending };
}

/** 말풍선이 가리키는 예약·자동화 가운데 지금은 켜져 있지 않은 것(id → 상태). */
async function goneStates(db: Db, userId: string, rows: MessageRow[]): Promise<Map<string, string>> {
  const ids = (key: 'scheduleId' | 'automationId') => [...new Set(rows.flatMap((r) => (r.role === 'pickle' ? ((r.body as Record<string, unknown>)[key] as string | undefined) ?? [] : [])))];
  const [s, a] = [ids('scheduleId'), ids('automationId')];
  const found = [
    ...(s.length > 0 ? await db.select({ id: schedules.id, state: schedules.state, deletedAt: schedules.deletedAt }).from(schedules).where(and(eq(schedules.userId, userId), inArray(schedules.id, s))) : []),
    ...(a.length > 0 ? await db.select({ id: automations.id, state: automations.state, deletedAt: automations.deletedAt }).from(automations).where(and(eq(automations.userId, userId), inArray(automations.id, a))) : []),
  ];
  return new Map(found.flatMap((f) => {
    const state = f.deletedAt ? '지워졌다' : f.state === 'ended' ? '끝났다' : f.state === 'paused' ? '멈춰 있다' : null;
    return state ? [[f.id, state] as const] : [];
  }));
}

/** 「[기록]」으로 시작해, 모델이 옮겨 적어도 답에서 걸러진다. */
function withState(text: string, body: Record<string, unknown>, gone: Map<string, string>): string {
  const state = gone.get(String(body.scheduleId ?? body.automationId ?? ''));
  return state && !text.startsWith('[기록]') ? `[기록] (여기서 말한 것은 지금 ${state}) ${text}` : text;
}

/** 서버가 낸 카드 알림이면 이력에 실을 기록 줄. 카드 자체는 이력에 없어, 글만 남으면 그 글이 부탁의 답으로 보인다. */
function cardNoticeRecord(text: string): string | null {
  const is = (korean: string) => isText(text, korean);
  if ([REAL_CARD_TEXT, REAL_CALL_CARD_TEXT, SAME_CARD_TEXT, PHONE_NIGHT_CARD_TEXT, PHONE_NUMBER_CHANGED_CARD_TEXT].some(is)) return cardRecordText('전화');
  if ([PRACTICE_CARD_TEXT, PRACTICE_CALL_CARD_TEXT].some(is)) return cardRecordText('연습 전화');
  if (is(PHONE_CARD_CLOSED_TEXT)) return cardRecordText('전화');
  return is(CALL_SCREEN_CARD_TEXT) ? cardRecordText('화면') : null;
}

/**
 * 말풍선을 모델 이력으로 바꾼다. 사용자에게 보인 안내(실패·오류)는 원문 대신 짧은 기록으로 넣고, 작업 카드는 제목·상태·한 일(카드 단계) 한 줄로 넣는다.
 * 실패를 이력에서 통째로 빼면 모델은 맡은 일이 아직 안 끝난 줄 알고 「안녕」에도 그 일을 다시 시작했다(리뷰 F12).
 * 오류로 답하지 못한 차례는 「답하지 못함」으로 닫는다 — 답 없는 요청으로 남아 다음 차례가 이어받지 않게.
 */
export async function historyOf(deps: Pick<ChatDeps, 'db'>, surviving: Array<typeof messages.$inferSelect>, answering: ReadonlySet<string> = new Set()): Promise<HistoryItem[]> {
  const rows = await withRewound(deps.db, surviving);
  const cardIds = rows.filter((r) => r.kind === 'card').map((r) => (r.body as { cardId?: unknown }).cardId).filter((id): id is string => typeof id === 'string');
  // 부탁 작업은 「[기록] {별명}님 부탁: {상태}」 한 줄로만 싣는다(명세 05 §8): 시작·결과 말풍선과 파일, 허락 카드는 버린다.
  const peers = rows.length > 0 ? await peerTasksOf(deps.db, rows[0]!.userId) : [];
  const peerById = new Map(peers.map((t) => [t.id, t]));
  const peerBubbles = new Set(peers.map((t) => t.messageId));
  const ofPeerTask = (clientId: string | null) => /^task-(?:final|failed|file):/.test(clientId ?? '') && peerById.has(clientId!.split(':')[1]!);
  const peerAsks = peers.length > 0 ? await deps.db.select({ id: permissionRequests.id }).from(permissionRequests).where(inArray(permissionRequests.taskId, peers.map((t) => t.id))) : [];
  const peerRequestIds = new Set(peerAsks.map((q) => q.id));
  const cardRows = cardIds.length > 0 ? await deps.db.select({ id: cards.id, taskId: cards.taskId, state: cards.state, requestId: cards.requestId, bundleRef: cards.bundleRef, peerErrandId: cards.peerErrandId, actionId: cards.actionId }).from(cards).where(inArray(cards.id, cardIds)) : [];
  const cardById = new Map(cardRows.map((c) => [c.id, c]));
  const requestIds = cardRows.map((c) => c.requestId).filter((id): id is string => id !== null);
  const requestRows = requestIds.length > 0 ? await deps.db.select({ id: permissionRequests.id, options: permissionRequests.options, optionId: permissionRequests.optionId, answeredAt: permissionRequests.answeredAt }).from(permissionRequests).where(inArray(permissionRequests.id, requestIds)) : [];
  const optionLabels = new Map(requestRows.map((q) => [q.id, optionLabelOf(q)]));
  const answeredAt = new Map(requestRows.map((q) => [q.id, q.answeredAt]));
  const userId = rows[0]?.userId;
  const records = userId ? await peerRecords(deps.db, userId, [...new Set(cardRows.flatMap((c) => c.peerErrandId ?? []))]) : new Map<string, string>();
  const gone = userId ? await goneStates(deps.db, userId, rows) : new Map<string, string>();
  const acted = await actedKinds(deps.db, rows.filter((r) => r.rewoundAt).flatMap((r) => cardById.get(String((r.body as { cardId?: unknown }).cardId))?.actionId ?? []));
  const quoted = userId ? await quotedLines(deps.db, userId, rows, answering) : new Map<string, string>();
  const out: HistoryItem[] = [];
  for (const r of rows) {
    const body = r.body as Record<string, unknown>;
    // 되돌린 구간은 말을 싣지 않고 실행한 일만 「[기록]」 한 줄로 남긴다(명세 18 §5).
    if (r.rewoundAt && r.kind === 'text') {
      if (body.fromCall) out.push({ role: 'pickle', text: modelTextOf(body) });
      else if (body.scheduleId || body.automationId) out.push({ role: 'pickle', text: body.scheduleId ? '[기록] 예약을 만들었다.' : '[기록] 자동화를 만들었다.' });
      continue;
    }
    if (r.rewoundAt && r.kind === 'card') {
      const card = cardById.get(String(body.cardId));
      if (card?.actionId) {
        const done = ACTED[acted.get(card.actionId) ?? ''];
        const state = card.state as { status?: string; title?: string };
        if (done && state.status === 'done') out.push({ role: 'pickle', text: `[기록] ${done}${state.title ? `: ${state.title}` : ''}` });
        continue;
      }
      if (card?.bundleRef === SCREEN_CARD_REF || card?.bundleRef === PHONE_NUMBERS_CARD_REF) continue;
    }
    if (peerBubbles.has(r.id) || ofPeerTask(r.clientId) || peerRequestIds.has((body.permission as { requestId?: string } | undefined)?.requestId ?? '')) continue;
    if (r.kind === 'text' && typeof body.text === 'string') {
      // 때가 되어 보낸 알림은 글만 남으면 부탁의 되풀이로 읽혀, 보냈다는 사실과 시각을 싣는다.
      if (r.role === 'pickle' && r.clientId?.startsWith('schedule-run:')) out.push({ role: 'pickle', text: `[기록] ${kstStamp(r.createdAt)}에 예약 알림을 채팅에 보냈다: 「${modelTextOf(body)}」` });
      else if (!body[SYSTEM_BODY_FLAG]) out.push({ role: r.role as 'user' | 'pickle', text: r.role === 'user' ? `${body.unanswered ? `${UNANSWERED_MARK} ` : ''}${quoted.get(r.id) ?? ''}${saidWithAttachments(body)}` : (cardNoticeRecord(body.text) ?? withState(modelTextOf(body), body, gone)) });
      else if (r.clientId?.startsWith('turn:')) out.push({ role: 'pickle', text: '[기록] 이 말에는 오류로 답하지 못했다.' });
      else if (r.clientId?.startsWith('task-failed:')) out.push({ role: 'pickle', text: `[기록] 작업이 끝나지 못했다: ${body.text}` });
    } else if (r.kind === 'choice' && typeof body.text === 'string' && Array.isArray(body.options)) {
      // 선택 말풍선도 피클이 한 질문이다. 사용자가 버튼 대신 번호로 답해도 무슨 질문이었는지 알게 번호를 붙여 넣는다(#118).
      const opts = (body.options as Array<{ title?: string; description?: string }>).map((o, i) => `${i + 1}. ${o.title ?? ''}: ${o.description ?? ''}`);
      out.push({ role: 'pickle', text: `${body.text}\n${opts.join('\n')}` });
    } else if (r.kind === 'card') {
      const card = cardById.get(String(body.cardId));
      if (card?.bundleRef === SCREEN_CARD_REF) {
        out.push({ role: 'pickle', text: screenRecordText((card.state as ScreenCardState).buttonLabel) });
        continue;
      }
      if (card?.bundleRef === PHONE_NUMBERS_CARD_REF) {
        out.push({ role: 'pickle', text: NUMBERS_CARD_RECORD });
        continue;
      }
      // 피클끼리 대화 카드는 상대의 말이 들어 있어 상태 한 줄만 싣는다(명세 05 §7). 모르는 묶음의 카드는 버린다.
      if (card && isPeerCardRef(card.bundleRef)) {
        const line = records.get(card.peerErrandId ?? '');
        if (line && !out.some((h) => h.text === line)) out.push({ role: 'pickle', text: line });
        continue;
      }
      const peer = card?.taskId ? peerById.get(card.taskId) : undefined;
      if (peer) {
        const st = card!.state as TaskCardState;
        if (!card!.requestId) out.push({ role: 'pickle', text: peerRecordText(peer.title ?? '부탁', st.status, st) });
        continue;
      }
      if (card && !RECORDED_CARDS.has(card.bundleRef.split('@')[0]!)) continue;
      if (card?.bundleRef === PROFILE_INTRO_CARD_REF) out.push({ role: 'pickle', text: profileIntroRecordText(card.state as ProfileIntroCardState) });
      else if (card?.bundleRef === MCP_ADD_CARD_REF) out.push({ role: 'pickle', text: mcpAddRecordText(card.state as McpAddCardState) });
      else if (card?.bundleRef === VAULT_CARD_REF) out.push({ role: 'pickle', text: vaultRecordText(card.state as VaultCardState) });
      else if (card) out.push({ role: 'pickle', text: card.requestId ? permissionRecordText(card.state as PermissionCardState, optionLabels.get(card.requestId), answeredAt.get(card.requestId)) : taskRecordText(card.state as TaskCardState) });
    } else if (r.kind === 'file' && typeof body.name === 'string') {
      // 그림은 말로 다시 고를 수 있게 id 를 함께 싣는다(명세 21 §16.6).
      const picture = typeof body.mime === 'string' && body.mime.startsWith('image/') && typeof body.artifactId === 'string';
      out.push({ role: 'pickle', text: picture ? `[기록] 그림 ${material(body.name)} (${body.artifactId as string}) 을 채팅과 보관함에 올렸다.` : `[기록] 문서 ${body.name} 을 보관함에 남겼다.` });
    }
  }
  return out;
}

/** 되돌린 구간에서 실행한 승인 카드의 「[기록]」 글. */
const ACTED: Record<string, string> = { calendar_add: '일정을 캘린더에 넣었다', calendar_change: '일정을 바꿨다', calendar_delete: '일정을 지웠다', mail_change: '메일을 바꿨다', mail_send: '메일을 보냈다', phone_call: '전화 걸기를 승인받아 진행했다' };

async function actedKinds(db: Db, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const found = await db.select({ id: pendingActions.id, kind: pendingActions.kind }).from(pendingActions).where(and(inArray(pendingActions.id, ids), eq(pendingActions.state, 'done')));
  return new Map(found.map((a) => [a.id, a.kind]));
}

/** 실행한 일이 남을 수 있는 되돌린 줄. 사용자의 말은 읽지 않는다. */
const EXECUTED = sql`(${messages.kind} in ('card', 'file') or (${messages.role} = 'pickle' and ${messages.body} ?| array['fromCall', 'scheduleId', 'automationId']))`;

/** 실린 이력의 범위에 되돌린 구간의 「한 일」 줄을 번호 순서로 끼운다. */
async function withRewound(db: Db, rows: MessageRow[]): Promise<MessageRow[]> {
  const last = rows.at(-1);
  if (!last || last.seq == null || rows.some((r) => r.rewoundAt)) return rows;
  // rewound-ok: 되돌린 구간에서 실행한 일만 「[기록]」 으로 싣는다
  const gone = await db.select().from(messages).where(and(eq(messages.userId, last.userId), isNotNull(messages.rewoundAt), lt(messages.seq, last.seq), EXECUTED)).orderBy(desc(messages.seq)).limit(HISTORY_LIMIT);
  // 창이 꽉 찼으면 그보다 오래된 일은 싣지 않는다.
  const from = rows.length >= HISTORY_LIMIT ? (rows[0]!.seq ?? 0) : 0;
  const added = gone.filter((r) => (r.seq ?? 0) > from);
  return added.length === 0 ? rows : [...rows, ...added].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/** 답하는 차례의 인용과 지난 이력의 인용 길이(명세 18 §5). */
const QUOTE_NOW_MAX = 8_000;
const QUOTE_PAST_MAX = 500;

/** 답장한 사용자 말의 id → 모델에 그 말 앞에 붙일 인용 줄. */
async function quotedLines(db: Db, userId: string, rows: MessageRow[], answering: ReadonlySet<string>): Promise<Map<string, string>> {
  const replies = rows.filter((r) => r.role === 'user' && r.replyTo && !r.rewoundAt);
  if (replies.length === 0) return new Map();
  // rewound-ok: 감춘 말은 「지운 메시지」로 싣는다
  const found = await db.select().from(messages).where(and(eq(messages.userId, userId), inArray(messages.id, replies.map((r) => r.replyTo!))));
  const byId = new Map(found.map((q) => [q.id, q]));
  return new Map(
    replies.map((r) => {
      const q = byId.get(r.replyTo!);
      if (!q || q.rewoundAt) return [r.id, '(답장한 말: 지운 메시지)\n'] as const;
      // 바깥 글을 옮긴 말풍선에 답장해도 본문은 싣지 않는다(명세 21 §4).
      if ((q.body as { external?: unknown }).external) return [r.id, '(답장한 말: 바깥 글에 답장함)\n'] as const;
      // 통화 상대의 말에서 나온 값은 고정 한 줄만 싣는다(명세 07 §8).
      const text = [...((q.body as { fromCall?: unknown }).fromCall ? modelTextOf(q.body) : quoteText(q.body))];
      const max = answering.has(r.id) ? QUOTE_NOW_MAX : QUOTE_PAST_MAX;
      return [r.id, `(답장한 말: 「${text.length > max ? `${text.slice(0, max).join('')} (뒤 생략)` : text.join('')}」)\n`] as const;
    }),
  );
}

/** 이 말보다 먼저 떠 있던 허락 카드 가운데, 말을 보낸 뒤에 버튼으로 답한 것. 그 말은 반영되지 않았다. */
async function buttonAnswersAfter(deps: ChatDeps, userId: string, seq: number): Promise<Array<{ title: string; rows: Array<{ label: string; value: string }>; answer: string }>> {
  const bubbles = await deps.db.select({ body: messages.body }).from(messages).where(and(notRewound, eq(messages.userId, userId), like(messages.clientId, 'perm:%'), gt(messages.seq, seq)));
  const ids = bubbles.map((b) => (b.body as { permission?: { requestId?: string } }).permission?.requestId).filter((id): id is string => !!id);
  // PC 명령 카드의 답은 말풍선이 없어 답한 때로 본다.
  const said = deps.db.select({ at: messages.createdAt }).from(messages).where(and(notRewound, eq(messages.userId, userId), eq(messages.seq, seq)));
  const pcCommand = and(eq(permissionRequests.kind, 'pc'), sql`${permissionRequests.pc}->>'type' = 'approve'`, eq(permissionRequests.answeredBy, 'button'), gt(permissionRequests.answeredAt, sql`(${said})`));
  const rows = await deps.db
    .select({ title: permissionRequests.title, rows: permissionRequests.rows, answer: permissionRequests.answerText })
    .from(permissionRequests)
    .innerJoin(tasks, eq(tasks.id, permissionRequests.taskId))
    .where(and(eq(permissionRequests.userId, userId), ids.length > 0 ? or(inArray(permissionRequests.id, ids), pcCommand) : pcCommand, isNull(tasks.peerErrandId)));
  return rows.map((r) => ({ title: r.title, rows: r.rows as Array<{ label: string; value: string }>, answer: r.answer ?? '' }));
}

/** 단계 줄 뒤에 「3단계 중 1단계 끝」을 붙인다(명세 20 §4). */
const withPlan = (step: string | null, plan: TaskCardState['plan']): string | null => (plan ? [step, planText(plan)].filter(Boolean).join(' · ') : step);

/** 진행 중인 작업의 제목과 현재 단계 줄(모델이 새 말에 답할 때 본다). */
export async function activeTasks(deps: ChatDeps, userId: string): Promise<Array<{ title: string; step: string | null; told?: string }>> {
  const rows = await deps.db
    .select({ id: tasks.id, title: tasks.title, status: tasks.status, state: cards.state, interrupt: tasks.interrupt, peerErrandId: tasks.peerErrandId })
    .from(tasks)
    .leftJoin(cards, and(eq(cards.taskId, tasks.id), isNull(cards.requestId)))
    .where(and(eq(tasks.userId, userId), inArray(tasks.status, [...ACTIVE_STATUSES])))
    .orderBy(tasks.queuedAt);
  const told = await toldToTasks(deps, userId);
  return rows.map((r) => ({
    ...(told.has(r.id) ? { told: told.get(r.id) } : {}),
    title: r.title ?? '작업',
    // 그만두라고 전한 일은 아직 안 닫혔어도 「준비하는 중」이 아니다(#306).
    step: withPlan(r.peerErrandId ? peerStatusText(r.status, r.state as TaskCardState | null) : r.interrupt?.kind === 'cancel' ? '그만두는 중' : r.status === 'running' ? ((r.state as TaskCardState | null)?.currentLabel ?? null) : r.status === 'awaiting_permission' ? ((r.state as TaskCardState | null)?.currentLabel === INPUT_WAITING_LABEL ? '입력 대기' : (r.state as TaskCardState | null)?.currentLabel === CHOICE_WAITING_LABEL ? '선택 대기' : TASK_STATUS_TEXT.awaiting_permission!) : '준비하는 중', (r.state as TaskCardState | null)?.plan),
  }));
}

/** 채팅으로 작업에 전한 말(허락의 답·도는 작업의 취소·변경). 작업마다 가장 최근 것. */
async function toldToTasks(deps: ChatDeps, userId: string): Promise<Map<string, string>> {
  const said = await deps.db
    .select({ body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), sql`(${messages.body}->'answered') ?| array['requestId', 'taskId']`))
    .orderBy(desc(messages.seq))
    .limit(HISTORY_LIMIT);
  const bodies = said.map((m) => m.body as { answered: { requestId?: string; taskId?: string } });
  const requestIds = bodies.flatMap((b) => b.answered.requestId ?? []);
  const requests = requestIds.length > 0 ? await deps.db.select({ id: permissionRequests.id, taskId: permissionRequests.taskId }).from(permissionRequests).where(inArray(permissionRequests.id, requestIds)) : [];
  const taskOf = new Map(requests.map((r) => [r.id, r.taskId]));
  const out = new Map<string, string>();
  for (const b of bodies) {
    const taskId = b.answered.taskId ?? taskOf.get(b.answered.requestId ?? '');
    const text = saidText(b);
    if (taskId && text && !out.has(taskId)) out.set(taskId, text);
  }
  return out;
}

/** 함께 본 앞선 말에도 같은 처리 표식을 남긴다: 뒤의 작업 제목에 섞이지 않게. */
async function markAlso(db: Db, messageId: string, ids: string[]): Promise<void> {
  const others = ids.filter((id) => id !== messageId);
  if (others.length === 0) return;
  const [latest] = await db.select({ body: messages.body }).from(messages).where(and(eq(messages.id, messageId), notRewound));
  const answered = (latest?.body as { answered?: unknown } | undefined)?.answered;
  if (answered) await db.update(messages).set({ body: sql`${messages.body} || ${JSON.stringify({ answered })}::jsonb` }).where(inArray(messages.id, others));
}

interface HandOffInput {
  sampleOk?: boolean;
  /** 통화에서 맡긴 작업의 통화. */
  fromCallId?: string;
  userId: string;
  messageId: string;
  userText: string;
  /** 모델이 도구를 부르기 전에 한 말(있으면 말풍선으로 먼저 나간다). */
  leadIn: string;
  /** 차례의 시간 한도. 제목 짓기도 이 안에서 끝낸다. */
  deadline: AbortSignal;
  handoff: Handoff;
  /** 제목을 지을 때 보는 메시지. 긴 이력을 넘길 때는 앞의 부탁이 섞이지 않게 따로 준다. */
  titleFrom?: ModelMessage[];
  /** 답을 기다리는 허락 요청들. */
  apartFrom: string[];
  /** 새 부탁과 함께 그만둔 것이 있다. */
  replaced: boolean;
  /** 이번 말의 번호. */
  messageSeq: number;
  /** 넘기는 차례의 이력 표시. 새 일은 켠 채 시작한다. */
  marks?: Marks;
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
    .innerJoin(messages, and(eq(messages.id, cards.messageId), notRewound))
    .innerJoin(tasks, eq(tasks.id, cards.taskId))
    .where(and(eq(tasks.userId, o.userId), or(and(isNull(cards.requestId), or(eq(tasks.status, 'succeeded'), isNotNull(tasks.interrupt))), o.apartFrom.length > 0 ? inArray(cards.requestId, o.apartFrom) : undefined)));
  if (card?.seq == null) return null;
  const rows = await db
    .select({ body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, o.userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), gt(messages.seq, card.seq), lte(messages.seq, o.messageSeq), or(isNull(messages.clientId), and(notLike(messages.clientId, 'choice:%'), notLike(messages.clientId, 'perm:%')))))
    .orderBy(messages.seq);
  // 다른 일에 전한 말(허락의 답·그만두거나 바꾸라는 말)은 새 일의 말이 아니다.
  return rows.map((r) => r.body as { answered?: unknown; unanswered?: unknown }).filter((b) => !b.answered && !b.unanswered).map(saidText).filter(Boolean);
}

/** 이만큼의 말 안에서 넘긴 일은 바로 앞 일을 잇는 것으로 본다. */
const CONTINUES_WITHIN = 2;

/** 제안에서 시작한 일을 잇는가(명세 22 §7). 어느 일을 잇는지는 알 수 없어, 가장 새 일이 그런 일이고 끝난 뒤 말이 적으면 잇는 것으로 친다(더 묻는 쪽). */
async function continuesSuggestion(db: Db, userId: string): Promise<boolean> {
  const [last] = await db.select({ fromSuggestion: tasks.fromSuggestion, finishedAt: tasks.finishedAt }).from(tasks).where(eq(tasks.userId, userId)).orderBy(desc(tasks.queuedAt)).limit(1);
  if (!last?.fromSuggestion) return false;
  if (!last.finishedAt) return true;
  const after = await db.select({ id: messages.id }).from(messages).where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), gt(messages.createdAt, last.finishedAt))).limit(CONTINUES_WITHIN + 1);
  return after.length <= CONTINUES_WITHIN;
}

/** 작업 행·카드를 만들고 `computer` 큐에 넣는다. 큐에 못 넣으면 그 자리에서 실패로 닫는다. */
export async function handOff(deps: ChatDeps, queue: NonNullable<TurnOptions['computerQueue']>, router: ModelRouter, o: HandOffInput): Promise<void> {
  const { db, redis } = deps;
  const userTexts = (await saidSinceOtherWork(db, o)) ?? (o.titleFrom ?? o.handoff.messages).filter((m) => m.role === 'user' && typeof m.content === 'string').map((m) => m.content as string);
  const suggested = await suggestTaskTitle(router, titleSource(userTexts.length > 0 ? userTexts : [o.userText], o.handoff.calls), o.deadline, (attempts) => logFailure('task_title_empty', { userId: o.userId, messageId: o.messageId, attempts }, new Error('제목 모델이 두 번 모두 빈 제목을 냈다')), await userLocale(db, o.userId)).catch((e) => (logFailure('task_title_failed', { userId: o.userId, messageId: o.messageId }, e), null));
  const title = suggested || keywordTitle(o.userText || userTexts.at(-1) || '', o.handoff.calls);
  // 도구를 부르며 「묻지 않았어요」처럼 하지 않았다는 말을 앞세우면 한 일과 어긋난다(#299).
  if (o.leadIn && !/않았|안 했|못 했/.test(o.leadIn)) await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: o.leadIn }, clientId: `lead:${o.messageId}`, ...o.marks });
  const [task] = await db.insert(tasks).values({ userId: o.userId, messageId: o.messageId, title, status: 'queued', handoff: o.handoff, fromCallId: o.fromCallId, pcTask: o.handoff.calls.some((c) => c.name === USE_PC), sampleOk: o.sampleOk ?? false, fromSuggestion: await continuesSuggestion(db, o.userId), ...(o.marks ? markColumns(o.marks) : {}) }).returning({ id: tasks.id });
  const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  await createTaskCard(db, redis, { userId: o.userId, taskId: task!.id, state });
  try {
    await queue.enqueue(task!.id, o.userId);
  } catch (e) {
    console.error('[worker] 컴퓨터 큐에 넣지 못했다', { taskId: task!.id }, e);
    const finishedAt = new Date();
    if (await closeTask(db, redis, 'failed', { userId: o.userId, taskId: task!.id, errorCode: 'queue_error', finishedAt, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] })) {
      await postMessage(db, redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('queue_error'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${task!.id}` });
    }
  }
}
