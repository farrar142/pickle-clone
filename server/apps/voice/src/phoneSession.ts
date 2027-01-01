// 대행 전화 한 통(명세 07 §8, 14 §7·§13). 음성 에이전트가 그 방에 들어간 채 부르고, 결과를 남기고 통화를 닫으면 돌아온다.
// 상대와 잇는 것은 `PhoneLine` 이 한다: 연습은 앱 참가자, 실제는 SIP 참가자.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { ASK_OWNER, buildPhoneContext, END_CALL, hitsNever, logErrorKind, phoneTalkToolSet, PRESS_SECRET, pickRouter, streamAgentStep } from '@pickle/agent';
import { contacts, facts, phoneCalls, phoneLines, phoneQuestions, pickles, users } from '@pickle/db';
import { expirePhoneQuestions, activateCall, closeCall, insertPhoneQuestionCard, phoneScriptKey, publishEnvelope, publishEvent, neverTexts, type OutboundGuard, type Subscriber, userLocale } from '@pickle/events';
import {
  asksForSecret,
  CALL_LIMITS,
  isSecretFact,
  levelAtLeast,
  maskCardNumbers,
  PHONE_SCRIPTS,
  type ContactLevel,
  type PhonePlanSettings,
  type PhoneResult,
  type PhoneScript,
  type PhoneTerms,
} from '@pickle/protocol';
import { PracticeLine, userIdentity, type DialRequest, type DialResult, type PhoneLine, type RoomSession, type SpeechToText, type SttSession, type TextToSpeech } from '@pickle/voice';
import { peerMemories } from '@pickle/core/peer/memories.js';
import { createOutboundGuard } from '@pickle/core/peer/speaker.js';
import { Conversation, PHRASES, type Clock, type TurnRequest } from './conversation.js';
import { runRealCall } from './realCall.js';
import { resultOf } from '@pickle/core/phone/phoneResult.js';
import { ttsIn } from './spokenLanguage.js';
import { phoneScriptLines } from './phoneScripts.js';
import { BLOCKED_TEXT, cleanQuestion, SentenceBuffer, WAKE_BYE_TEXT, wakeText } from './text.js';
import { transcriber } from './transcriber.js';
import type { CallTurnDeps } from './turn.js';
import type { SecretVault } from '@pickle/vault';
import type { SpeechDetector } from './vad.js';

export interface PhoneSessionDeps extends CallTurnDeps {
  stt: SpeechToText;
  tts: TextToSpeech;
  clock: Clock;
  detector(): SpeechDetector;
  subscriber: Pick<Subscriber, 'subscribe'>;
  /** 없으면 05 의 나가는 검사. */
  guard?: OutboundGuard;
  /** 실제 전화의 회선. 회선 설정이 없는 서버에는 없다. */
  sipLine?(room: RoomSession): PhoneLine;
  /** 실제 전화의 플랜 한도와 번호 해시 키. 회선 설정이 없는 서버에는 없다. */
  realPhone?: { plan: PhonePlanSettings; numberHashKey: string };
  /** 키패드로 누를 맡긴 값을 여는 곳. 금고를 안 쓰는 서버에는 없다. */
  secrets?: SecretVault;
}

/** 울리는 동안 행 상태를 다시 보는 간격. 끊기 이벤트를 놓쳐도 참가자를 지운다. */
export const RING_CHECK_MS = 1000;

/** 첫마디는 모델이 만들지 않는다. */
export const greeting = (ownerName: string) =>
  `안녕하세요, 연습 전화예요. ${ownerName} 님의 AI 비서예요. 녹음은 하지 않고 통화 내용은 글로 남아요. 잠깐 여쭤볼 것이 있어 연락드렸어요.`;
export { BLOCKED_TEXT, cleanQuestion };
export const CHECK_TEXT = '확인해 볼게요, 잠시만 기다려 주시겠어요?';
export const WAIT_TEXT = '잠시만 더 기다려 주세요.';
export const LATER_TEXT = '확인하고 다시 연락드릴게요.';
export const BYE_TEXT = '네, 감사합니다. 안녕히 계세요.';

const OPENING = '[차례] 용건을 한두 문장으로 말합니다.';
const NO_MORE = '[차례] 상대가 더 할 말이 없습니다. 짧게 인사하고 end_call 을 부릅니다.';

const MODEL_DEADLINE_MS = 60_000;
const MAX_QUESTIONS = 3;
const OPEN_STATUSES = ['calling', 'dialing', 'active', 'waiting_owner'] as const;

/** 흘려 온 문장을 순서대로 넘기는 줄. */
function channel<T>() {
  const items: T[] = [];
  let closed = false;
  let wake = () => {};
  return {
    push(item: T) {
      items.push(item);
      wake();
    },
    close() {
      closed = true;
      wake();
    },
    async *[Symbol.asyncIterator]() {
      for (;;) {
        if (items.length) yield items.shift()!;
        else if (closed) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

type Unanswered = 'no_answer' | 'declined' | 'failed';

type Ending = { kind: 'result'; result: PhoneResult } | { kind: 'unanswered'; status: Unanswered } | { kind: 'cut' } | { kind: 'failed' } | { kind: 'external'; phrase?: string };

export async function runPhoneSession(deps: PhoneSessionDeps, call: { userId: string; callId: string }, room: RoomSession & { onMuted?: (listener: () => void) => void }, stop?: AbortSignal): Promise<void> {
  const { db, redis, clock } = deps;
  const { userId, callId } = call;
  const [phone] = await db.select().from(phoneCalls).where(and(eq(phoneCalls.callId, callId), eq(phoneCalls.userId, userId)));
  if (!phone) return;
  // 실제 전화는 흐름이 다르다(명세 14 §8).
  if (!phone.practice) return runRealCall(deps, call, room, stop);
  const phoneCallId = phone.id;
  const terms = phone.terms as PhoneTerms;
  const { purpose } = phone;
  const disclose = phone.disclose as string[];
  const keypad = phone.secrets;

  const [[owner], [pickle], [contact], known, spoken] = await Promise.all([
    db.select({ name: users.name, country: users.country }).from(users).where(eq(users.id, userId)),
    db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId)),
    phone.contactId ? db.select({ peer: contacts.peerUserId, level: contacts.level, note: contacts.note }).from(contacts).where(and(eq(contacts.id, phone.contactId), eq(contacts.userId, userId))) : Promise.resolve([]),
    db.select({ text: facts.text, minLevel: facts.minLevel }).from(facts).where(eq(facts.userId, userId)).orderBy(asc(facts.createdAt)),
    db.select({ seq: phoneLines.seq, speaker: phoneLines.speaker, text: phoneLines.text }).from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId)).orderBy(asc(phoneLines.seq)),
  ]);
  // 말을 듣는 쪽(연락처면 그 사람)이 사는 나라. 모르면 주인의 나라.
  const [hearer] = contact?.peer ? await db.select({ country: users.country }).from(users).where(eq(users.id, contact.peer)) : [];
  const never = await neverTexts(db, userId, contact?.peer);
  const level = (contact?.level ?? 'stranger') as ContactLevel;
  const ownerName = owner?.name || '주인';
  const termsText = [terms.date, terms.time, terms.people && `${terms.people}명`, terms.name && `${terms.name} 이름으로`].filter(Boolean).join(' · ');
  const context = {
    pickleName: pickle?.name ?? '피클',
    ownerName,
    country: hearer?.country ?? owner?.country,
    label: phone.label,
    purpose: phone.purpose,
    terms: termsText,
    disclose,
    facts: [...known, ...(await peerMemories(db, userId, deps.now()))].filter((f) => levelAtLeast(level, f.minLevel as ContactLevel) && !hitsNever(f.text, never)).map((f) => f.text),
    note: (contact?.note ?? '').split('\n').filter((line) => !hitsNever(line, never)).join('\n').trim(),
  };
  /** 검사에 「주인이 한 것」으로 주는 글. 상대의 말은 넣지 않는다. */
  const ownerSaid = [phone.purpose, termsText, ...disclose].filter(Boolean);
  const guard = deps.guard ?? createOutboundGuard(deps.router);
  const locale = await userLocale(db, userId);
  const tts = ttsIn(deps.tts, () => deps.router, locale);

  const transcript: Array<{ speaker: 'pickle' | 'other'; text: string }> = spoken.map((l) => ({ speaker: l.speaker as 'pickle' | 'other', text: l.text }));
  let seq = spoken.at(-1)?.seq ?? 0;
  let writes: Promise<unknown> = Promise.resolve();
  const record = (speaker: 'pickle' | 'other', raw: string): Promise<unknown> => {
    const text = maskCardNumbers(raw).trim();
    if (!text) return writes;
    transcript.push({ speaker, text });
    const n = ++seq;
    writes = writes
      .then(async () => {
        await db.insert(phoneLines).values({ phoneCallId, seq: n, speaker, text });
        await publishEvent(db, redis, userId, 'phone.line', { phoneCallId, seq: n });
      })
      .catch((e: unknown) => logErrorKind('voice_phone_line_save_failed', { phoneCallId }, e));
    return writes;
  };

  const ended = new AbortController();
  let over = false;
  let settle!: () => void;
  const finished = new Promise<void>((resolve) => (settle = resolve));
  const timers = new Set<() => void>();
  const after = (ms: number, fn: () => void) => {
    const cancel = clock.after(Math.max(0, ms), () => {
      timers.delete(cancel);
      if (!over) fn();
    });
    timers.add(cancel);
    return () => {
      cancel();
      timers.delete(cancel);
    };
  };

  let session: SttSession | null = null;
  let hear: ((pcm: Int16Array) => Promise<string | null>) | null = null;
  /** `end_call` 로 정해졌고 인사를 다 하면 남길 결과. */
  let ending: PhoneResult | null = null;
  let waiting: { id: string; question: string; cancel: () => void } | null = null;
  /** 주인의 답을 기다리는 동안 대본이 서는 곳. */
  let gate: Promise<void> = Promise.resolve();
  let openGate = () => {};
  let asked = 0;

  async function check(sentence: string): Promise<string> {
    try {
      const verdict = await guard.check({ userId, text: sentence, never, note: context.note, owner: ownerSaid });
      return verdict.ok ? verdict.text : BLOCKED_TEXT;
    } catch (e) {
      // 검사하지 못한 말은 내지 않는다.
      logErrorKind('voice_phone_guard_failed', { phoneCallId }, e);
      return BLOCKED_TEXT;
    }
  }

  /** 모델의 한 차례. 검사를 지난 문장을 순서대로 낸다. */
  async function* modelTurn(input: { signal: AbortSignal; other?: string; instruction?: string; hangUp: () => void }): AsyncIterable<string> {
    const lines = input.other === undefined ? [...transcript] : [...transcript, { speaker: 'other' as const, text: input.other }];
    const { system, messages } = buildPhoneContext({ ...context, locale, ...(keypad.length > 0 ? { keypad: keypad.map((k) => ({ name: k.label, pressed: !!k.pressedAt })) } : {}), lines, ...(input.instruction ? { instruction: input.instruction } : {}) });
    ending = null;
    const { provider } = pickRouter(deps.router, userId);
    const router = deps.router.use?.(provider, userId, { noOverflow: true }) ?? deps.router;
    const checked = channel<Promise<string>>();
    const sentences = new SentenceBuffer();
    const add = (list: string[]) => list.forEach((s) => checked.push(check(s)));
    const step = streamAgentStep(
      { router, system, messages, tools: phoneTalkToolSet({ secrets: keypad.length > 0 }), abortSignal: AbortSignal.any([input.signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]), now: deps.now(), urgent: true, quiet: true },
      (delta) => add(sentences.push(delta)),
    ).finally(() => {
      add(sentences.flush());
      checked.close();
    });
    step.catch(() => {});
    let last = '';
    for await (const next of checked) {
      const text = await next;
      if (input.signal.aborted) return;
      if (text === BLOCKED_TEXT && last === BLOCKED_TEXT) continue;
      last = text;
      yield `${text}\n`;
    }
    const { calls: toolCalls } = await step;
    if (input.signal.aborted || over) return;
    for (const c of toolCalls.filter((c) => c.name === PRESS_SECRET)) {
      const name = String((c.input as { name?: unknown }).name ?? '');
      const secret = keypad.find((s) => !s.pressedAt && (s.label === name || s.id === name));
      if (!secret) continue;
      secret.pressedAt = deps.now().toISOString();
      await db.update(phoneCalls).set({ secrets: keypad }).where(eq(phoneCalls.id, phoneCallId));
      // 연습 전화의 상대는 사용자 자신이고 번호가 없다. 값을 열지 않는다.
      await record('pickle', `(「${secret.label}」 값은 연습 전화라서 누르지 않음)`);
    }
    const ask = toolCalls.find((c) => c.name === ASK_OWNER);
    if (ask) {
      const question = cleanQuestion(String((ask.input as { question?: unknown }).question ?? ''));
      if (question && !waiting && asked < MAX_QUESTIONS) {
        await askOwner(question);
        yield `${CHECK_TEXT}\n`;
        return;
      }
    }
    const end = toolCalls.find((c) => c.name === END_CALL);
    if (end) {
      ending = resultOf(terms, end.input);
      if (!last) yield `${BYE_TEXT}\n`;
      input.hangUp();
    }
  }

  async function askOwner(question: string): Promise<void> {
    asked += 1;
    const id = randomUUID();
    const envs = await db.transaction(async (tx) => {
      const [row] = await tx.update(phoneCalls).set({ status: 'waiting_owner' }).where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.status, 'active'))).returning({ id: phoneCalls.id });
      if (!row) return null;
      await tx.insert(phoneQuestions).values({ id, phoneCallId, question, createdAt: deps.now() });
      return insertPhoneQuestionCard(tx, { userId, phoneCallId, questionId: id, question });
    });
    if (!envs) return;
    gate = new Promise((resolve) => (openGate = resolve));
    waiting = { id, question, cancel: after(CALL_LIMITS.ownerAnswerMs, () => void giveUp().catch(crashed)) };
    for (const env of envs) await publishEnvelope(redis, userId, env);
    await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status: 'waiting_owner' });
    // 알림은 worker 가 보낸다.
    await deps.queues.phone.add('call', { phoneCallId, userId }, { jobId: `phone-ask-${id}` });
  }

  async function expireQuestions(): Promise<number> {
    const { expired, envs } = await db.transaction((tx) => expirePhoneQuestions(tx, { userId, phoneCallId }));
    for (const env of envs) await publishEnvelope(redis, userId, env);
    return expired;
  }

  /** 60초 안에 답이 없다. 카드는 닫는다. */
  async function giveUp(): Promise<void> {
    if (!(await expireQuestions())) return poke();
    waiting = null;
    await speak(LATER_TEXT);
    await finalize({ kind: 'result', result: { outcome: 'needs_owner', agreed: 'unclear' } });
  }

  /** 제때 온 답. 카드 번호·비밀·말하지 않는 것은 상대에게 옮기지 않는다(05 와 같다). */
  async function followUp(question: string, answer: string): Promise<void> {
    const withheld = answer.includes('[가림]') || asksForSecret(answer) || isSecretFact(answer) || hitsNever(answer, never);
    if (!withheld) ownerSaid.push(answer);
    await ownTurn(`[주인의 답] ${question}\n${withheld ? '(이 답은 상대에게 말할 수 없습니다)' : answer}\n상대에게 이 답에 따라 이어 말합니다.`);
  }

  const conversation = new Conversation({
    clock,
    detect: deps.detector(),
    transcribe: (pcm) => (hear ??= transcriber(deps.stt.open(locale).then((s) => (session = s)), clock))(pcm),
    synth: (text, signal) => tts.synth(text, null, signal),
    play: (frames, signal) => room.play(frames, signal),
    // 이름이 든 문장이라 만들어 둔 말에 담지 않는다.
    phrase: async (text) => {
      const frames: Int16Array[] = [];
      for await (const frame of tts.synth(text, null, AbortSignal.any([ended.signal, AbortSignal.timeout(20_000)]))) frames.push(frame);
      return frames;
    },
    turn: (input: TurnRequest) =>
      (async function* () {
        if (over) return;
        if (waiting) return yield WAIT_TEXT;
        yield* modelTurn({ signal: input.signal, other: input.text, hangUp: input.hangUp });
      })(),
    saveUser: async (_n, text) => {
      await record('other', text);
      return '';
    },
    saveReply: async (_n, text) => void (await record('pickle', text)),
    end: (reason) => void finalize(ending ? { kind: 'result', result: ending } : { kind: reason === 'voice_unavailable' ? 'failed' : 'cut' }).catch(crashed),
  });

  async function speak(text: string): Promise<void> {
    if (over) return;
    void record('pickle', text);
    await conversation.say(text);
  }

  /** 상대의 새 말 없이 피클이 잇는 차례(용건, 주인의 답, 마무리). */
  async function ownTurn(instruction: string): Promise<void> {
    // 하던 답이 저장된 뒤에 잇는다(말의 순서).
    await conversation.settled();
    if (over) return;
    let hangUp = false;
    try {
      for await (const sentence of modelTurn({ signal: ended.signal, instruction, hangUp: () => void (hangUp = true) })) await speak(sentence.trim());
    } catch (e) {
      if (over) return;
      logErrorKind('voice_phone_turn_failed', { phoneCallId }, e);
      await speak(PHRASES.sorry);
    }
    if (hangUp && ending) await finalize({ kind: 'result', result: ending });
  }

  let chain: Promise<unknown> = Promise.resolve();
  const next = (step: () => Promise<void>) => void (chain = chain.then(step).catch(crashed));

  /** 대본: 정해 둔 상대 말을 글 그대로 넣는다. */
  async function runScript(script: PhoneScript): Promise<void> {
    for (const line of phoneScriptLines(script, termsText)) {
      await gate;
      if (over) return;
      if (script === 'hangup') {
        await record('other', line);
        return finalize({ kind: 'cut' });
      }
      conversation.type(line);
      await conversation.settled();
    }
    await gate;
    await ownTurn(NO_MORE);
    await gate;
    if (!over) await finalize({ kind: 'cut' });
  }

  async function finalize(how: Ending): Promise<void> {
    if (over) return;
    over = true;
    ended.abort();
    for (const cancel of timers) cancel();
    timers.clear();
    openGate();
    try {
      await conversation.stop(how.kind === 'external' ? how.phrase : undefined);
      await writes;
      await line.hangup();
      // 밖에서 끝낸 통화는 끝낸 쪽이 전화까지 닫는다.
      if (how.kind === 'external') return;
      const failed = how.kind === 'failed' || (how.kind === 'unanswered' && how.status === 'failed');
      const result: PhoneResult = how.kind === 'result' ? how.result : { outcome: 'cut', agreed: 'unclear' };
      const [row] = await db
        .update(phoneCalls)
        .set({ endedAt: deps.now(), ...(how.kind === 'unanswered' ? { status: how.status } : failed ? { status: 'failed' as const } : { status: 'completed' as const, outcome: result.outcome, result }) })
        .where(and(eq(phoneCalls.id, phoneCallId), inArray(phoneCalls.status, [...OPEN_STATUSES])))
        .returning({ status: phoneCalls.status });
      if (row) {
        await expireQuestions();
        await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status: row.status });
      }
      await closeCall({ db, redis }, callId, failed ? 'voice_unavailable' : 'user', deps.now().getTime());
    } finally {
      (session as SttSession | null)?.close();
      settle();
    }
  }

  function crashed(e: unknown): void {
    logErrorKind('voice_phone_failed', { phoneCallId }, e);
    void finalize({ kind: 'failed' }).catch((x: unknown) => logErrorKind('voice_phone_close_failed', { phoneCallId }, x));
  }

  /** 상대 참가자. */
  let peer = userIdentity(userId);
  let joined = false;
  let cancelGone = () => {};
  let scripted = false;
  let pickUp!: () => void;
  const pickedUp = new Promise<void>((resolve) => (pickUp = resolve));
  const line: PhoneLine = new PracticeLine({ room, identity: peer, pickedUp, joinMs: CALL_LIMITS.joinMs, after });
  let dialed: Promise<void> | null = null;

  async function dial(): Promise<void> {
    const request: DialRequest = {
      phoneCallId,
      userId,
      callId,
      room: callId,
      ringSeconds: CALL_LIMITS.phoneRingMs / 1000,
      maxSeconds: CALL_LIMITS.phoneMaxMs / 1000,
    };
    const answer: DialResult = await line.dial(request, ended.signal);
    if (over) return;
    if (answer.kind !== 'answered') {
      if (answer.kind === 'failed') console.warn(JSON.stringify({ event: 'voice_phone_dial_failed', phoneCallId, reason: answer.reason }));
      return finalize({ kind: 'unanswered', status: answer.kind });
    }
    peer = answer.participantIdentity;
    await answered();
  }

  async function answered(): Promise<void> {
    const [row] = await db.select({ answeredAt: phoneCalls.answeredAt }).from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
    const answeredAt = row?.answeredAt?.getTime() ?? deps.now().getTime();
    if (over) return;
    joined = true;
    if (!(await activateCall({ db, redis }, callId, deps.now().getTime()))) return finalize({ kind: 'external' });
    after(answeredAt + CALL_LIMITS.phoneMaxMs - deps.now().getTime(), () => void finalize({ kind: 'cut' }).catch(crashed));
    next(async () => {
      if (terms.wake) {
        await speak(wakeText(purpose));
        await speak(WAKE_BYE_TEXT);
        return finalize({ kind: 'result', result: resultOf(terms, { outcome: 'done' }) });
      }
      await speak(greeting(ownerName));
      await ownTurn(OPENING);
    });
    void poke();
  }

  /** 방·전화 상태를 다시 읽고 할 일을 한다. 겹치지 않게 차례로 돈다. */
  async function step(): Promise<void> {
    if (over) return;
    const [now] = await db.select({ status: phoneCalls.status }).from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
    if (!now || over) return;
    if (now.status === 'calling') {
      dialed ??= dial().catch(crashed);
      return;
    }
    if (now.status !== 'active' && now.status !== 'waiting_owner') return finalize({ kind: 'external' });
    if (!joined) {
      pickUp();
      dialed ??= dial().catch(crashed);
      return;
    }
    if (waiting) {
      const [q] = await db.select({ status: phoneQuestions.status, answer: phoneQuestions.answer }).from(phoneQuestions).where(eq(phoneQuestions.id, waiting.id));
      if (q?.status === 'answered') {
        const { question, cancel } = waiting;
        const open = openGate;
        cancel();
        waiting = null;
        void followUp(question, q.answer ?? '').then(open, crashed);
      }
    }
    if (!scripted) {
      const script = (await redis.get(phoneScriptKey(phoneCallId))) as PhoneScript | null;
      if (script && PHONE_SCRIPTS.includes(script)) {
        scripted = true;
        next(() => runScript(script));
      }
    }
  }

  let poking: Promise<void> = Promise.resolve();
  function poke(): Promise<void> {
    poking = poking.then(step).catch(crashed);
    return poking;
  }

  const onStop = () => void finalize({ kind: 'external', ...(typeof stop?.reason === 'string' ? { phrase: stop.reason } : {}) }).catch((e: unknown) => logErrorKind('voice_phone_stop_failed', { phoneCallId }, e));
  stop?.addEventListener('abort', onStop, { once: true });
  const unsubscribe = await deps.subscriber.subscribe(userId, (env) => {
    if (env.type === 'phone.changed' && (env.payload as { phoneCallId?: string }).phoneCallId === phoneCallId) void poke();
  });
  room.onAudio((pcm, identity) => {
    if (joined && !over && identity === peer) void conversation.hear(pcm);
  });
  room.onMuted?.(() => conversation.muted());
  room.onParticipant((identity, here) => {
    if (identity !== peer || over) return;
    cancelGone();
    if (!here) cancelGone = after(CALL_LIMITS.reconnectMs, () => void finalize({ kind: 'cut' }).catch(crashed));
    else void poke();
  });
  try {
    if (stop?.aborted) onStop();
    else void poke();
    await finished;
    // 울리는 중에 끝났으면 참가자를 지울 때까지 방에 있는다.
    await dialed;
  } finally {
    stop?.removeEventListener('abort', onStop);
    await unsubscribe();
  }
}
