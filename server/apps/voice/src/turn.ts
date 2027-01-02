import { historyClean, promptClean } from '@pickle/core/base/sample.js';
// 통화 차례(명세 07 §4·§6·§7, #513). 음성 에이전트(#511)는 이 모양만 부른다.
import { authoredBy, rememberUrls } from '@pickle/core/base/seenUrls.js';
import type { ModelMessage } from 'ai';
import { contactRefusals } from '@pickle/core/base/contactGate.js';
import { historyMarks, joinMarks, NO_MARKS, readNow, type Marks } from '@pickle/core/base/marks.js';
import { phonebookFeature } from '@pickle/core/base/phonebookFeature.js';
import { eq, and } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import {
  OPEN_SCREEN,
  appScreenToolSet,
  buildSystemPrompt,
  computerToolSet,
  isSmallTalk,
  logErrorKind,
  permissionToolSet,
  pickRouter,
  streamAgentStep,
  internalMarkGate,
  toModelMessages,
  toolResultMessage,
  vaultTurnToolSet,
  type ModelRouter,
  CARD_MISSED_NOTE,
  CARD_MISSED_TEXT,
  cardClaimGate,
  claimsCard,
  CHANGE_MISSED_TEXT,
  claimsChange,
  asksPress,
  LOOK_UP,
  SHOW_SCHEDULED,
  FIND_PHONEBOOK,
  SHOW_PHONE_NUMBER,
  NO_OPEN_CARD_NOTE,
} from '@pickle/agent';
import { hasOpenPhoneCard, usagePromptLine, ensureUsage, periodStopText } from '@pickle/events';
import { messages, users, type Db, notRewound } from '@pickle/db';
import { languageOf, localize, loadCallSettings, loadConnectSettings, maskCardNumbers, type UsageSettings } from '@pickle/protocol';
import { DEFAULT_PREFIX, type Queues } from '@pickle/queues';
import { confirmedAppointments } from '@pickle/core/base/appointments.js';
import { launcherUrlOf } from '@pickle/core/base/config.js';
import { billUsage } from '@pickle/core/base/usage.js';
import { loadChatTools, type ChatToolResult, type Features } from '@pickle/core/base/feature.js';
import { runScreenTools, screenOptions, usesIphone } from '@pickle/core/chat/screen.js';
import { doneWork, promptState } from '@pickle/core/chat/promptState.js';
import { createPush } from '@pickle/core/notify/push.js';
import { activeTasks, answeringView, handOff, historyOf } from '@pickle/core/chat/turn.js';
import { LockBusy, UserLock } from '@pickle/core/base/userLock.js';
import { vaultSecrets } from '@pickle/core/purchase/vaultInput.js';
import { CARD_TEXT } from '@pickle/core/phone/cardText.js';
import { callFeatures } from '@pickle/core/phone/features.js';
import { travelFeature } from '@pickle/core/travel/feature.js';
import { minioConfigFromEnv, MinioStore } from '@pickle/storage';
import { allowedInCall, CALL_READ_TOOLS, CALL_TASK_TOOLS, callControlToolSet, HANG_UP, PHONE_CALL_TOOL, STOP_CALL_TASK, stopCallTasks } from './tools.js';

export interface CallTurnDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  router: ModelRouter;
  queues: Queues;
  /** 컴퓨터 작업을 시작할 수 있다. 기본은 작업 컴퓨터가 켜져 있을 때(`launcherUrlOf`). */
  computer?: boolean;
  /** 비밀 보관이 연결돼 있다. 기본은 `VAULT_GATE_URL` 이 있을 때. */
  vault?: boolean;
  /** 통화의 도구. 기본은 `callFeatures`. */
  features?: Features;
  /** 채팅 잠금의 Redis 접두사(시험). */
  prefix?: string;
  /** 잠금을 다시 시도하기 전의 기다림(시험에서 시계를 당긴다). */
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export interface CallTurnInput {
  userId: string;
  callId: string;
  /** 받아 적은 한 말. */
  text: string;
  /** 끼어들거나 말이 이어 붙으면 끊긴다. */
  signal: AbortSignal;
  /**
   * 말이 확정되면(이어 붙이기 기다림 1.5초가 지나거나 첫 소리가 나면) 저장한 사용자 말풍선의 id, 버려지면 거절된다.
   * 도구는 이것을 기다린 뒤에 실행한다. 말풍선(`call:{callId}:{n}`·`…:reply`)은 음성 에이전트가 저장한다.
   */
  confirmed: Promise<string>;
  /** 이 답은 개선용 표본에 담아도 된다(명세 21 §16.23). */
  clean?: () => void;
  /** 이 답을 다 말한 뒤 통화를 끊는다. */
  hangUp?: () => void;
  /** 이 답의 말풍선에 남길 글. 연습 전화를 건 차례는 고정 문구만 남긴다(명세 07 §8). */
  keepOnly?: (text: string) => void;
  /** 통화를 걸 때의 사용량 한도. 걸린 통화는 끝까지 이것을 따른다(명세 24). 없으면 지금 값. */
  usage?: UsageSettings;
}

/** 답을 흘려 낸다. 문장으로 자르는 것은 받는 쪽이다. */
export type CallTurn = (input: CallTurnInput) => AsyncIterable<string>;

export const BUSY_TEXT = '잠깐만요, 채팅 답을 마저 하고 있어요.';
export const GIVE_UP_TEXT = '잠시 뒤에 다시 말해 주세요.';
export const STARTED_TEXT = '네, 바로 시작할게요. 화면에서 볼 수 있어요.';
export const STOPPED_TEXT = '네, 그만둘게요.';
export const NOTHING_TO_STOP_TEXT = '이번 통화에서 맡긴 일은 없어요.';
export const BYE_TEXT = '네, 끊을게요.';
/** 하루 사용량이 다하면 지금 답을 마치고 이 말 뒤에 끊는다(명세 21 §3). */
export const USAGE_BYE_TEXT = '오늘 사용량을 다 써서 끊을게요';
/** 주·월·년 한도에 닿았을 때. */
export const USAGE_PERIOD_BYE_TEXT = '이만 끊을게요.';
export const REFUSED_TEXT = '그건 채팅에 적거나 카드를 눌러 주세요.';

export const LOCK_TIMING = { retryMs: 500, noticeMs: 2_000, giveUpMs: 20_000 } as const;
/** 잠금을 쥔 채 모델을 기다리는 상한. */
const MODEL_DEADLINE_MS = 60_000;
const MAX_MODEL_CALLS = 3;
/** 말풍선이 저장되기 전에 도구를 읽을 때의 자리. */
const NO_MESSAGE = '00000000-0000-0000-0000-000000000000';

const sleepFor = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });

/** 확정되면 말풍선 id, 버려지거나 끊기면 null. */
function confirmedId(input: CallTurnInput): Promise<string | null> {
  if (input.signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const onAbort = () => resolve(null);
    input.signal.addEventListener('abort', onAbort, { once: true });
    void input.confirmed
      .then(
        (id) => resolve(input.signal.aborted ? null : id),
        () => resolve(null),
      )
      .finally(() => input.signal.removeEventListener('abort', onAbort));
  });
}

/** 밀어 넣은 조각을 순서대로 읽는 흐름. */
function channel() {
  const chunks: string[] = [];
  let wake: () => void = () => {};
  let end: { error?: unknown } | null = null;
  return {
    push(chunk: string) {
      chunks.push(chunk);
      wake();
    },
    close(error?: unknown) {
      end = { error };
      wake();
    },
    async *read(): AsyncGenerator<string> {
      for (;;) {
        while (chunks.length > 0) yield chunks.shift()!;
        if (end) {
          if (end.error !== undefined) throw end.error;
          return;
        }
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

export function createCallTurn(deps: CallTurnDeps): CallTurn {
  const { db, redis } = deps;
  const computer = deps.computer ?? !!launcherUrlOf(process.env);
  const vault = deps.vault ?? !!process.env.VAULT_GATE_URL?.trim();
  const sleep = deps.sleep ?? sleepFor;
  const phonebookKey = process.env.PHONEBOOK_KEY?.trim() || undefined;
  const minio = minioConfigFromEnv();
  const features: Features = deps.features ?? {
    list: [travelFeature, ...(phonebookKey ? [phonebookFeature(phonebookKey)] : []), ...callFeatures({ settings: loadCallSettings(process.env), queues: deps.queues, ...(phonebookKey ? { phonebookKey } : {}) })],
    deps: { db, redis, now: deps.now, router: deps.router, push: createPush(db, process.env, redis), connect: loadConnectSettings(process.env), queues: deps.queues, ...(minio ? { store: new MinioStore(minio) } : {}) },
  };
  // 채팅과 같은 잠금. 잠겨 있으면 줄 서지 않고 바로 돌아와 시한을 센다.
  const lock = new UserLock(redis, { prefix: deps.prefix ?? DEFAULT_PREFIX, queue: false });

  async function answer(input: CallTurnInput, say: (chunk: string) => void): Promise<void> {
    const { userId, callId, signal } = input;
    const [u] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!u) return;
    const text = maskCardNumbers(input.text);
    // 아직 저장되기 전일 수 있는 지금 말은 직접 만든다. 그사이 저장됐으면 이력에서 뺀다.
    const now: typeof messages.$inferSelect = { id: NO_MESSAGE, userId, clientId: `call:${callId}:now`, role: 'user', kind: 'text', body: { text, voice: { callId } }, seq: Number.MAX_SAFE_INTEGER, createdAt: deps.now() } as typeof messages.$inferSelect;
    const { rows } = await answeringView(db, now);
    const saved = rows.at(-2);
    const already = saved?.role === 'user' && !!saved.clientId?.startsWith(`call:${callId}:`) && maskCardNumbers((saved.body as { text?: string }).text ?? '') === text;
    let history: ModelMessage[] = toModelMessages(await historyOf({ db }, already ? rows.filter((r) => r !== saved) : rows));
    const shown = await historyMarks(db, rows.filter((r) => r !== now && r.id !== NO_MESSAGE));

    // 다른 공급자로 넘기지 않는다(명세 07 §5).
    const { provider } = pickRouter(deps.router, userId);
    const router = deps.router.use?.(provider, userId, { noOverflow: true }) ?? deps.router;
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]);
    // 통화 프로세스는 누가 내 PC 를 쓰는지 모른다. 주소는 누구에게나 출처만 싣는다(작업은 제 상태를 따로 읽는다).
    const state = await promptState(db, userId, undefined, { originsOnly: true });
    const appointments = await confirmedAppointments(db, userId, deps.now());
    /** 도구가 실행할 때 보는 표시. 프롬프트를 다 실은 뒤의 값으로 채운다. */
    const marks: Marks = { ...NO_MARKS };
    const feature = await loadChatTools(features, { userId, messageId: NO_MESSAGE, userText: '', said: text, marks, call: true });
    Object.assign(marks, [shown, state.marks, feature.marks].reduce(joinMarks));
    const tools = allowedInCall({
      ...(computer && !isSmallTalk(text) ? { ...computerToolSet(), ...permissionToolSet(), ...(vault ? vaultTurnToolSet() : {}) } : {}),
      ...feature.tools,
      ...callControlToolSet(),
      ...appScreenToolSet({ ...screenOptions(), ios: await usesIphone(db, userId) }),
    });
    const done = await doneWork(db, userId);
    const active = await activeTasks({ db, redis }, userId);
    const secrets = vault ? await vaultSecrets(db, userId) : [];
    let dirty = !historyClean(rows.filter((r) => r !== now)) || done.hidden > 0 || !promptClean(feature.plainGuides, [state.records, state.addresses, state.waiting, appointments, done.lines, active, secrets]);
    const system = buildSystemPrompt({
      call: true,
      said: languageOf(text, u.locale) ?? u.locale,
      locale: u.locale,
      country: u.country,
      userName: u.name ?? '사용자',
      pickleName: state.pickleName,
      speechStyle: state.speechStyle,
      computer,
      usage: await usagePromptLine(db, userId, new Date(), input.usage),
      autonomy: state.autonomy,
      rules: state.rules,
      records: state.records,
      addresses: state.addresses,
      waiting: state.waiting,
      appointments,
      done,
      activeTasks: active,
      connected: feature.connected,
      guides: feature.guides,
      ...(vault ? { vault: { secrets, turn: computer } } : {}),
    });

    let said = false;
    /** 모델이 이미 한 말 뒤에 고정 문구를 이어 말한다. */
    const fixed = (line: string) => say(said ? `\n${line}` : line);
    let askedCard = false;
    /** 이번 차례에 모델이 말한 글과, 무엇을 바꾸거나 만든 도구가 있었는지. */
    let spokenText = '';
    let changed = false;
    /** 이미 읽은 말은 거두지 못하고 다시 시키면 늦어진다: 바꾼 것 없이 바꿨다고 했으면 바로잡는 말을 덧붙인다. */
    const correct = () => {
      if (!changed && claimsChange(spokenText, text)) fixed(CHANGE_MISSED_TEXT);
    };
    const open = await hasOpenPhoneCard(deps.db, userId);
    const untrueCard = (line: string) => claimsCard(line) || (!open && asksPress(line));
    for (let n = 1; n <= MAX_MODEL_CALLS; n += 1) {
      // 여기까지 온 차례에는 만든 카드가 없다(카드 도구가 말하면 차례가 끝난다).
      const cards = cardClaimGate((chunk) => {
        said ||= chunk.trim() !== '';
        spokenText += chunk;
        say(chunk);
      }, untrueCard);
      const gate = internalMarkGate(text, cards.push);
      const step = await streamAgentStep({ router, system, messages: history, tools, abortSignal: deadline, now: deps.now(), nowAfterSaid: true, ...(askedCard ? { nowNote: open ? CARD_MISSED_NOTE : NO_OPEN_CARD_NOTE } : {}), urgent: true, quiet: true }, gate.push);
      gate.end();
      cards.end();
      if (step.calls.length === 0 && (cards.claimed() || untrueCard(step.text))) {
        if (askedCard) return fixed(CARD_MISSED_TEXT);
        askedCard = true;
        console.warn(JSON.stringify({ level: 'warn', event: 'turn_card_claim_retry', callId, retries: 1 }));
        n -= 1;
        continue;
      }
      const calls = step.truncated ? [] : step.calls.filter((c) => Object.hasOwn(tools, c.name));
      if (calls.length === 0) {
        if (!said) say(step.calls.length > 0 ? REFUSED_TEXT : '');
        if (!dirty && !marks.tainted && step.calls.length === 0) input.clean?.();
        return correct();
      }
      dirty = true;
      // 도구는 말이 확정된 뒤에 실행한다.
      const messageId = await confirmedId(input);
      if (!messageId) return;

      if (calls.some((c) => c.name === STOP_CALL_TASK)) {
        const stopped = await stopCallTasks({ db, redis, computerQueue: deps.queues.computerQueue, now: deps.now }, { userId, callId, text, messageId });
        changed ||= stopped > 0;
        fixed(stopped > 0 ? STOPPED_TEXT : NOTHING_TO_STOP_TEXT);
      }
      const theirs = calls.filter((c) => feature.has(c.name));
      // 말은 `quote` 의 근거가 아니라서 `userText` 는 빈 글이다(명세 07 §7).
      const runTheirs = async (some: typeof theirs): Promise<ChatToolResult[]> => (some.length > 0 ? (await loadChatTools(features, { userId, messageId, userText: '', said: text, marks, call: true })).run(some) : []);
      // 읽는 도구는 먼저 돌린다: 작업에 넘길 때 그 결과를 함께 넘긴다.
      const read = await runTheirs(theirs.filter((c) => CALL_READ_TOOLS.includes(c.name)));
      const wanted = calls.filter((c) => CALL_TASK_TOOLS.includes(c.name));
      const blocked = contactRefusals(wanted, text, Object.hasOwn(tools, PHONE_CALL_TOOL));
      const toTask = blocked.length > 0 ? [] : wanted;
      if (toTask.length > 0) {
        const [m] = await db.select({ seq: messages.seq }).from(messages).where(and(eq(messages.id, messageId), notRewound)).limit(1);
        await handOff({ db, redis }, deps.queues.computerQueue, router, {
          userId,
          messageId,
          userText: text,
          fromCallId: callId,
          deadline,
          leadIn: '',
          replaced: false,
          apartFrom: state.open.map((w) => w.requestId),
          marks,
          messageSeq: m!.seq!,
          handoff: { provider, messages: [...history, ...step.responseMessages], calls: toTask, ...(read.length > 0 ? { doneResults: read.map((r) => ({ call: r.call, ok: r.ok, text: r.text })) } : {}), ...(appointments.length > 0 ? { appointments: appointments.map((a) => a.id) } : {}) },
        });
        fixed(STARTED_TEXT);
      }
      const results: ChatToolResult[] = [...read, ...(await runTheirs(theirs.filter((c) => !CALL_READ_TOOLS.includes(c.name)))), ...(await runScreenTools({ db, redis, userId, said: text }, calls.filter((c) => c.name === OPEN_SCREEN))), ...blocked];
      changed ||= toTask.length > 0 || results.some((r) => r.ok && r.call.name !== OPEN_SCREEN && r.call.name !== LOOK_UP && r.call.name !== SHOW_SCHEDULED && !CALL_READ_TOOLS.includes(r.call.name) && r.call.name !== SHOW_PHONE_NUMBER);
      // 연락처에서 찾은 것은 모델이 읽고 이어서 말하거나 건다. 그 뒤의 일에는 바깥 글의 표시를 단다.
      if (results.some((r) => r.call.name === FIND_PHONEBOOK)) Object.assign(marks, joinMarks(marks, await readNow(db)));
      const spoke = results.filter((r) => !CALL_READ_TOOLS.includes(r.call.name) && (r.noticed || r.endsTurn || r.ok));
      if (spoke.length > 0) fixed(spoke.findLast((r) => r.fallback)?.fallback ?? CARD_TEXT);
      const phone = spoke.find((r) => r.call.name === PHONE_CALL_TOOL);
      if (phone?.fallback) input.keepOnly?.(phone.fallback);
      if (calls.some((c) => c.name === HANG_UP)) {
        if (!said && toTask.length === 0 && results.length === 0) say(BYE_TEXT);
        correct();
        input.hangUp?.();
        return;
      }
      // 도구가 실패했으면 모델이 까닭을 보고 다시 말한다.
      if (toTask.length > 0 || results.length === 0 || spoke.length > 0) return correct();
      await rememberUrls(db, userId, results.map((r) => r.text), authoredBy([...history, ...step.responseMessages]));
      history = [...history, ...step.responseMessages, toolResultMessage(results)];
      if (n === MAX_MODEL_CALLS && !said && blocked[0]) say(blocked[0].fallback);
    }
    correct();
  }

  async function endIfExhausted(input: CallTurnInput, say: (chunk: string) => void, spoke: boolean): Promise<boolean> {
    if (await ensureUsage(deps.db, deps.redis, input.userId, deps.now(), input.usage)) return false;
    const [u] = await deps.db.select({ locale: users.locale }).from(users).where(eq(users.id, input.userId));
    const stop = await periodStopText(deps.db, input.userId, deps.now(), input.usage);
    say(`${spoke ? '\n' : ''}${localize(u?.locale ?? 'ko', stop ? `${stop}\n${USAGE_PERIOD_BYE_TEXT}` : USAGE_BYE_TEXT)}`);
    input.hangUp?.();
    return true;
  }

  async function locked(input: CallTurnInput, say: (chunk: string) => void): Promise<void> {
    const startedAt = deps.now().getTime();
    let told = false;
    while (!input.signal.aborted) {
      try {
        // 앱 안 통화의 차례는 사용량에서 깎는다(전화 대행의 모델은 통수로 센다).
        // 앞에서 이미 다 썼으면 모델을 부르지 않는다.
        if (await endIfExhausted(input, say, false)) return;
        let spoke = false;
        await billUsage(deps, input.userId, () => lock.run(input.userId, () => answer(input, (chunk) => ((spoke = true), say(chunk)))));
        if (!input.signal.aborted) await endIfExhausted(input, say, spoke);
        return;
      } catch (e) {
        if (!(e instanceof LockBusy)) throw e;
      }
      const waited = deps.now().getTime() - startedAt;
      if (waited >= LOCK_TIMING.giveUpMs) return say(`${told ? '\n' : ''}${GIVE_UP_TEXT}`);
      if (!told && waited >= LOCK_TIMING.noticeMs) {
        told = true;
        say(`${BUSY_TEXT}\n`);
      }
      await sleep(LOCK_TIMING.retryMs, input.signal);
    }
  }

  return async function* (input) {
    // 도구를 안 부른 답은 `confirmed` 를 읽지 않는다. 버려진 말의 거절이 새지 않게 여기서 받는다.
    input.confirmed.catch(() => {});
    const out = channel();
    // 잠금은 읽는 속도와 무관하게 모델 출력과 도구가 끝나면 놓는다.
    void locked(input, out.push).then(
      () => out.close(),
      (e) => {
        if (!input.signal.aborted) logErrorKind('call_turn_failed', { userId: input.userId, callId: input.callId }, e);
        out.close(e);
      },
    );
    yield* out.read();
  };
}
