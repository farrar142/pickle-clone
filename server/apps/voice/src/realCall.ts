// 실제 전화 한 통(명세 14 §7·§8·§10.1). 음성 에이전트가 그 방에 들어간 채 부르고, 결과를 남기고 통화를 닫으면 돌아온다.
// 흐름은 위에서 아래로 읽는다: 걸기 → 첫 말 → 첫 문장 → 용건 → 주고받기 → 끝. 상대에게 내는 말은 모두 `speak`·`sayModel` 을 거친다.
import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  buildRealPhoneContext,
  classifyPhoneEnding,
  classifyPhoneContact, classifyPhoneRefusal, type PhoneContact,
  classifyPhoneReply,
  classifyPhoneSameQuestion,
  CONFIRM_BACK,
  END_CALL,
  ASK_OWNER,
  LINE_KIND,
  logErrorKind,
  pickRouter,
  realPhoneToolSet,
  SAY,
  SEND_DTMF,
  PRESS_SECRET,
  streamAgentStep,
  type AgentStep,
  hitsNever,
} from '@pickle/agent';
import { contacts, type DbExecutor, phoneBlocks, phoneCalls, phoneLines, phoneQuestions, phoneUsage, pickles, users } from '@pickle/db';
import { type Envelope,
  activateCall,
  blockPhoneNumber,
  closeCall,
  closePhoneAnswerWindow,
  insertPhoneQuestionCard,
  insertPhoneRedial,
  patchPhoneQuestionCard,
  phoneAnswerOwnWords,
  postMessage,
  phoneAnsweringKey,
  markPhoneDialed,
  phoneNumberHash,
  publishEnvelope,
  publishEvent,
  readMyPhoneNumber,
  settlePhoneUsage,
  neverTexts, userLocale } from '@pickle/events';
import { SHARE_NUMBER_LABEL, NUMBER_ASKED_TEXT, isBookingKind,
  asksForSecret,
  isSecretFact,
  maskCardNumbers,
  maskNumberLike,
  REAL_PHONE_LIMITS,
  formatPhoneNumber,
  type PhoneResult,
  type PhoneTerms,
  termsOn, sttLanguage, type Locale } from '@pickle/protocol';
import { SipLine, type DialResult, type PhoneLine, type RoomSession, type SttSession } from '@pickle/voice';
import { createOutboundGuard } from '@pickle/core/peer/speaker.js';
import { openAnywhere } from '@pickle/core/purchase/vaultAnywhere.js';
import { maskPressed } from './maskPressed.js';
import { Ear, type Utterance } from './realEar.js';
import { callbackWords, asksForNumber, mentionsContact,
  ARS_MENU_MAX,
  asksToWait,
  asksWho,
  canConfirm,
  canPress,
  cardOpening,
  offersCardTime,
  isLeadIn,
  isVague,
  isClearYes,
  isAgreeing,
  cardValues,
  cardAnswer,
  Confirmation,
  defersAnswer,
  endOutcome,
  fixWeekdays,
  koreaDate,
  hasAnnounceMarker,
  hasMenuMarker,
  asksOtherTime,
  asksOtherTimeOnly,
  refusesOnly,
  asksQuestion,
  isAside,
  isBackchannel,
  isCourtesy,
  isHello,
  isTransfer,
  mergeProposed,
  parseValues,
  readBackText,
  REAL_TIMING,
  realResult,
  spokenTerms,
  spokenWhen,
  type ConfirmValues,
  isCheckAck,
  mayCarryAnswer,
  offersAgree,
  acceptsCancel,
} from '@pickle/core/phone/realRules.js';
import type { PhoneSessionDeps } from './phoneSession.js';
import { callWords, ttsIn, UNSPOKEN } from './spokenLanguage.js';
import { BLOCKED_TEXT, cleanQuestion, heardPart, SaySentences, SentenceBuffer, WAKE_BYE_TEXT, WAKE_OFF_TEXT, wakeText } from './text.js';
import { bufferedSound, hasSwitched } from './tts.js';
import { END_SILENCE_MS } from './vad.js';
import { answerHeard } from '@pickle/core/phone/realPhoneResult.js';
import { transcriber } from './transcriber.js';
import { callTimers } from './callTimers.js';

/** 실제 전화의 첫 문장(명세 14 §8.2). */
export const realGreeting = (ownerName: string) => `안녕하세요, ${ownerName} 님 대신 전화드린 AI 비서예요. 통화 내용은 글로 남아요.`;
export const HELLO_CHECK_TEXT = '여보세요?';
/** 상대의 말이 무엇인지 모델이 정하지 못했을 때 되묻는 말(명세 14 §8.2). */
export const SAY_AGAIN_TEXT = '죄송해요, 잘 못 들었어요. 다시 한번 말씀해 주시겠어요?';
/** 들었는데 모델이 말을 못 만든 차례에 잇는 말. 동의·확정으로 들리지 않아야 한다. */
export const GO_ON_TEXT = '듣고 있으니 이어서 말씀해 주세요.';
export const HOLD_TEXT = '기다릴게요.';
export const TIME_UP_TEXT = '통화 시간이 다 돼서 이만 끊을게요. 감사합니다.';
export const REAL_CHECK_TEXT = '확인해 볼게요, 잠시만 기다려 주시겠어요?';
export const REAL_WAIT_TEXT = '잠시만 더 기다려 주세요.';
export const REAL_LATER_TEXT = '확인하고 다시 전화드릴게요.';
/** 예약류를 확인하지 못한 채 끊을 때 [REAL_LATER_TEXT] 에 붙는다. */
export const NO_BOOKING_YET_TEXT = '다시 전화드리기 전에는 예약을 잡지 말아 주세요.';
export const QUESTION_LIMIT_TEXT = '그건 지금 답하기 어려워요.';
export const REFUSED_TEXT = '알겠습니다. 다시 전화드리지 않을게요. 죄송합니다.';
export const IDENTITY_TEXT = '본인이 직접 연락드리도록 전할게요. 감사합니다.';
export const SORRY_TEXT = '죄송합니다, 이만 끊을게요.';
export const REAL_BYE_TEXT = '감사합니다. 안녕히 계세요.';
/** 내 번호를 끈 예약이 확정되면 끝인사 전에 말한다. */
export const NO_CONTACT_TEXT = '지금 전화드린 이 번호는 전화와 문자를 받지 못해요.';
export const OTHER_TIME_TEXT = '혹시 가능한 다른 날짜나 시간이 있을까요?';
export const whoText = (ownerName: string) => `${ownerName} 님 대신 전화드린 AI 비서예요.`;
const REDIAL_NUMBER_WARNING = `${NUMBER_ASKED_TEXT}. 「${SHARE_NUMBER_LABEL}」를 켜고 걸어 주세요.`;
const REDIAL_CALLBACK_WARNING = '상대가 다시 연락해 달라고 했어요.';
/** 카드의 답이 이 글이면 상대의 제안을 병합한 값이 조건이 된다(명세 14 §8.5). */
export const AGREE_ANSWER = '그렇게 해요';
const UNDELIVERED_TEXT = '상대에게 전하지 못했어요';
/** 시한 직전에 들어온 답의 검사를 기다리는 시간. */
const ANSWER_GRACE_MS = 10_000;

const OPENING = '[차례] 용건과 첫 물음을 한두 문장으로 말합니다.';
const ANSWER_AND_OPEN = '[차례] 상대의 말에 답하면서 용건을 말합니다.';
const LINE_CHECK = '[차례] 지금 들린 말이 무엇인지 line_kind 를 부릅니다. ars 면 같은 차례에 눌러야 할 번호를 send_dtmf 로(맡긴 값을 누르라는 말이면 press_secret 으로) 누르고, 넘길 수 없으면 end_call 을 부릅니다. 판단이 서지 않으면 line_kind 를 부르지 않습니다. 말은 하지 않습니다.';
const PRESS_NOW = '[차례] 자동 안내입니다. 말하지 않고 용건에 맞는 번호를 지금 send_dtmf 로 누릅니다. 맞는 번호가 없으면 직원 연결 번호를 누르고, 넘길 수 없으면 end_call(ars_failed) 을 부릅니다.';
const SAY_ONLY = '방금 낸 글은 상대에게 들려줄 수 없습니다. 상대에게 직접 하는 말만 say 에 적고, 판단은 적지 않습니다.';
const OUT_OF_TERMS = '[차례] 그 값은 확정해도 되는 조건 밖입니다. 확정하지 말고 ask_owner 를 부르거나 조건 안의 값을 상대에게 다시 말합니다.';
const ASK_DIFFERENTLY = '[차례] 상대가 짧게만 답했습니다. 물은 것의 답으로 충분하면 end_call 을 부릅니다. 아니면 앞 문장을 되풀이하지 말고 말을 바꿔 한 번만 더 묻습니다.';
const LAST_ASK = '[차례] 더 묻지 않습니다. 들은 것으로 end_call 을 부르고, 답을 못 들었으면 outcome 을 not_done 으로 합니다.';
const ASK_REPHRASED_TEXT = '방금 여쭌 것, 한 번만 더 알려 주실 수 있을까요?';
const CANCEL_REPHRASED_TEXT = '취소가 되는 건지 한 번만 더 여쭤봐도 될까요?';
/** 정해진 말로도 잇지 못해 끝낼 때의 결과. */
const GIVEN_UP = { outcome: 'not_done', agreed: 'unclear' };
/** 묻는 전화·취소에서 우리가 묻는 차례의 상한. */
const QUESTION_TURNS_MAX = 4;

const MODEL_DEADLINE_MS = 60_000;
const MAX_QUESTIONS = 3;
/** 못 알아들어 되묻는 말. 주인에게 옮겨 물을 것이 없다. */
const NOT_HEARD = /여보세요|뭐라(고|구)|다시 (한 ?번 )?(말|얘기)|안 ?들(려|리)|^(네|예)\?$/;
/** 피클에게 시키는 말(「물어봐 주세요」). 상대에게 그대로 말하지 않는다. */
const ORDERS = /(물어|말해|전해|알려|확인해|해) ?(줘|주세요|봐|줄래)/;
const RING_CHECK_MS = 1000;
const PREPARE_TIMEOUT_MS = 20_000;
/** 사람인지 정하지 못한 말이 이만큼이면 용건 없이 끊는다. */
const UNKNOWN_MAX = 2;
/** 한 통에 같은 조건을 되읽는 횟수와 같은 문장을 말하는 횟수. */
const READ_BACK_MAX = 2;
const SAME_LINE_MAX = 3;

/** 통화가 끝나 흐름을 멈춘다. */
class Over extends Error {}
/** 상대가 먼저 끊었다. */
class Gone extends Error {}

type Ending =
  | { kind: 'result'; result: PhoneResult }
  | { kind: 'unanswered'; result: Exclude<DialResult, { kind: 'answered' }> }
  | { kind: 'cut' }
  | { kind: 'failed' }
  /** 밖에서 닫았다. 전화 행은 닫은 쪽이 맡는다. */
  | { kind: 'external'; phrase?: string };

type PlayMode = 'greeting' | 'normal' | 'readback' | 'solid';
type Calls = AgentStep['calls'];
const callOf = (calls: Calls, name: string) => calls.find((c) => c.name === name);
const inputOf = (calls: Calls, name: string) => (callOf(calls, name)?.input ?? {}) as Record<string, unknown>;

export async function runRealCall(deps: PhoneSessionDeps, call: { userId: string; callId: string }, room: RoomSession, stop?: AbortSignal): Promise<void> {
  const { db, redis, clock } = deps;
  const { userId, callId } = call;
  const [phone] = await db.select().from(phoneCalls).where(and(eq(phoneCalls.callId, callId), eq(phoneCalls.userId, userId)));
  if (!phone) return;
  const phoneCallId = phone.id;
  const kind = phone.kind ?? 'ask';
  const existing = phone.existing;
  const disclose = phone.disclose as string[];
  const keypad = phone.secrets;
  /** 이 통화에서 누른 값. 받아 적은 글에서 가리려고 메모리에만 둔다. */
  const pressedValues: string[] = [];
  let terms = phone.terms as PhoneTerms;

  const [contact] = phone.contactId ? await db.select({ peer: contacts.peerUserId, note: contacts.note }).from(contacts).where(and(eq(contacts.id, phone.contactId), eq(contacts.userId, userId))) : [];
  const [[owner], [pickle], never, spoken, [usage]] = await Promise.all([
    db.select({ name: users.name, timezone: users.timezone, country: users.country }).from(users).where(eq(users.id, userId)),
    db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId)),
    // 그 연락처에게 거는 전화면 그 사람에게만 말하지 않는 것도 든다.
    neverTexts(db, userId, contact?.peer),
    db.select({ seq: phoneLines.seq, speaker: phoneLines.speaker, text: phoneLines.text }).from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId)).orderBy(asc(phoneLines.seq)),
    db.select({ reserved: phoneUsage.reservedMinutes }).from(phoneUsage).where(eq(phoneUsage.callId, callId)),
  ]);
  const ownerName = owner?.name || '사용자';
  const saved = phone.shareNumber && deps.realPhone ? await readMyPhoneNumber(db, { userId, secret: deps.realPhone.numberHashKey }) : null;
  // 승인 때 본 번호가 아니면 말하지 않는다.
  const myNumber = saved && (!phone.sharedNumberHash || phoneNumberHash(saved, deps.realPhone!.numberHashKey) === phone.sharedNumberHash) ? saved : null;
  const withheldNumber = !phone.shareNumber && deps.realPhone ? await readMyPhoneNumber(db, { userId, secret: deps.realPhone.numberHashKey }) : null;
  const reservedMinutes = usage?.reserved ?? REAL_PHONE_LIMITS.maxMinutes;
  const todayDate = koreaDate(deps.now());
  // 해가 없으면 모델이 날짜의 해를 지어낸다.
  const today = `${todayDate.slice(0, 4)}년 ${spokenWhen(todayDate)}`;
  const existingText = existing ? [spokenWhen(existing.date, existing.time), existing.name && `${existing.name} 이름`].filter(Boolean).join(', ') : '';
  /** 검사에 「주인이 한 것」으로 주는 글. 상대의 말은 넣지 않는다. */
  const ownerSaid = [phone.purpose, spokenTerms(terms), existingText, ...disclose, myNumber ?? ''].filter(Boolean);
  const guard = deps.guard ?? createOutboundGuard(deps.router);
  const ownerLocale = await userLocale(db, userId);
  // 통화 언어는 상대의 말이다: 거는 번호의 나라말(국내 번호라 한국어), 사용자가 고른 말, 본인 전화는 사용자의 말(명세 21 §16.8).
  const locale: Locale = terms.wake ? ownerLocale : (terms.language ?? 'ko');
  const router = () => {
    const { provider } = pickRouter(deps.router, userId);
    return deps.router.use?.(provider, userId, { noOverflow: true }) ?? deps.router;
  };
  const { forOwner, forThem } = callWords(router, locale, ownerLocale);
  const tts = ttsIn(deps.tts, router, locale, async (said, from) => {
    // 옮긴 글도 상대에게 보내기 전에 검사한다.
    if (fixed.has(from)) return hitsNever(said, never) ? null : said;
    const checked = await allowed(said);
    return checked === BLOCKED_TEXT ? null : checked;
  });

  const transcript: Array<{ speaker: 'pickle' | 'other'; text: string }> = spoken.map((l) => ({ speaker: l.speaker as 'pickle' | 'other', text: l.text }));
  let seq = spoken.at(-1)?.seq ?? 0;
  let writes: Promise<unknown> = Promise.resolve();
  /** [before] 는 우리 말을 끊은 상대 말이다. 모델이 읽는 차례에서는 그 앞에 둔다. */
  const record = (speaker: 'pickle' | 'other', raw: string, before?: string): void => {
    const text = maskPressed(maskCardNumbers(raw), pressedValues).trim();
    if (!text) return;
    const last = transcript.at(-1);
    if (before && last?.speaker === 'other' && last.text === before) transcript.splice(-1, 0, { speaker, text });
    else transcript.push({ speaker, text });
    save(speaker, text);
  };
  /** 기록 화면에 남기는 한 줄. 모델이 읽는 대화에는 넣지 않는다. */
  const save = (speaker: 'pickle' | 'other', text: string): void => {
    const n = ++seq;
    const shown = forOwner(text);
    writes = writes
      .then(async () => {
        await db.insert(phoneLines).values({ phoneCallId, seq: n, speaker, text, shown: await shown });
        await publishEvent(db, redis, userId, 'phone.line', { phoneCallId, seq: n });
      })
      .catch((e: unknown) => logErrorKind('voice_phone_line_save_failed', { phoneCallId }, e));
  };

  const ended = new AbortController();
  let over = false;
  let gone = false;
  /** 잡은 분이 다 돼 마무리 말만 낸다. */
  let wrapping = false;
  let settle!: () => void;
  const finished = new Promise<void>((resolve) => (settle = resolve));
  const { after, cancelAll } = callTimers(clock, () => over);

  let ticks = 0;
  const tick = () => ++ticks;
  // 열리는 중에 통화가 끝나도 닫는다. 닫지 않으면 게이트웨이의 자리가 남는다.
  let hearing: Promise<SttSession> | null = null;
  let transcribe: ((pcm: Int16Array) => Promise<string | null>) | null = null;
  let playing: string | null = null;
  let playback: AbortController | null = null;
  const ear = new Ear({
    detect: deps.detector(),
    now: () => clock.now(),
    // 되읽은 값은 모델·기록·질문 카드에 가기 전에 가린다.
    transcribe: async (pcm) => {
      const heard = await (transcribe ??= transcriber((hearing = deps.stt.open(sttLanguage(locale))), clock))(pcm);
      return heard === null ? null : maskPressed(heard, pressedValues);
    },
    tick,
    playing: () => playing,
    heard: (u) => record('other', u.text),
    failed: (e) => {
      logErrorKind('voice_phone_stt_failed', { phoneCallId }, e);
      void abandon().catch(crashed);
    },
  });

  const check = () => {
    if (over) throw new Over();
    if (gone) throw new Gone();
  };

  /**
   * 상대의 다음 말. [ms] 는 말이 없는 동안만 센다. 시한이 지났거나 [until] 이 참이 되면 null.
   */
  async function next(ms: number | null, until?: () => boolean): Promise<Utterance | null> {
    turn = null;
    let expired = false;
    let cancel: (() => void) | null = null;
    try {
      for (;;) {
        check();
        if (!ear.busy) {
          const u = ear.take();
          // 첫 문장 뒤의 우리 말에 겹친 맞장구는 답할 말이 아니다. 되읽기 뒤의 답은 그대로 본다.
          if (u && u.over && u.over !== realGreeting(ownerName) && isBackchannel(u.text) && !confirmation.pending) continue;
          // 되읽기가 끝나기 전의 대꾸는 되읽기의 답도 새 말도 아니다.
          if (u && confirmation.before(u.startTick) && isAgreeing(u.text)) continue;
          if (u) {
            turn = { endedAt: u.endedAt, sttMs: u.sttMs, clips: new Map() };
            return u;
          }
          if (expired) return null;
        }
        if (until?.()) return null;
        if (ear.busy) {
          cancel?.();
          cancel = null;
          expired = false;
        } else if (ms !== null && !cancel) {
          cancel = after(ms, () => {
            expired = true;
            ear.wake();
          });
        }
        await ear.changed();
      }
    } finally {
      cancel?.();
    }
  }

  // ---- 내는 말 ----

  /**
   * 서버 틀에 날짜·시각·인원 같은 정해진 값만 채운 글. 모델 검사 없이 규칙 검사만 한다.
   * 이름·용건처럼 자유로운 글이 든 문장은 넣지 않는다.
   */
  const fixed = new Set<string>([
    // 첫 문장과 신분을 밝히는 말은 서버 틀에 주인 호칭만 든다. 모델 검사가 막으면 첫 마디를 못 한다.
    realGreeting(ownerName), whoText(ownerName), QUESTION_LIMIT_TEXT, GO_ON_TEXT,
    HELLO_CHECK_TEXT, SAY_AGAIN_TEXT, HOLD_TEXT, TIME_UP_TEXT, REAL_CHECK_TEXT, REAL_WAIT_TEXT, REAL_LATER_TEXT, REAL_BYE_TEXT, NO_CONTACT_TEXT, OTHER_TIME_TEXT,
    REFUSED_TEXT, IDENTITY_TEXT, BLOCKED_TEXT, ASK_REPHRASED_TEXT, CANCEL_REPHRASED_TEXT,
  ]);

  async function inspect(text: string): Promise<string | null> {
    if (fixed.has(text)) return hitsNever(text, never) ? BLOCKED_TEXT : text;
    try {
      const verdict = await guard.check({ userId, text, never, note: contact?.note ?? '', owner: ownerSaid });
      return verdict.ok ? verdict.text : BLOCKED_TEXT;
    } catch (e) {
      logErrorKind('voice_phone_guard_failed', { phoneCallId }, e);
      return null;
    }
  }

  /** 검사를 지난 글은 같은 글을 다시 검사하지 않는다. */
  const passed = new Map<string, Promise<string | null>>();
  /** 검사를 지난 글. 막혔으면 고정 문구, 검사하지 못했으면 null(말하지 않는다). */
  function allowed(text: string): Promise<string | null> {
    let verdict = passed.get(text);
    if (!verdict) {
      verdict = inspect(text);
      passed.set(text, verdict);
      void verdict.then((v) => {
        if (v !== text) passed.delete(text);
      });
    }
    return verdict;
  }

  /** 만든 소리. 검사를 지난 것만 담는다. 이 통화의 메모리에만 있다. `outside` 는 바깥 목소리다. */
  const made = new Map<string, { frames: Int16Array[]; outside: boolean }>();
  /** `passed` 는 검사를 지나고 첫 소리가 오면, `all` 은 소리를 다 받으면 풀린다. 검사를 못 지나면 둘 다 null. */
  type Making = { passed: Promise<AsyncIterable<Int16Array> | null>; all: Promise<Int16Array[] | null> };
  const making = new Map<string, Making>();
  /** 신호가 가는 동안 만들어 둔 글. */
  const prepared = new Set<string>();
  /** 미리 만든 용건. 다 만들지 못하면 null. */
  let opening: Promise<string[] | null> = Promise.resolve(null);

  const synthSignal = () => AbortSignal.any([ended.signal, AbortSignal.timeout(PREPARE_TIMEOUT_MS)]);

  /** 만들어 둔 소리. mac 으로 갈아탄 뒤에는 바깥 목소리로 만든 것을 쓰지 않는다. */
  function readyFrames(text: string): Int16Array[] | undefined {
    const clip = made.get(text);
    return clip && !(clip.outside && hasSwitched(tts)) ? clip.frames : undefined;
  }

  /** mac 으로 갈아탄 순간, 바깥 목소리로 만들어 둔 말을 차례로 다시 만든다. */
  async function remake(): Promise<void> {
    for (const [text, clip] of [...made]) {
      if (over) return;
      if (!clip.outside) continue;
      made.delete(text);
      await voice(text).catch((e: unknown) => logErrorKind('voice_phone_prepare_failed', { phoneCallId }, e));
    }
  }

  /** 상대에게 보낼 말을 검사하고 합성한다. [live] 는 상대가 답을 기다리는 차례다. 같은 글은 한 번만 만든다. */
  function make(text: string, live: boolean): Making {
    let job = making.get(text);
    if (job) return job;
    const current = turn;
    const stop = new AbortController();
    const signal = AbortSignal.any([synthSignal(), stop.signal]);
    const switchedBefore = hasSwitched(tts);
    const synth = () => {
      const startedAt = clock.now();
      const sound = bufferedSound(tts.synth(text, null, signal));
      void sound.first().then(() => current?.clips.set(text, { ...current.clips.get(text), ttsMs: clock.now() - startedAt }), () => {});
      return sound;
    };
    const early = !live || hitsNever(text, never) || maskCardNumbers(text) !== text ? null : synth();
    const checkedAt = clock.now();
    const passed = allowed(text).then((verdict) => {
      current?.clips.set(text, { ...current.clips.get(text), checkMs: clock.now() - checkedAt });
      if (verdict === text) return early ?? synth();
      stop.abort();
      return null;
    });
    const all = passed
      .then(async (sound) => {
        if (!sound) return null;
        const frames = await sound.all;
        signal.throwIfAborted();
        const switched = hasSwitched(tts);
        // 만드는 도중에 갈아탔으면 두 목소리가 섞였을 수 있어 담지 않는다.
        if (!over && switched === switchedBefore && !tts.missed?.(text)) made.set(text, { frames, outside: !switched });
        if (switched && !switchedBefore) void remake();
        return frames;
      })
      .finally(() => making.delete(text));
    all.catch(() => {});
    const sounding = passed.then(async (sound) => {
      if (!sound) return null;
      await sound.first();
      return sound.read();
    });
    sounding.catch(() => {});
    job = { passed: sounding, all };
    making.set(text, job);
    return job;
  }

  /** 검사를 지난 글의 소리 전부. 검사를 못 지나면 null. */
  function voice(text: string): Promise<Int16Array[] | null> {
    const ready = readyFrames(text);
    return ready ? Promise.resolve(ready) : make(text, false).all;
  }

  /** 검사를 지난 글의 소리. 다 만들기를 기다리지 않는다. */
  function sounding(text: string): Promise<AsyncIterable<Int16Array> | Int16Array[] | null> {
    const ready = readyFrames(text);
    return ready ? Promise.resolve(ready) : make(text, true).passed;
  }

  /** 서버의 되읽기 문장. 이름·품목이 없으면 정해진 값뿐이다. */
  function fixedReadBack(values: ConfirmValues): string {
    const text = readBackText(kind, values);
    if (!values.name && !values.items) fixed.add(text);
    return text;
  }

  /** 신호가 가는 동안 만든다(명세 14 §8.7). 발신은 기다리지 않는다. 지금 할 말의 검사가 밀리지 않게 먼저 쓸 것부터 차례로 만든다. */
  function prepare(): void {
    // 본인에게 거는 전화는 용건이 없다.
    if (terms.wake) return;
    // 날짜가 여럿인 카드는 어느 날로 정해질지 몰라 날마다 만든다.
    const days = (terms.dates?.length ?? 0) > 1 ? terms.dates!.map((d) => (terms.slots ? termsOn(terms, d) : { ...terms, dates: [d] })) : [terms];
    const readBacks = kind === 'tell' ? [] : days.flatMap((t) => {
      const values = cardValues(kind, t, existing);
      return values ? [fixedReadBack(values)] : [];
    });
    const first = [realGreeting(ownerName)];
    const rest = [
      REAL_CHECK_TEXT, REAL_LATER_TEXT, HELLO_CHECK_TEXT, SAY_AGAIN_TEXT, HOLD_TEXT, REAL_WAIT_TEXT, REAL_BYE_TEXT,
      ...(isBookingKind(kind) && !myNumber ? [NO_CONTACT_TEXT] : []),
      whoText(ownerName), REFUSED_TEXT, IDENTITY_TEXT, TIME_UP_TEXT,
    ];
    const failed = (e: unknown) => {
      if (!over) logErrorKind('voice_phone_prepare_failed', { phoneCallId }, e);
    };
    const one = async (text: string) => {
      if (over) return false;
      try {
        if (!(await voice(text))) return false;
        prepared.add(text);
        return true;
      } catch (e) {
        failed(e);
        return false;
      }
    };
    const card = cardOpening(kind, phone!.purpose, terms, existingText);
    if (card) {
      // 예약의 첫 문장은 용건, 바꾸기·취소의 첫 문장은 지금 예약(이름이 들 수 있다)이다.
      if (kind !== 'book' && !existing?.name) fixed.add(card[0]!);
      if (kind === 'cancel' || (!terms.name && !terms.items)) fixed.add(card[1]!);
    }
    const sentences = (card ? Promise.resolve(card) : generateOpening()).catch((e: unknown) => (failed(e), [] as string[]));
    const head = one(first[0]!);
    // 되읽기는 통화 초반에 나올 수 있어 용건을 기다리지 않고 만든다.
    void (async () => {
      for (const text of readBacks) await one(text);
    })();
    opening = head.then(async () => {
      const list = await sentences;
      let all = list.length > 0;
      for (const text of list) all = (await one(text)) && all;
      return all ? list : null;
    });
    void opening.then(async () => {
      for (const text of rest) await one(text);
    });
  }

  const context = (lines: typeof transcript, instruction?: string) =>
    buildRealPhoneContext({
      locale,
      country: owner?.country,
      ...(keypad.length > 0 ? { keypad: keypad.map((k) => ({ name: k.label, pressed: !!k.pressedAt })) } : {}),
      pickleName: pickle?.name ?? '피클',
      ownerName,
      ...(isBookingKind(kind) && reservationName() ? { reservationName: reservationName()! } : {}),
      label: phone.label,
      kind,
      purpose: phone.purpose,
      terms: spokenTerms(terms),
      existing: existingText,
      disclose,
      myNumber,
      leaveNumber: !!(phone.leaveNumber && myNumber),
      today,
      lines,
      ...(instruction ? { instruction } : {}),
      answered: [...answers.values()].map((a) => ({ question: a.question, told: a.told })),
    });

  /** [heard] 가 있으면 `say` 의 끝난 문장을 답이 다 오기 전에 넘긴다. */
  async function agentStep(messages: ReturnType<typeof context>, tools: ReturnType<typeof realPhoneToolSet>, heard?: (sentence: string) => void, piece?: () => void) {
    const streams = new Map<string, SaySentences>();
    const give = (sentences: string[]) => sentences.forEach((s) => heard!(fixWeekdays(s, todayDate)));
    const step = await streamAgentStep(
      { router: router(), ...messages, tools, abortSignal: AbortSignal.any([ended.signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]), now: deps.now(), urgent: true, quiet: true },
      () => piece?.(),
      heard &&
        ((call, delta) => {
          piece?.();
          if (call.name !== SAY) return;
          let stream = streams.get(call.id);
          if (!stream) streams.set(call.id, (stream = new SaySentences()));
          give(stream.push(delta));
        }),
    );
    for (const stream of streams.values()) give(stream.flush());
    /** 조각 없이 통째로 온 `say`. */
    const whole = step.calls.filter((c) => !streams.has(c.id));
    return { ...step, whole };
  }
  const sayTexts = (calls: Calls) => calls.filter((c) => c.name === SAY).map((c) => String((c.input as { text?: unknown }).text ?? '').trim()).filter(Boolean);
  const sentencesOf = (texts: string[]) => texts.flatMap((t) => {
    const buffer = new SentenceBuffer();
    return [...buffer.push(t), ...buffer.flush()];
  }).map((s) => fixWeekdays(s, todayDate));

  async function generateOpening(): Promise<string[]> {
    const { calls } = await agentStep(context([{ speaker: 'pickle', text: realGreeting(ownerName) }, { speaker: 'other', text: '네' }], OPENING), { [SAY]: realPhoneToolSet()[SAY]! });
    const texts = sayTexts(calls);
    // 첫 인사에서 이미 밝혔으므로 자기소개는 뺀다.
    return texts.some(isAside) ? [] : sentencesOf(texts).filter((s) => !/AI ?비서/.test(s));
  }

  /** 상대의 말에 답하는 차례. 첫 소리까지의 시간을 남긴다. */
  let turn: {
    endedAt: number;
    sttMs: number;
    /** 모델에게 물은 때, 첫 조각·첫 문장이 온 때. */
    askedAt?: number;
    firstAt?: number;
    sentenceAt?: number;
    /** 이 차례에 만든 문장의 검사 시간과 합성 첫 소리까지의 시간. */
    clips: Map<string, { checkMs?: number; ttsMs?: number }>;
  } | null = null;

  /** 이 차례의 첫 소리. 말 내용은 남기지 않는다. */
  function sounded(text: string): void {
    if (!turn) return;
    const how = prepared.has(text) ? 'prepared' : 'model';
    // 구간은 숫자만 남긴다. `ms` 는 상대가 말을 멈춘 때부터이고, 겹치는 구간이 있어 합이 아니다.
    const { endedAt, sttMs, askedAt, firstAt, sentenceAt } = turn;
    const since = (at: number | undefined) => (at === undefined || askedAt === undefined ? undefined : at - askedAt);
    console.log(JSON.stringify({
      event: 'voice_phone_turn',
      phoneCallId,
      kind: how,
      ms: Math.max(0, clock.now() - endedAt),
      silenceMs: END_SILENCE_MS,
      sttMs,
      // 받아 적은 뒤 모델에게 묻기까지(되읽기 답 판정·앞 차례의 정리).
      waitMs: askedAt === undefined ? undefined : Math.max(0, askedAt - endedAt - END_SILENCE_MS - sttMs),
      firstChunkMs: since(firstAt),
      sentenceMs: since(sentenceAt),
      ...turn.clips.get(text),
    }));
    turn = null;
  }

  /** 이 통화에서 문장마다 말한 횟수. */
  const lineTimes = new Map<string, number>();
  /** 같은 말만 되풀이하게 됐다. */
  let stuck = false;

  /** 소리를 낸다. 끝까지 틀었으면 true. 통화 글에는 튼 만큼만 적는다. */
  async function play(frames: AsyncIterable<Int16Array> | Int16Array[], text: string, mode: PlayMode): Promise<boolean> {
    check();
    if (wrapping && text !== TIME_UP_TEXT) throw new Over();
    const ac = new AbortController();
    const signal = AbortSignal.any([ac.signal, ended.signal]);
    const limit = mode === 'greeting' ? REAL_TIMING.longSpeechMs : mode === 'normal' ? REAL_TIMING.bargeInMs : mode === 'readback' ? REAL_TIMING.readBackBargeInMs : Infinity;
    if (ear.voicedMs > limit) return false;
    const times = lineTimes.get(text) ?? 0;
    if (times >= SAME_LINE_MAX) {
      // 보류 인사는 되풀이돼도 통화를 끝낼 일이 아니다.
      stuck ||= text !== HOLD_TEXT && text !== HELLO_CHECK_TEXT;
      return false;
    }
    lineTimes.set(text, times + 1);
    ear.onVoice = (voiced) => {
      if (voiced > limit) ac.abort();
    };
    let cutBy: string | undefined;
    ear.onHeard = (u) => {
      // 되읽는 동안에는 대꾸가 아닌 말(「아니요」, 새 조건)이면 멈춘다.
      if (mode === 'greeting' && hasAnnounceMarker(u.text)) ac.abort();
      if (mode !== 'readback' || isAgreeing(u.text)) return;
      cutBy = maskCardNumbers(u.text).trim();
      ac.abort();
    };
    playback = ac;
    playing = text;
    const source = (async function* () {
      for await (const frame of frames) {
        sounded(text);
        yield frame;
      }
    })();
    let samples: number;
    try {
      samples = await room.play(source, signal);
    } finally {
      playback = null;
      playing = null;
      ear.onVoice = null;
      ear.onHeard = null;
    }
    record('pickle', signal.aborted ? heardPart(text, samples) : text, cutBy);
    check();
    return !signal.aborted;
  }

  /** 서버의 말 하나. 만든 것이 있으면 그것을, 없으면 검사하고 만든다. 검사를 못 지나면 말하지 않는다. */
  async function speak(text: string, mode: PlayMode = 'normal'): Promise<boolean> {
    check();
    // 통화 언어로 할 수 없는 말은 짧은 정해 둔 말로 바꾸고, 말한 것으로 치지 않는다.
    if (locale !== 'ko' && tts.sayable && !(await tts.sayable(text))) {
      await speak(UNSPOKEN[locale], mode);
      return false;
    }
    await making.get(text)?.all.catch(() => null);
    const frames = await sounding(text);
    return frames ? play(frames, text, mode) : false;
  }

  /**
   * 한 차례에 낼 문장들. 받는 대로 검사·합성해 차례로 튼다(끼어들면 남은 문장은 버린다).
   * 막히거나 검사하지 못한 문장은 뺀다. 검사에 막혀 상대의 물음에 답할 문장이 남지 않으면 고정 문구를 말한다.
   */
  function saying(skip?: (sentence: string) => boolean) {
    type Ready = { sentence: string; frames: AsyncIterable<Int16Array> | Int16Array[] | null; refused: boolean };
    const jobs: Array<Promise<Ready>> = [];
    /** 「확인해 볼게요」부터 뒤의 문장. 주인에게 묻는 차례인지는 답이 다 와야 안다. */
    const held: string[] = [];
    let judged = false;
    let closed = false;
    let more = () => {};
    let spoke = false;
    let cut = false;
    /** 끝까지 튼 문장. */
    const full: string[] = [];
    let blocked = false;
    let dropped = false;

    const add = (sentence: string) => {
      const job = (async () => {
        const [frames, verdict] = await Promise.all([sounding(sentence), allowed(sentence)]);
        return { sentence, frames, refused: verdict === BLOCKED_TEXT };
      })();
      job.catch(() => {});
      jobs.push(job);
      more();
    };
    const player = (async () => {
      for (let i = 0; ; i++) {
        while (i >= jobs.length && !closed) await new Promise<void>((resolve) => (more = resolve));
        if (i >= jobs.length) return;
        const { sentence, frames } = await jobs[i]!;
        // 말머리는 이어 말할 소리가 준비된 뒤에 튼다.
        if (frames && isLeadIn(sentence)) {
          while (i + 1 >= jobs.length && !closed) await new Promise<void>((resolve) => (more = resolve));
          await jobs[i + 1]?.catch(() => {});
        }
        check();
        if (!frames) blocked = true;
        if (cut || !frames) continue;
        // 옮기지 못한 문장은 대신 하는 말만 하고, 말한 것으로 치지 않는다.
        if (locale !== 'ko' && tts.missed?.(sentence)) {
          blocked = true;
          cut = !(await speak(UNSPOKEN[locale]));
          continue;
        }
        cut = !(await play(frames, sentence, 'normal'));
        if (!cut) full.push(maskCardNumbers(sentence));
        spoke = true;
      }
    })();
    player.catch(() => {});

    return {
      /** 판단이 섞인 문장이 나오면 그 뒤는 말하지 않는다. */
      say(sentence: string): void {
        judged ||= isAside(sentence);
        if (judged) return;
        if (skip?.(sentence)) return void (dropped = true);
        if (held.length || isCheckAck(sentence) || defersAnswer(sentence)) held.push(sentence);
        else add(sentence);
      },
      get started(): boolean {
        return jobs.length > 0;
      },
      /** 다시 만들기 전에 버린다. */
      retry(): void {
        judged = false;
        held.length = 0;
      },
      /** 낸 문장이 인사·「확인해 볼게요」·답하기 어렵다는 말뿐이다. */
      async deferred(): Promise<boolean> {
        const ready = await Promise.all(jobs);
        return ready.every((r) => isCourtesy(r.sentence)) && held.every((s) => isCheckAck(s) || defersAnswer(s) || isCourtesy(s));
      },
      /** 남은 문장을 다 말한다. [asking] 이면 「확인해 볼게요」와 넘기는 말은 하지 않는다. */
      async finish(asking: boolean, heard: string) {
        held.splice(0).filter((s) => !(asking && (isCheckAck(s) || defersAnswer(s)))).forEach(add);
        const ready = await Promise.all(jobs);
        const answered = ready.filter((r) => r.frames);
        if (ready.some((r) => r.refused) && (!answered.length || (asksQuestion(heard) && answered.every((r) => isCourtesy(r.sentence))))) add(BLOCKED_TEXT);
        closed = true;
        more();
        await player;
        return { spoke, cut, blocked, dropped, full };
      },
      /** 모델 호출이 실패했다. 이미 낸 말만 마저 튼다. */
      async drop(): Promise<void> {
        closed = true;
        more();
        await player.catch(() => {});
      },
    };
  }

  /**
   * 모델이 낼 말을 못 만들었을 때 잇는 정해진 말. 같은 말을 되풀이하지 않는다:
   * 처음에는 잇는 말, 곧이어 또 그러면 남은 용건을 다시 묻고, 그래도 그러면 null(다시 연락하겠다고 하고 끝낸다).
   */
  function stopgap(heard: string, why: 'aside' | 'no_say' | 'out_of_terms'): string | null {
    // 왜 모델의 말 대신 정해진 말이 나갔는지만 남긴다.
    console.warn(JSON.stringify({ event: 'voice_phone_stopgap', phoneCallId, why }));
    const when = isBookingKind(kind) ? spokenTerms({ ...terms, name: undefined, anyTime: false }) : '';
    const again = kind === 'cancel' ? CANCEL_REPHRASED_TEXT : when ? `다시 여쭐게요. ${when} 가능할까요?` : ASK_REPHRASED_TEXT;
    const last = transcript.findLast((l) => l.speaker === 'pickle')?.text;
    if (last === again) return null;
    if (last === GO_ON_TEXT || last === QUESTION_LIMIT_TEXT) return again;
    return asksQuestion(heard) ? QUESTION_LIMIT_TEXT : GO_ON_TEXT;
  }
  /** 상대의 말이 주인에게 옮겨 물을 수 있는 물음이다. */
  const canAsk = (heard: string) => asksQuestion(heard) && !asksWho(heard) && !asksToWait(heard) && !NOT_HEARD.test(heard) && asked < MAX_QUESTIONS;
  const laterLines = () => (isBookingKind(kind) ? [REAL_LATER_TEXT, NO_BOOKING_YET_TEXT] : [REAL_LATER_TEXT]);

  /** 모델의 한 차례. [voice] 면 `say` 의 글만 낸다. */
  /** [relaying] 이면 주인의 답을 전하는 차례다: 낼 말이 없어도 정해진 말로 잇지 않고, 주인에게 되묻지 않는다. */
  async function model(o: { instruction?: string; voice: boolean; skip?: (sentence: string) => boolean; relaying?: boolean }): Promise<{ calls: Calls; spoke: boolean; cut: boolean; blocked: boolean; dropped: boolean; full: string[] }> {
    check();
    const lines = [...transcript];
    const out = o.voice ? saying(o.skip) : null;
    const run = async (instruction?: string) => {
      const current = turn;
      const askedAt = clock.now();
      if (current) current.askedAt ??= askedAt;
      const step = await agentStep(
        context(lines, instruction),
        realPhoneToolSet({ secrets: keypad.length > 0 }),
        out
          ? (sentence) => {
              if (current) current.sentenceAt ??= clock.now();
              out.say(sentence);
            }
          : undefined,
        () => {
          if (current) current.firstAt ??= clock.now();
        },
      );
      if (current) {
        // 조각 없이 통째로 온 답.
        current.firstAt ??= clock.now();
        if (step.whole.length) current.sentenceAt ??= clock.now();
      }
      if (out) sentencesOf(sayTexts(step.whole).filter((t) => !isAside(t))).forEach(out.say);
      return step;
    };
    try {
      const first = await run(o.instruction);
      let calls = first.calls;
      check();
      if (!out) return { calls, spoke: false, cut: false, blocked: false, dropped: false, full: [] };

      // 낼 말이 없는데 판단이 섞였거나 도구 밖에만 적었거나 빈 답이면 한 번 다시 만든다.
      if (!out.started && (sayTexts(calls).some(isAside) || !calls.length)) {
        out.retry();
        const again = await run(`${o.instruction ?? '[차례] 상대의 말에 답합니다.'} ${SAY_ONLY}`);
        check();
        if (!calls.some((c) => c.name !== SAY)) calls = again.calls;
        if (!sayTexts(again.calls).some((t) => !isAside(t)) && !calls.some((c) => c.name !== SAY)) {
          // 상대의 말은 들었다. 조건대로 된다는 답에는 되읽고, 그 밖에는 정해진 말로 잇는다.
          const heard = lines.findLast((l) => l.speaker === 'other')?.text ?? '';
          const values = !o.relaying && !confirmation.pending && kind !== 'ask' && kind !== 'tell' && (isClearYes(heard) || isVague(heard)) ? cardValues(kind, terms, existing) : null;
          if (values) calls = [{ name: CONFIRM_BACK, input: values } as Calls[number]];
          // 답하지 못할 물음은 아래에서 주인에게 묻는다.
          else if (!o.relaying && !canAsk(heard)) {
            const next = stopgap(heard, sayTexts(again.calls).some(isAside) ? 'aside' : 'no_say');
            if (next) out.say(next);
            else {
              laterLines().forEach((l) => out.say(l));
              calls = [{ name: END_CALL, input: GIVEN_UP } as Calls[number]];
            }
          }
        }
      }
      // 카드에 없는 물음을 말로 넘기면 서버가 주인에게 묻는 물음으로 바꾼다.
      const heard = lines.findLast((l) => l.speaker === 'other')?.text ?? '';
      if (!o.relaying && canAsk(heard) && calls.every((c) => c.name === SAY || c.name === LINE_KIND) && (await out.deferred())) {
        calls = [...calls, { name: ASK_OWNER, input: { question: heard } } as Calls[number]];
      }
      const done = await out.finish(!!callOf(calls, ASK_OWNER), heard);
      check();
      return { calls, ...done };
    } catch (e) {
      await out?.drop();
      throw e;
    }
  }

  // ---- 흐름 ----

  const confirmation = new Confirmation();
  /** 지금 상대(사람)에게 첫 문장을 끝까지 말했다. */
  let greeted = false;
  /** 이 통화에서 첫 문장을 한 번이라도 끝까지 말했다. */
  let introduced = false;
  let holdAcked = false;
  let asked = 0;
  let refusedLine = false;
  /** 다른 때가 있는지 가게에 이미 물었다. */
  let askedOtherTime = false;
  /** 지금 회선이 사람이 아니다: 모델이 자동 안내·음성 사서함이라고 했거나(`said`), 정하지 않았는데 안내 낱말이 있다(`marked`). */
  let machine: false | 'said' | 'marked' = false;
  /** 모델이 통화를 끝내며 낸 값. 마무리 말 중에 끝나도 이 결과가 남는다. */
  let endedWith: Record<string, unknown> | null = null;

  /** 되읽은 뒤의 말은 긍정인지 본다(명세 14 §8.3). */
  async function weigh(u: Utterance): Promise<void> {
    if (!confirmation.pending) return;
    const said = transcript.findLast((l) => l.speaker === 'pickle')?.text ?? '';
    confirmation.heard(await classify(said, u.text), u.startTick, asksToWait(u.text));
  }

  /** 우리 말 뒤에 들린 말의 분류. 분류하지 못했으면 null. */
  async function classify(said: string, heard: string): Promise<Awaited<ReturnType<typeof classifyPhoneReply>> | null> {
    try {
      return await classifyPhoneReply(router(), { said, heard }, AbortSignal.any([ended.signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]));
    } catch (e) {
      logErrorKind('voice_phone_classify_failed', { phoneCallId }, e);
      return null;
    }
  }

  const suspicious = (u: Utterance) => hasAnnounceMarker(u.text) || u.voicedMs > REAL_TIMING.longSpeechMs;

  /** 모델이 낸 순서대로 누른다. [secrets] 는 모델이 자동 안내라고 정했는가: 짐작으로는 맡긴 값을 누르지 않는다. */
  async function press(calls: Calls, keys: { run: string; all: string }, secrets: boolean): Promise<void> {
    let sent = '';
    const flush = () => {
      if (sent) save('pickle', `(${sent}번 누름)`);
      sent = '';
    };
    for (const c of calls) {
      if (c.name === PRESS_SECRET && secrets) {
        flush();
        await pressSecret(String((c.input as { name?: unknown }).name ?? ''));
      }
      if (c.name !== SEND_DTMF) continue;
      const digit = String((c.input as { digit?: unknown }).digit ?? '');
      if (!canPress({ digit, ...keys, withheld: withheldNumber })) continue;
      keys.run += digit;
      keys.all += digit;
      await line!.sendDtmf?.(digit);
      sent += digit;
    }
    flush();
  }

  /** 자동 안내에만 부른다. 기록에는 이름만 남는다. */
  async function pressSecret(name: string): Promise<void> {
    const secret = keypad.find((s) => !s.pressedAt && (s.label === name || s.id === name));
    if (!secret) return;
    // 항목마다 통화에 한 번: 열기 전에 표시한다.
    secret.pressedAt = deps.now().toISOString();
    await db.update(phoneCalls).set({ secrets: keypad }).where(eq(phoneCalls.id, phoneCallId));
    const number = `tel:+82${phone!.number!.replace(/^0/, '')}`;
    const opened = deps.secrets
      ? await openAnywhere({ db, vault: deps.secrets, now: deps.now() }, { userId, itemId: secret.id, origin: number, context: `「${phone!.label}」 전화의 키패드로 저장한 값을 누름`.slice(0, 256) })
      : { failed: 'unavailable' };
    if ('failed' in opened) {
      console.warn('[voice] 키패드로 누를 값을 열지 못함', { phoneCallId, code: opened.failed });
      return save('pickle', `(「${secret.label}」 값을 누르지 못함)`);
    }
    if (!/^[0-9*#]{1,64}$/.test(opened.value)) return save('pickle', `(「${secret.label}」 값은 키패드로 누를 수 없음)`);
    pressedValues.push(opened.value);
    for (const digit of opened.value) await line!.sendDtmf?.(digit);
    await opened.used();
    save('pickle', `(「${secret.label}」 값을 누름)`);
  }
  const pressed = { run: '', all: '' };

  /** 지금 들리는 것을 모델이 정한다. 자동 안내면 사람이 나올 때까지 누른다. [human] 은 모델이 사람이라고 정했는가. */
  async function lineCheck(u: Utterance): Promise<{ heard: Utterance; human: boolean; menu: boolean }> {
    let heard = u;
    /** 자동 안내를 지나왔다. */
    let viaMenu = false;
    let expired = false;
    let cancel: (() => void) | null = null;
    const menus = new Map<string, number>();
    try {
      for (;;) {
        // 번호를 누른 뒤의 짧은 인사는 모델에게 묻지 않는다.
        if (viaMenu && !suspicious(heard) && !hasMenuMarker(heard.text) && (isHello(heard.text, phone!.label) || asksWho(heard.text))) {
          machine = false;
          return { heard, human: true, menu: viaMenu };
        }
        let { calls } = await model({ instruction: LINE_CHECK, voice: false });
        const menuLike = hasMenuMarker(heard.text);
        const named = inputOf(calls, LINE_KIND).kind;
        // 종류만 정하고 누르지 않았거나, 번호를 누르라는 말에 도구를 안 불렀으면 누르기를 한 번 더 시킨다.
        if ((named === 'ars' || (!named && menuLike)) && !callOf(calls, SEND_DTMF) && !callOf(calls, PRESS_SECRET) && !callOf(calls, END_CALL)) {
          calls = [...calls, ...(await model({ instruction: PRESS_NOW, voice: false })).calls];
        }
        const lineKind = named ?? (menuLike && (callOf(calls, SEND_DTMF) || callOf(calls, PRESS_SECRET)) ? 'ars' : inputOf(calls, LINE_KIND).kind);
        machine = lineKind === 'ars' || lineKind === 'voicemail' ? 'said' : lineKind !== 'human' && hasMenuMarker(heard.text) ? 'marked' : false;
        if (callOf(calls, END_CALL)) return await finish(inputOf(calls, END_CALL), false);
        if (lineKind === 'voicemail') return await finish({ outcome: 'voicemail', agreed: 'unclear' }, false);
        if (lineKind !== 'ars') return { heard, human: lineKind === 'human', menu: viaMenu };
        viaMenu = true;
        greeted = false;
        confirmation.reset();
        cancel ??= after(REAL_TIMING.arsMs, () => {
          expired = true;
          ear.wake();
        });
        const menu = heard.text.replace(/[^\p{L}\p{N}]/gu, '');
        menus.set(menu, (menus.get(menu) ?? 0) + 1);
        if (menus.get(menu)! >= ARS_MENU_MAX) return await finish({ outcome: 'ars_failed', agreed: 'unclear' }, false);
        await press(calls, pressed, named === 'ars' || inputOf(calls, LINE_KIND).kind === 'ars');
        const more = await next(null, () => expired);
        if (!more) return await finish({ outcome: 'ars_failed', agreed: 'unclear' }, false);
        pressed.run = '';
        heard = more;
      }
    } finally {
      cancel?.();
    }
  }

  /**
   * 첫 문장을 말하고 그 뒤 상대의 말을 받는다. 용건은 이 함수가 돌아온 뒤에만 나간다.
   * [first] 는 첫 문장 앞의 상대 말(없으면 null).
   */
  async function introduce(first: Utterance | null): Promise<Utterance> {
    let heard = first;
    let unsure = !!first && suspicious(first);
    let unknown = 0;
    let straight = false;
    greeted = false;
    let retried = false;
    for (;;) {
      if (unsure) {
        const checked = await lineCheck(heard!);
        heard = checked.heard;
        straight ||= checked.menu && checked.human;
      }
      // 첫 문장을 틀기 전에 끝난 말은 세지 않는다.
      ear.skip();
      if (!(await speak(realGreeting(ownerName), 'greeting'))) {
        const interrupting = await next(REAL_TIMING.afterCheckMs);
        if (!interrupting && !retried && !stuck) {
          // 인사를 못 한 채 끊지 않는다.
          retried = true;
          unsure = false;
          continue;
        }
        if (!interrupting) cause = 'greeting_interrupted';
        if (!interrupting) return await finish({ outcome: 'cut', agreed: 'unclear' }, false);
        heard = interrupting;
        unsure = true;
        continue;
      }
      greeted = true;
      introduced = true;
      // 자동 안내를 지나 사람이 받았으면 대답을 기다리지 않고 용건을 잇는다.
      if (straight) return heard!;
      let u = await next(heard ? REAL_TIMING.afterHelloMs : REAL_TIMING.silentStartMs);
      if (!u) {
        await speak(HELLO_CHECK_TEXT);
        u = await next(REAL_TIMING.afterCheckMs);
        if (!u) return await end({ kind: 'result', result: { outcome: 'no_speech', agreed: 'unclear' } });
      }
      // 짧은 인사가 아니면 사람인지 모델이 정한 뒤에만 용건으로 간다.
      for (;;) {
        if (!suspicious(u) && (isHello(u.text, phone!.label) || asksWho(u.text))) {
          machine = false;
          return u;
        }
        const checked: { heard: Utterance; human: boolean; menu: boolean } = await lineCheck(u);
        straight ||= checked.menu && checked.human;
        // 자동 안내를 지났으면 새로 받은 사람에게 첫 문장부터 다시 말한다.
        if (!greeted) {
          heard = checked.heard;
          unsure = false;
          break;
        }
        if (checked.human) return checked.heard;
        // 또렷한 물음·대답은 모델이 종류를 못 정해도 사람의 말이다. 되묻지 않는다.
        if (!machine && !suspicious(u) && (asksQuestion(u.text) || isClearYes(u.text) || isVague(u.text))) return u;
        let more: Utterance | null = null;
        if (++unknown < UNKNOWN_MAX) {
          // 잘못 받아 적혔을 수 있다. 안내 방송이 아니면 되묻고 다시 듣는다.
          if (!machine && !hasAnnounceMarker(u.text)) await speak(SAY_AGAIN_TEXT);
          more = await next(REAL_TIMING.afterCheckMs);
        }
        if (!more) {
          cause = 'line_unknown';
          return await end({ kind: 'result', result: { outcome: 'cut', agreed: 'unclear' } });
        }
        u = more;
      }
    }
  }

  /** 용건. 미리 만든 말이 있으면 모델 없이 바로 튼다. */
  async function purpose(u: Utterance): Promise<void> {
    if (asksWho(u.text)) {
      await speak(whoText(ownerName));
      return purpose(await listen());
    }
    let complete = true;
    const sentences = await opening;
    check();
    if (sentences) {
      for (const sentence of sentences) complete &&= await speak(sentence);
      offered = complete && kind !== 'tell' && !!cardOpening(kind, phone!.purpose, terms, existingText);
    } else {
      const answer = await model({ instruction: isHello(u.text, phone!.label) ? OPENING : ANSWER_AND_OPEN, voice: true });
      complete = answer.spoke && !answer.cut && !answer.blocked;
      await tools(answer, false);
    }
    if (kind === 'tell' && complete) confirmation.readBack({}, tick());
  }

  /** 가게에 댈 예약자 이름. 카드의 이름, 없으면 주인을 부르는 이름이다. */
  const reservationName = () => terms.name ?? existing?.name ?? (owner?.name || null);

  async function converse(u: Utterance): Promise<void> {
    await weigh(u);
    if (isTransfer(u.text)) {
      await speak(HOLD_TEXT);
      confirmation.reset();
      unread = null;
      greeted = false;
      const other = await next(REAL_TIMING.idleMs);
      if (!other) cause = 'transfer_idle';
      if (!other) return end({ kind: 'cut' });
      return purpose(await introduce(other));
    }
    if (hasAnnounceMarker(u.text)) {
      const checked = await lineCheck(u);
      if (!greeted) return purpose(await introduce(checked.heard));
      // 안내 방송에는 아무 말도 하지 않는다. 사람의 말이면 이어서 답한다.
      if (!checked.human) return;
    } else {
      machine = false;
    }
    if (asksWho(u.text)) return void (await speak(whoText(ownerName)));
    if (asksToWait(u.text)) {
      if (!holdAcked) await speak(HOLD_TEXT);
      holdAcked = true;
      return;
    }
    holdAcked = false;
    const known = cardAnswer(kind, terms, existing, reservationName(), u.text);
    if (known) return void (await speak(known));
    // 다른 때를 물은 뒤(`say` 로든 `ask_owner` 로든) 또 안 된다고만 하면 모델에게 묻지 않고 끝낸다.
    if ((kind === 'book' || kind === 'change') && justAskedOtherTime()) {
      askedOtherTime = true;
      if (refusesOnly(u.text)) return finish({ outcome: 'not_done', agreed: 'no' }, false);
    }
    // 끝까지 들려준 조건에 분명히 그렇다고 했으면 모델에게 묻지 않고 확정한다. 물음이 붙었으면 모델이 답한다.
    if (confirmation.confirmed && !asksQuestion(u.text)) return finish({ outcome: 'done', agreed: 'yes' }, false);
    if (await readAgain(u)) return;
    // 취소는 해 주겠다는 답이 분명하면 용건을 되풀이하지 않고 한 번 확인한다.
    if (kind === 'cancel' && !confirmation.pending && !readBackTimes.size && (acceptsCancel(u.text) || isClearYes(u.text))) {
      const current = cardValues(kind, terms, existing);
      if (current) return readBack(current);
    }
    // 묻는 전화·취소에서 답을 못 얻은 횟수는 서버가 센다. 기다려 달라는 말은 위에서 돌아가 세지 않는다.
    const question = (kind === 'ask' || kind === 'cancel') && !confirmation.pending ? lastQuestion() : null;
    // 「가능합니다」는 되는지를 물었을 때의 답이다.
    const offTopic = kind === 'ask' && !!question && isClearYes(u.text) && !/가능|되|돼|될|수 ?있|해 ?주/.test(question);
    const vague = !!question && (offTopic || isVague(u.text));
    misses = vague ? misses + 1 : 0;
    if (offTopic && misses === 1) return void (await speak(`다시 한번 여쭐게요. ${question}`));
    // 카드의 조건 그대로 된다는 답에는 모델을 기다리지 않고 미리 만든 되읽기를 튼다.
    // 용건을 모델이 만들었거나 다시 물은 뒤에도, 마지막에 카드의 때를 물었으면 같다.
    const card = isClearYes(u.text) && !u.text.includes('?') ? cardValues(kind, terms, existing) : null;
    const values = card && (offered || ((kind === 'book' || kind === 'change') && !confirmation.pending && !readBackTimes.size && offersCardTime(lastTurn(), card))) ? card : null;
    offered = false;
    if (values) return readBack(values);
    // 받고도 전하지 못한 답은 상대의 다음 말에 한 번 더 전한다.
    if (owed?.a && !owed.again && !owed.a.agreed) {
      owed.again = true;
      return relay(owed.a.question, owed.a);
    }
    if (!question) return tools(await model({ voice: true }), false);
    await answerTurn(u, vague);
  }

  /** 상대의 이번 말 앞에 우리가 이어 말한 문장들. 기다려 달라는 말과 그 사이 우리의 정해진 말은 건너뛴다. */
  function lastTurn(): string[] {
    const fillers = [HOLD_TEXT, HELLO_CHECK_TEXT, SAY_AGAIN_TEXT, REAL_CHECK_TEXT, REAL_WAIT_TEXT];
    const turn: string[] = [];
    for (let i = transcript.findLastIndex((l) => l.speaker === 'other') - 1; i >= 0; i--) {
      const l = transcript[i]!;
      if (l.speaker === 'pickle') {
        if (!fillers.includes(l.text)) turn.unshift(l.text);
      } else if (turn.length || !asksToWait(l.text)) break;
    }
    return turn;
  }

  /** 우리가 마지막으로 물은 말. 되읽기와 서버의 되묻는 말은 뺀다. */
  function lastQuestion(): string | null {
    const line = transcript.findLast(
      (l) => l.speaker === 'pickle' && asksQuestion(l.text) && l.text !== HELLO_CHECK_TEXT && l.text !== SAY_AGAIN_TEXT && !l.text.startsWith('확인할게요'),
    );
    return line?.text.replace(/^다시 한번 여쭐게요\. /, '') ?? null;
  }

  /** 우리가 물은 차례의 수. 이어 말한 문장은 한 차례다. */
  function questionTurns(): number {
    let turns = 0;
    let counted = false;
    for (const l of transcript) {
      if (l.speaker === 'other') counted = false;
      else if (!counted && asksQuestion(l.text) && l.text !== HELLO_CHECK_TEXT) {
        counted = true;
        turns += 1;
      }
    }
    return turns;
  }

  /** 물은 뒤의 답에 잇는 모델의 차례. 더 물을 수 없으면 새 물음을 말하지 않고, 끝맺지 않으면 답을 못 들은 것으로 끝낸다. */
  async function answerTurn(u: Utterance, vague: boolean): Promise<void> {
    const spent = misses >= 2 || questionTurns() >= QUESTION_TURNS_MAX;
    const bare = (text: string) => text.replace(/[^\p{L}\p{N}]/gu, '');
    const already = new Set(transcript.filter((l) => l.speaker === 'pickle').map((l) => bare(l.text)));
    // 상대가 되물었으면 같은 문장으로 답해도 된다.
    const skip = (s: string) => asksQuestion(s) && (spent || (already.has(bare(s)) && !asksQuestion(u.text)));
    const turn = await model({ voice: true, skip, ...(spent ? { instruction: LAST_ASK } : misses ? { instruction: ASK_DIFFERENTLY } : {}) });
    const ends = !!callOf(turn.calls, END_CALL);
    const acts = ends || !!callOf(turn.calls, ASK_OWNER) || !!callOf(turn.calls, CONFIRM_BACK);
    // 다시 물어도 애매하면 확정 없이 낸 끝맺음은 답을 들은 것이 아니다. 묻는 전화의 `done` 은 모델이 답으로 본 것이다.
    const outcome = ends ? endOutcome(inputOf(turn.calls, END_CALL).outcome) : null;
    const noAnswer = vague && (outcome === 'not_done' || (outcome === 'done' && kind !== 'ask'));
    if (spent && (noAnswer || (!acts && (vague || !turn.spoke)))) {
      unheard = true;
      return finish({ outcome: 'not_done', agreed: 'unclear' }, ends && turn.spoke);
    }
    // 되풀이라서 뺀 물음은 말을 바꿔 묻는다.
    if (turn.dropped && !spent && !acts && !lastAsked()) {
      misses = Math.max(misses, 1);
      await speak(kind === 'cancel' ? CANCEL_REPHRASED_TEXT : ASK_REPHRASED_TEXT);
    }
    await tools(turn, false);
  }

  /** 방금 들은 말 앞에서 다른 때를 물었다. 기다려 달라는 말은 건너뛴다. */
  function justAskedOtherTime(): boolean {
    for (let i = transcript.findLastIndex((l) => l.speaker === 'other') - 1; i >= 0; i--) {
      const l = transcript[i]!;
      if (l.speaker === 'other' && !asksToWait(l.text)) return false;
      if (l.speaker === 'pickle' && asksOtherTime(l.text)) return true;
    }
    return false;
  }

  /** 모델이 부른 도구를 처리한다. */
  async function tools(turn: { calls: Calls; spoke: boolean }, retried: boolean): Promise<void> {
    const { calls } = turn;
    const lineKind = inputOf(calls, LINE_KIND).kind;
    if (lineKind) machine = lineKind === 'human' ? false : 'said';
    if (lineKind === 'voicemail' && !callOf(calls, END_CALL)) return finish({ outcome: 'voicemail', agreed: 'unclear' }, turn.spoke);
    if (lineKind === 'ars' && !callOf(calls, END_CALL)) {
      greeted = false;
      const last = { text: transcript.findLast((l) => l.speaker === 'other')?.text ?? '', voicedMs: 0, startTick: 0, endTick: 0, endedAt: clock.now(), sttMs: 0, over: null };
      return purpose(await introduce((await lineCheck(last)).heard));
    }
    if (callOf(calls, ASK_OWNER)) {
      const input = inputOf(calls, ASK_OWNER);
      const text = cleanQuestion(String(input.question ?? ''));
      const proposed = parseValues(input.proposed ?? {}, todayDate);
      if (!asksOtherTimeOnly(kind, text, terms, proposed, transcript.findLast((l) => l.speaker === 'other')?.text ?? '')) return askOwner(text, proposed);
      if (askedOtherTime) return finish({ outcome: 'not_done', agreed: 'no' }, false);
      askedOtherTime = true;
      // 모델이 같은 차례에 가게에 이미 물었으면 겹쳐 묻지 않는다.
      if (!(turn.spoke && asksQuestion(transcript.findLast((l) => l.speaker === 'pickle')?.text ?? ''))) await speak(OTHER_TIME_TEXT);
      return;
    }
    if (callOf(calls, CONFIRM_BACK)) {
      const values = parseValues(inputOf(calls, CONFIRM_BACK), todayDate);
      // 예약자 이름은 카드의 값이다. 빈 카드에 붙인 계정 이름은 빼고, 빠뜨린 이름은 채운다.
      if (values && terms.name === undefined && values.name === ownerName) delete values.name;
      const cardName = terms.name ?? (kind === 'cancel' ? existing?.name : undefined);
      if (values && values.name === undefined && cardName) values.name = cardName;
      if (values && values.items === undefined && terms.items) values.items = terms.items;
      confirmation.reset();
      if (values && canConfirm(kind, terms, existing, values)) return readBack(values);
      if (!retried) return tools(await model({ instruction: OUT_OF_TERMS, voice: true }), true);
      // 두 번 다 조건 밖이면 확정하지 않는다. 아무 말 없이 두지 않고 카드의 값을 되읽는다.
      if (transcript.at(-1)?.speaker !== 'other') return;
      const card = isBookingKind(kind) ? cardValues(kind, terms, existing) : null;
      if (card) return readBack(card);
      const next = stopgap(transcript.at(-1)!.text, 'out_of_terms');
      if (next) return void (await speak(next));
      for (const l of laterLines()) await speak(l, 'solid');
      return finish(GIVEN_UP, true);
    }
    if (callOf(calls, END_CALL)) return finish(inputOf(calls, END_CALL), turn.spoke);
  }

  /** 지금 상대의 답을 기다리는 말이 카드의 조건이 되는지 묻는 용건이다. */
  let offered = false;
  /** 물은 것의 답을 잇달아 못 얻은 횟수. */
  let misses = 0;
  /** 답을 못 들은 채 끝낸다. */
  let unheard = false;

  /** 상대에게 내 번호를 말했는가. */
  const numberSaid = () => !!myNumber && transcript.some((l) => l.speaker === 'pickle' && l.text.replace(/\D/g, '').includes(myNumber));

  /** 끼어들기로 끝까지 읽지 못한 되읽기. `again` 이면 이미 한 번 더 읽은 것이다. */
  let unread: { values: ConfirmValues; text: string; again: boolean } | null = null;

  const readBackTimes = new Map<string, number>();

  /** 서버가 만든 되읽기 문장을 튼다. 끝까지 틀었을 때만 확정의 첫 조건이 선다. */
  async function readBack(values: ConfirmValues): Promise<void> {
    const text = fixedReadBack(values);
    const times = readBackTimes.get(text) ?? 0;
    // 더 읽어 달라는 것은 거절하고 확정 없이 끝낸다.
    if (times >= READ_BACK_MAX) return finish({ outcome: 'done', agreed: 'unclear' }, false);
    readBackTimes.set(text, times + 1);
    confirmation.reset();
    ownerSaid.push(spokenWhen(values.date, values.time));
    const again = unread?.text === text;
    unread = null;
    // 만들면서 틀면 문장 중간이 빌 수 있어 다 만든 뒤 튼다. 만들지 못하면 `speak` 가 그때 만든다.
    await voice(text).catch((e: unknown) => logErrorKind('voice_phone_prepare_failed', { phoneCallId }, e));
    if (await speak(text, 'readback')) {
      confirmation.readBack(values, tick());
      // 답과 상관없는 되읽기는 답을 전한 말이 아니다.
      if (owed?.a && (owed.a.agreed || mayCarryAnswer(text, owed.a.told))) await deliver(text);
    } else {
      unread = { values, text, again };
    }
  }

  /**
   * 끊긴 되읽기 뒤에 들린 말. 끼어든 「네」는 다 듣지 않은 조건에 대한 답이 아니라서 모델에게 보내지 않고 한 번 더 읽는다.
   * 두 번째도 끊기면 확정 없이 끝낸다. 아니라는 말·다른 값이면 false(모델이 답한다).
   */
  async function readAgain(u: Utterance): Promise<boolean> {
    if (!unread) return false;
    const reply = await classify(unread.text, u.text);
    if (reply === 'no' || reply === 'change') {
      unread = null;
      return false;
    }
    if (reply === 'hold') await speak(HOLD_TEXT);
    else if (unread.again) await finish({ outcome: 'done', agreed: 'unclear' }, false);
    else await readBack(unread.values);
    return true;
  }

  /** 「연락은 이 번호가 아니라」를 말했다. */
  let redirected = false;

  /** 통화를 마무리한다. 돌아오지 않는다. */
  async function finish(said: Record<string, unknown>, spoke: boolean): Promise<never> {
    // 거절인지는 거절 분류로 정한다. 자동 안내·음성 사서함에는 차단도 말도 없다.
    let input = said;
    if (endOutcome(input.outcome) === 'refused') {
      const heard = transcript.filter((l) => l.speaker === 'other').map((l) => l.text).slice(-3);
      // 분류하지 못하면 사람에게서 들은 모델의 판단을 따른다.
      const refused = machine !== 'said' && ((await classifyRefusal(heard)) ?? !machine);
      if (refused) machine = false;
      else input = machine ? { outcome: 'ars_failed', agreed: 'unclear' } : { outcome: 'not_done', agreed: 'unclear' };
    }
    endedWith = input;
    const outcome = endOutcome(input.outcome);
    if (outcome === 'refused') {
      refusedLine = true;
      await block(transcript.findLast((l) => l.speaker === 'other')?.text ?? null);
      await speak(REFUSED_TEXT, 'solid');
    } else if (outcome === 'identity_required') {
      if (greeted) await speak(IDENTITY_TEXT, 'solid');
    } else if (outcome !== 'voicemail' && outcome !== 'ars_failed') {
      // 남겨 달라고 한 번호는 상대가 묻지 않아도 끝인사 전에 한 번 말한다.
      if (outcome === 'done' && isBookingKind(kind) && confirmation.confirmed && myNumber) {
        // 이 번호는 받지 못하므로 남겨 달라는 부탁이 없어도 말한다.
        await speak(`연락은 이 번호가 아니라 ${formatPhoneNumber(myNumber)}번으로 주세요.`, 'solid');
        redirected = true;
        spoke = false;
      } else if (outcome === 'done' && isBookingKind(kind) && confirmation.confirmed && !transcript.some((l) => l.speaker === 'pickle' && l.text.includes('받지 못'))) {
        // 상대가 발신 번호로 연락할 수 있다고 알고 끊지 않게 한다.
        await speak(NO_CONTACT_TEXT, 'solid');
        spoke = false;
      } else if (outcome === 'done' && !isBookingKind(kind) && phone!.leaveNumber && myNumber && !numberSaid()) {
        await speak(`연락처는 ${formatPhoneNumber(myNumber)}입니다.`, 'solid');
        spoke = false;
      }
      if (!spoke) await speak(REAL_BYE_TEXT, 'solid');
    }
    // 끝인사까지의 상대 말도 같은 분류기로 본다.
    await ear.idle();
    const rest = ear.take();
    if (rest) await weigh(rest);
    return end({ kind: 'result', result: realResult(kind, input, confirmation.confirmed, todayDate) });
  }

  /** 번호를 물었는지와 다시 걸어 달라는 줄. 상대의 말이 없거나 분류하지 못했으면 null. */
  async function classifyContact(): Promise<PhoneContact | null> {
    if (!transcript.some((l) => l.speaker === 'other')) return null;
    try {
      const lines = transcript.map((l, i) => ({ n: i + 1, speaker: l.speaker === 'pickle' ? ('pickle' as const) : ('other' as const), text: l.text }));
      return await classifyPhoneContact(router(), { lines }, AbortSignal.timeout(MODEL_DEADLINE_MS));
    } catch (e) {
      logErrorKind('voice_phone_classify_failed', { phoneCallId }, e);
      return null;
    }
  }

  /** 거절인가. 분류하지 못했으면 null. */
  async function classifyRefusal(heard: string[]): Promise<boolean | null> {
    if (!heard.length) return null;
    try {
      return await classifyPhoneRefusal(router(), heard, AbortSignal.timeout(MODEL_DEADLINE_MS));
    } catch (e) {
      logErrorKind('voice_phone_classify_failed', { phoneCallId }, e);
      return null;
    }
  }

  /** 차단 목록에 넣는다. 사람인 통화에서만 부른다. */
  async function block(evidence: string | null): Promise<void> {
    if (!phone!.number || !deps.realPhone) return;
    await blockPhoneNumber(db, phone!.numberHash ?? phoneNumberHash(phone!.number, deps.realPhone.numberHashKey), evidence, deps.now());
  }

  interface Question {
    id: string;
    answered: boolean;
    /** 답이 「그렇게 해요」면 바뀔 조건. */
    proposed: PhoneTerms | null;
    closing?: Promise<string | null>;
  }
  let question: Question | null = null;
  /** 이 통화에서 올린 질문의 값과 받은 답. 같은 값은 다시 올리지 않는다. */
  interface Answer {
    question: string;
    agreed: boolean;
    told: string;
    withheld: boolean;
    /** 상대에게 말했다. */
    delivered: boolean;
  }
  const answers = new Map<string, Answer>();
  let repeating = false;
  /** 제때 받았고 아직 상대에게 전하지 못한 답. 통화가 끝날 때까지 남으면 새 확인 카드가 된다. */
  let owed: { questionId: string; answer: string; proposed: PhoneTerms | null; a?: Answer; again?: boolean } | null = null;

  /** 채팅에 남기는 답의 처리. */
  const tell = (questionId: string, text: string) =>
    postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId: `phone-told:${questionId}` }).catch((e: unknown) => logErrorKind('voice_phone_answer_lost', { phoneCallId }, e));
  /** 주인이 적은 말. 옮기지 않았으면 전할 답 그대로다. */
  const ownWords = async (o: NonNullable<typeof owed>) => (await phoneAnswerOwnWords(db, { userId, questionId: o.questionId }).catch(() => null)) ?? o.answer;

  /** 답을 담아 상대에게 실제로 한 말을 남긴다. 말하기 전에는 전했다고 하지 않는다. */
  async function deliver(spoken: string): Promise<void> {
    if (!owed) return;
    const done = owed;
    owed = null;
    if (done.a) done.a.delivered = true;
    const own = await ownWords(done);
    await tell(done.questionId, own === spoken || own === AGREE_ANSWER ? `통화에서 「${spoken}」라고 말했어요.` : `「${own}」 답을 받아 통화에서 「${spoken}」라고 말했어요.`);
  }

  /**
   * 답 창을 닫고 그때까지 제때 들어온 답을 준다. 뒤의 답은 늦은 답이다. 질문 하나에 한 번만 돈다.
   * 제때 답은 API 가 전화를 `active` 로 돌려 두므로, 여기서 `waiting_owner` 를 돌렸으면 답이 없는 것이다.
   */
  function closeQuestion(q: Question): Promise<string | null> {
    return (q.closing ??= (async () => {
      const done = await db.transaction(async (tx) => {
        const flipped = await tx.update(phoneCalls).set({ status: 'active' }).where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.status, 'waiting_owner'))).returning({ id: phoneCalls.id });
        const envs = await closePhoneAnswerWindow(tx, { userId, phoneCallId, now: deps.now() });
        const [row] = await tx.select({ answer: phoneQuestions.answer }).from(phoneQuestions).where(eq(phoneQuestions.id, q.id));
        return { envs, answer: flipped.length ? null : (row?.answer ?? null) };
      });
      if (done.answer !== null) owed = { questionId: q.id, answer: done.answer, proposed: done.answer === AGREE_ANSWER ? q.proposed : null };
      for (const env of done.envs) await publishEnvelope(redis, userId, env);
      return done.answer;
    })());
  }

  /**
   * 새 확인 카드를 올려 다시 걸 수 있게 한다. 다시 걸 수 없는 번호면 [blocked] 만 한다.
   * 걸지는 사용자가 카드에서 정하고 허락·한도는 첫 전화와 같다.
   */
  async function redial(o: { answer?: string; proposed?: PhoneTerms; warning?: string; blocked?: (tx: DbExecutor) => Promise<Envelope[]> }): Promise<void> {
    const at = deps.now();
    const done = await db.transaction(async (tx) => {
      const [current] = await tx.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
      if (!current || current.deletedAt) return null;
      const [blocked] = current.numberHash ? await tx.select().from(phoneBlocks).where(eq(phoneBlocks.numberHash, current.numberHash)).limit(1) : [];
      if (blocked) return { again: null, envs: (await o.blocked?.(tx)) ?? [] };
      const again = await insertPhoneRedial(tx, { userId, phone: current, at, ...(o.answer ? { answer: o.answer } : {}), ...(o.proposed ? { proposed: o.proposed } : {}), ...(o.warning ? { warning: o.warning } : {}) });
      return { again: again.phoneCallId, envs: again.envs };
    });
    if (!done) return;
    for (const env of done.envs) await publishEnvelope(redis, userId, env);
    if (done.again) await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId: done.again, status: 'awaiting_approval' });
  }

  /** 전하지 못한 답을 새 확인 카드로 옮긴다. 다시 걸 수 없는 번호면 전하지 못했다고 남긴다. */
  const carryOver = (o: NonNullable<typeof owed>): Promise<void> =>
    redial({
      answer: o.answer,
      ...(o.proposed ? { proposed: o.proposed } : {}),
      blocked: (tx) => patchPhoneQuestionCard(tx, { userId, questionId: o.questionId, ops: [{ op: 'replace', path: '/doneText', value: `${UNDELIVERED_TEXT}\n내 답: ${o.answer}` }] }),
    });

  /** 주인의 답을 상대에게 전한다. 제안에 동의했으면 서버의 되읽기로, 그 밖에는 모델이 잇는다. */
  async function relay(question: string, a: Answer): Promise<void> {
    const values = a.agreed ? cardValues(kind, terms, existing) : null;
    if (values) return readBack(values);
    const answer = await model({ instruction: `[주인의 답] ${question}\n${a.told}\n상대에게 이 답에 따라 이어 말합니다. 같은 것을 주인에게 다시 묻지 않습니다.`, voice: true, relaying: true });
    if (owed?.a === a) {
      // 인사·「확인해 볼게요」·정해진 말은 답을 전한 것이 아니다. 뒤 문장에서 끼어들어도 끝까지 나간 문장은 전한 것이다.
      const fixed = [QUESTION_LIMIT_TEXT, GO_ON_TEXT, BLOCKED_TEXT, REAL_CHECK_TEXT, REAL_WAIT_TEXT];
      const spoken = answer.full.filter((l) => !fixed.includes(l) && !isCourtesy(l) && !isCheckAck(l) && !defersAnswer(l) && mayCarryAnswer(l, a.told)).join(' ');
      if (a.withheld) {
        if (answer.spoke && !answer.cut) {
          const done = owed;
          owed = null;
          a.delivered = true;
          await tell(done.questionId, `「${await ownWords(done)}」 답은 상대에게 말할 수 없어 전하지 않았어요.`);
        }
      } else if (spoken && !answer.blocked) await deliver(spoken);
      // 모델이 말로 옮기지 못하면 받은 답을 그대로 말한다. 시키는 말은 상대에게 그대로 하지 않는다.
      else if (!answer.cut && !a.agreed && !callOf(answer.calls, CONFIRM_BACK) && !ORDERS.test(a.told)) {
        const told = await forThem(a.told);
        if (told && (await speak(told))) await deliver(told);
      }
    }
    // 방금 전한 답의 물음을 같은 차례에 다시 올리지 않는다.
    await tools({ calls: a.delivered ? answer.calls.filter((c) => c.name !== ASK_OWNER) : answer.calls, spoke: answer.spoke }, false);
  }

  async function askOwner(asked_: string, proposed: ConfirmValues | null): Promise<void> {
    const text = fixWeekdays(asked_, todayDate);
    if (!text) return;
    const wanted = proposed && Object.keys(proposed).length ? mergeProposed(terms, proposed) : null;
    const key = wanted ? JSON.stringify(Object.entries(wanted).sort(([a], [b]) => a.localeCompare(b))) : text.replace(/[^\p{L}\p{N}]/gu, '');
    let before = answers.get(key);
    // 값을 제안한 물음이 아니면 말만 바꿔 다시 묻는 것인지 본다.
    if (!before && !wanted && answers.size) {
      const done = [...answers.values()];
      const same = await classifyPhoneSameQuestion(router(), { answered: done.map((a) => a.question), question: text }, AbortSignal.any([ended.signal, AbortSignal.timeout(MODEL_DEADLINE_MS)])).catch((e: unknown) => {
        logErrorKind('voice_phone_classify_failed', { phoneCallId }, e);
        return -1;
      });
      before = done[same];
    }
    if (before) {
      // 전한 뒤 상대가 다시 말하지 않았으면 더 할 말이 없다.
      if (before.delivered && transcript.at(-1)?.speaker !== 'other') return;
      if (repeating) {
        if (transcript.at(-1)?.speaker === 'other') await speak(QUESTION_LIMIT_TEXT);
        return;
      }
      repeating = true;
      try {
        return await relay(text, before);
      } finally {
        repeating = false;
      }
    }
    if (asked >= MAX_QUESTIONS) {
      await speak(QUESTION_LIMIT_TEXT, 'solid');
      return end({ kind: 'result', result: { outcome: 'needs_owner', agreed: 'unclear' } });
    }
    asked += 1;
    confirmation.reset();
    const merged = mergeProposed(terms, proposed ?? {});
    const changed = offersAgree(kind, text, terms, existing, proposed ?? {});
    const shown = changed ? `${text}\n${AGREE_ANSWER}: ${spokenTerms(merged)}` : text;
    // 동의하면 바로 되읽을 수 있게 미리 만든다.
    // 묻는 카드는 사용자의 말로 보인다.
    const inOwnerWords = (await forOwner(shown)) ?? shown;
    const then = changed ? cardValues(kind, merged, existing) : null;
    if (then) void voice(readBackText(kind, then)).catch((e: unknown) => logErrorKind('voice_phone_prepare_failed', { phoneCallId }, e));
    const id = randomUUID();
    const envs = await db.transaction(async (tx) => {
      const [row] = await tx.update(phoneCalls).set({ status: 'waiting_owner' }).where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.status, 'active'))).returning({ id: phoneCalls.id });
      if (!row) return null;
      await tx.insert(phoneQuestions).values({ id, phoneCallId, question: inOwnerWords, createdAt: deps.now() });
      return insertPhoneQuestionCard(tx, { userId, phoneCallId, questionId: id, question: inOwnerWords, real: { name: phone!.label, answerBy: new Date(deps.now().getTime() + REAL_PHONE_LIMITS.ownerAnswerMs).toISOString() }, ...(changed ? { proposed: merged } : {}) });
    });
    if (!envs) return;
    const asking: Question = { id, answered: false, proposed: changed ? merged : null };
    question = asking;
    for (const env of envs) await publishEnvelope(redis, userId, env);
    await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status: 'waiting_owner' });
    // 알림은 worker 가 보낸다.
    await deps.queues.phone.add('call', { phoneCallId, userId }, { jobId: `phone-ask-${id}` });

    let expired = false;
    const expire = () => {
      expired = true;
      ear.wake();
    };
    // 시한 직전에 들어온 답은 API 가 검사하는 동안 잠깐 더 기다린다.
    let cancel = after(REAL_PHONE_LIMITS.ownerAnswerMs, () => {
      void redis.exists(phoneAnsweringKey(phoneCallId)).then((answering) => {
        if (over) return;
        if (answering) cancel = after(ANSWER_GRACE_MS, expire);
        else expire();
      }, expire);
    });
    await speak(REAL_CHECK_TEXT);
    let waited = false;
    while (!expired && !asking.answered) {
      const u = await next(null, () => expired || asking.answered);
      if (u && !waited && !asking.answered) {
        waited = true;
        await speak(REAL_WAIT_TEXT);
      }
    }
    cancel();
    const answer = await closeQuestion(asking);
    question = null;
    if (answer === null) {
      // 질문 카드는 열어 둔다(명세 14 §8.5).
      await speak(REAL_LATER_TEXT, 'solid');
      if (isBookingKind(kind)) await speak(NO_BOOKING_YET_TEXT, 'solid');
      return end({ kind: 'result', result: { outcome: 'needs_owner', agreed: 'unclear' } });
    }
    let told: string;
    let withheld = false;
    if (answer === AGREE_ANSWER && changed) {
      terms = merged;
      ownerSaid.push(spokenTerms(terms));
      await db.update(phoneCalls).set({ terms }).where(eq(phoneCalls.id, phoneCallId));
      told = `${AGREE_ANSWER}. 확정해도 되는 조건이 바뀌었습니다: ${spokenTerms(terms)}`;
    } else {
      withheld = answer.includes('[가림]') || asksForSecret(answer) || isSecretFact(answer);
      // 번호는 늦은 답처럼 가리고 나머지를 전한다.
      const open = maskNumberLike(answer);
      if (!withheld) ownerSaid.push(open);
      told = withheld ? '(이 답은 상대에게 말할 수 없습니다)' : open;
    }
    const a: Answer = { question: text, agreed: answer === AGREE_ANSWER && changed, told, withheld, delivered: false };
    answers.set(key, a);
    // `closeQuestion` 이 적은 받은 답에 잇는다.
    const received = owed as { a?: Answer } | null;
    if (received) received.a = a;
    await relay(text, a);
  }

  /** 우리가 마지막으로 한 말이 물음이면 그 말. */
  function lastAsked(): string | null {
    const last = transcript.at(-1);
    return last?.speaker === 'pickle' && asksQuestion(last.text) ? last.text : null;
  }

  /** 우리가 마지막 차례에 한 말 가운데 다시 들려줄 끝의 두 문장. */
  function lastSaid(): string[] {
    const fillers = [HOLD_TEXT, HELLO_CHECK_TEXT, SAY_AGAIN_TEXT, REAL_CHECK_TEXT, REAL_WAIT_TEXT, GO_ON_TEXT];
    const from = transcript.findLastIndex((l) => l.speaker === 'other') + 1;
    return transcript.slice(from).map((l) => l.text).filter((t) => !fillers.includes(t) && !isCourtesy(t)).slice(-2);
  }

  /**
   * 상대의 다음 말. 침묵 규칙은 여기 한 곳이다(주인의 답·ARS 를 기다리는 시한은 따로 있다).
   * 우리 말 뒤에 조용하면 「여보세요?」와 마지막 말을 다시 하고, 한 번 더 부른 뒤 인사하고 끊는다(돌아오지 않는다).
   * 상대가 기다려 달라고 했거나 사람이 아니면 재촉하지 않는다.
   */
  async function listen(): Promise<Utterance> {
    const last = transcript.at(-1);
    const theirs = transcript.findLast((l) => l.speaker === 'other')?.text ?? '';
    if (machine || last?.speaker !== 'pickle' || last.text === HOLD_TEXT || asksToWait(theirs)) {
      const u = await next(REAL_TIMING.idleMs);
      if (u) return u;
      cause = 'idle';
      return end({ kind: 'cut' });
    }
    const asked = lastAsked();
    const again = lastSaid();
    let u = await next(asked ? REAL_TIMING.askedMs : REAL_TIMING.quietMs);
    if (u) return u;
    await speak(HELLO_CHECK_TEXT);
    const values = asked && kind !== 'tell' ? confirmation.readValues : null;
    if (values) await readBack(values);
    else for (const line of again) await speak(line);
    u = await next(REAL_TIMING.askedMs);
    if (u) return u;
    await speak(HELLO_CHECK_TEXT);
    u = await next(REAL_TIMING.askedMs);
    if (u) return u;
    cause = 'idle';
    // 결과는 인사보다 먼저 정한다: 인사 뒤에 끊긴 통화는 도중에 끊긴 것이 아니다.
    return finish({ outcome: confirmation.pending ? 'done' : 'not_done', agreed: 'unclear' }, false);
  }

  /** 본인에게 거는 정해 둔 전화를 그만 걸라고 했다. 예약을 끌지 대화에서 묻는다. */
  async function askWakeOff(): Promise<void> {
    refusedLine = true;
    await postMessage(db, redis, { userId, role: 'pickle', kind: 'text', body: { text: WAKE_OFF_TEXT }, clientId: `wake-off:${phoneCallId}` });
  }

  /** 본인에게 거는 정해 둔 전화: 할 말을 하고, 대답이 없으면 한 번 더 말한 뒤 끊는다. */
  async function wake(first: Utterance | null): Promise<never> {
    const text = wakeText(phone!.purpose);
    let heard = first;
    let spoke = !!first;
    for (let said = 0; said < 2; said++) {
      // 음성 사서함이거나 그만 걸라고 하면 그대로 끝낸다. 거절한 번호에는 다시 걸지 않는다.
      if (heard && hasAnnounceMarker(heard.text)) return finish({ outcome: 'voicemail', agreed: 'unclear' }, false);
      // 본인의 말이다: 차단하지 않고 이 통화만 끝낸다.
      if (heard && (await classifyRefusal([heard.text]))) {
        await askWakeOff();
        break;
      }
      if (said === 1 && heard) break;
      ear.skip();
      await speak(text, 'solid');
      heard = await next(REAL_TIMING.afterCheckMs);
      spoke ||= !!heard;
    }
    await speak(WAKE_BYE_TEXT, 'solid');
    // 아무 말도 없었으면 말없는 음성 사서함일 수 있어 받은 것으로 적지 않는다.
    return end({ kind: 'result', result: { outcome: spoke ? 'done' : 'voicemail', agreed: 'unclear' } });
  }

  async function talk(): Promise<never> {
    const first = await next(REAL_TIMING.firstWordMs);
    if (terms.wake) return wake(first);
    await purpose(await introduce(first));
    for (;;) {
      await converse(await listen());
      if (stuck) await finish({ outcome: confirmation.pending ? 'done' : 'not_done', agreed: 'unclear' }, false);
    }
  }

  // ---- 끝 ----

  /** INVITE 를 이 작업이 보냈다. 보낸 쪽과, 보내지 않았고 아무도 보내지 않은 때에만 분을 정산한다. */
  let dialedHere = false;
  /** 우리가 끊는 까닭. 없으면 끝난 꼴에서 정한다. */
  let cause: string | null = null;
  let answeredAt: number | null = null;
  let ending: Promise<void> | null = null;

  /** 통화를 끝낸다. 흐름 안에서 부르면 돌아오지 않는다. */
  async function end(how: Ending): Promise<never> {
    await close(how);
    throw new Over();
  }

  function close(how: Ending): Promise<void> {
    return (ending ??= (async () => {
      over = true;
      ended.abort();
      turn = null;
      made.clear();
      cancelAll();
      ear.wake();
      // 우리가 건 전화를 우리가 끊는다. 오간 말·번호·이름은 적지 않는다.
      if (dialedHere && !gone && how.kind !== 'unanswered') {
        const reason = cause ?? (how.kind === 'result' ? how.result.outcome : how.kind === 'external' ? 'stopped' : how.kind);
        console.warn(JSON.stringify({ event: 'voice_phone_hangup', phoneCallId, reason }));
      }
      try {
        await line?.hangup();
        await writes;
        // 받은 답은 통화에 반영됐거나 새 확인 카드가 된다.
        if (question) await closeQuestion(question).catch((e: unknown) => logErrorKind('voice_phone_answer_lost', { phoneCallId }, e));
        if (owed) {
          const lost = owed;
          await tell(lost.questionId, `「${await ownWords(lost)}」 답은 통화에서 전하지 못했어요.`);
          if (!confirmation.confirmed) await carryOver(lost).catch((e: unknown) => logErrorKind('voice_phone_answer_lost', { phoneCallId }, e));
        }
        const now = deps.now();
        const seconds = answeredAt === null ? 0 : Math.max(1, Math.ceil((now.getTime() - answeredAt) / 1000));
        if (how.kind === 'result' && (kind === 'ask' || kind === 'tell') && !how.result.heard && (how.result.outcome === 'done' || how.result.outcome === 'not_done')) {
          const heard = answerHeard({ label: phone!.label, said: transcript });
          if (heard) how.result.heard = heard;
        }
        const [mine] = await db.select({ dialedAt: phoneCalls.dialedAt }).from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
        if (dialedHere || !mine?.dialedAt) {
          await settlePhoneUsage(db, { callId, answeredSeconds: seconds, now });
          await db.update(phoneCalls).set({ connectedSeconds: seconds }).where(eq(phoneCalls.id, phoneCallId));
        }
        if (how.kind === 'external') return;
        const unanswered = how.kind === 'unanswered' ? how.result : null;
        const failed = how.kind === 'failed' || unanswered?.kind === 'failed';
        const result: PhoneResult = how.kind === 'result' ? how.result : endedWith ? realResult(kind, endedWith, confirmation.confirmed, todayDate) : { outcome: 'cut', agreed: 'unclear' };
        if (phone!.leaveNumber || redirected) result.numberLeft = numberSaid();
        // 사람과 말한 통화에만 다시 연락해 달라는 말과 번호를 물은 것이 있다.
        const talked = !terms.wake && !['refused', 'wrong_number', 'voicemail', 'ars_failed', 'no_speech'].includes(result.outcome);
        if (talked) {
          const contact = await classifyContact();
          const callback = callbackWords(transcript, contact?.callbackLines);
          if (callback) result.callback = callback;
          // 분류하지 못했을 때만 낱말로 본다.
          // 분류가 그렇다고 해도 상대의 말에 번호·연락할 곳 이야기가 없으면 묻지 않은 것이다.
          const theirs = transcript.filter((l) => l.speaker === 'other').map((l) => l.text);
          const asked = contact ? contact.numberAsked && theirs.some(mentionsContact) : theirs.some(asksForNumber);
          if (isBookingKind(kind) && !myNumber && !confirmation.confirmed && asked) {
            result.numberAsked = true;
            // 옛 앱에서도 「안 된다고 했어요」로 보이지 않는다.
            result.agreed = 'unclear';
          }
        }
        if (unheard) result.unanswered = true;
        // 결과에 남는 상대의 말은 사용자의 말로 보인다.
        if (result.heard) {
          const within = !!result.callback && result.heard.includes(result.callback);
          result.heard = (await forOwner(result.heard)) ?? result.heard;
          if (within) result.callback = result.heard;
        }
        if (result.callback && result.callback !== result.heard) result.callback = (await forOwner(result.callback)) ?? result.callback;
        const [row] = await db
          .update(phoneCalls)
          .set({
            endedAt: now,
            ...(unanswered
              ? { status: unanswered.kind, ...(unanswered.kind === 'failed' && unanswered.reason === 'unknown_number' ? { outcome: 'wrong_number' as const } : {}), ...(unanswered.kind === 'declined' && unanswered.busy ? { outcome: 'busy' as const } : {}) }
              : failed
                ? { status: 'failed' as const }
                : { status: 'completed' as const, outcome: result.outcome, result }),
          })
          .where(and(eq(phoneCalls.id, phoneCallId), inArray(phoneCalls.status, ['dialing', 'active', 'waiting_owner'])))
          .returning({ status: phoneCalls.status });
        if (row) await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status: row.status });
        if (row?.status === 'completed' && (result.numberAsked || result.callback)) {
          await redial({ warning: result.numberAsked ? REDIAL_NUMBER_WARNING : REDIAL_CALLBACK_WARNING }).catch((e: unknown) => logErrorKind('voice_phone_redial_failed', { phoneCallId }, e));
        }
        await closeCall({ db, redis }, callId, failed ? 'voice_unavailable' : 'user', now.getTime());
      } finally {
        void (hearing as Promise<SttSession> | null)?.then((s) => s.close(), () => {});
        settle();
      }
    })());
  }

  /** 음성·모델 장애: 사과하고 끊는다. */
  async function abandon(): Promise<void> {
    if (over) return;
    if (answeredAt === null) return close({ kind: 'failed' });
    cause = 'failure';
    try {
      await speak(SORRY_TEXT, 'solid');
    } catch {
      // 사과도 내지 못한다.
    }
    await close({ kind: 'cut' });
  }

  /** 잡은 분이 다 됐다: 하던 말을 멈추고 마무리 말을 한 뒤 끊는다. */
  async function timeUp(): Promise<void> {
    wrapping = true;
    cause = 'time_up';
    playback?.abort();
    try {
      // 마무리 말을 내는 동안 온 답은 늦은 답이다.
      if (question) await closeQuestion(question);
      if (!machine) await speak(TIME_UP_TEXT, 'solid');
    } catch {
      // 상대가 먼저 끊었거나 말을 내지 못한다.
    }
    await close({ kind: 'cut' });
  }

  /** 상대가 먼저 끊었다. 마지막 말까지 받아 적고 거절인지 한 번 본다(명세 14 §8.4). */
  async function hungUp(): Promise<void> {
    await ear.flush();
    await ear.idle();
    const heard = transcript.filter((l) => l.speaker === 'other').map((l) => l.text).slice(-3);
    if (machine !== 'said' && !refusedLine && (await classifyRefusal(heard))) {
      if (terms.wake) {
        await askWakeOff();
        return close({ kind: 'result', result: { outcome: 'done', agreed: 'unclear' } });
      }
      await block(heard.at(-1)!);
      return close({ kind: 'result', result: { outcome: 'refused', agreed: 'unclear' } });
    }
    // 모델이 이미 끝낸 통화는 그 결과가 남는다.
    if (endedWith) return close({ kind: 'cut' });
    await close({ kind: 'result', result: await endingByPeer() });
  }

  /** 상대가 끊은 통화의 결과를 오간 말로 정한다. 확정은 하지 않는다(명세 14 §8.4). */
  async function endingByPeer(): Promise<PhoneResult> {
    const lines = transcript.map((l, i) => ({ n: i + 1, speaker: l.speaker, text: l.text }));
    const others = lines.filter((l) => l.speaker === 'other');
    const heardAs = (text: string) => maskNumberLike(text);
    const last = others.at(-1);
    const unknown: PhoneResult = { outcome: 'cut', agreed: 'unclear', endedBy: 'other', ...(introduced ? {} : { early: true }), ...(last ? { heard: heardAs(last.text) } : {}) };
    if (!introduced || !last || machine) return unknown;
    try {
      const ending = await classifyPhoneEnding(router(), { kind, purpose: phone!.purpose, lines }, AbortSignal.timeout(MODEL_DEADLINE_MS));
      const line = others.find((l) => l.n === ending.line) ?? last;
      const base = { agreed: 'unclear' as const, endedBy: 'other' as const, heard: heardAs(line.text) };
      if (ending.result === 'declined') return { ...base, outcome: 'not_done', agreed: 'no', ...(kind === 'ask' ? { answer: 'no' as const } : {}) };
      if (ending.result === 'answered') return { ...base, outcome: 'done', ...(kind === 'ask' ? { answer: ending.answer } : {}) };
    } catch (e) {
      logErrorKind('voice_phone_classify_failed', { phoneCallId }, e);
    }
    return unknown;
  }

  function crashed(e: unknown): void {
    if (e instanceof Over) return;
    logErrorKind('voice_phone_failed', { phoneCallId }, e);
    void abandon().catch((x: unknown) => logErrorKind('voice_phone_close_failed', { phoneCallId }, x));
  }

  // ---- 걸기 ----

  const line: PhoneLine | undefined = deps.sipLine?.(room);
  let peer = SipLine.identity(phoneCallId);
  let joined = false;
  let dialed: Promise<void> | null = null;
  let flow: Promise<void> | null = null;

  /** 울리는 동안 끊기를 다시 본다. */
  function watchRing(): void {
    after(RING_CHECK_MS, () => {
      if (joined) return;
      void poke();
      watchRing();
    });
  }

  async function dial(): Promise<void> {
    if (!line || !deps.realPhone) return close({ kind: 'unanswered', result: { kind: 'failed', reason: 'network' } });
    // INVITE 는 `dialed_at` 을 쓴 쪽만 보낸다. 작업이 다시 돌거나 늦게 집어도 한 번이다(명세 14 §7).
    if (!(await markPhoneDialed(db, { callId, now: deps.now() }, deps.realPhone.plan))) return close({ kind: 'external' });
    dialedHere = true;
    watchRing();
    prepare();
    const answer = await line.dial(
      { phoneCallId, userId, callId, room: callId, number: phone!.number ?? '', ringSeconds: REAL_PHONE_LIMITS.ringMs / 1000, maxSeconds: reservedMinutes * 60 },
      ended.signal,
    );
    if (over) return;
    if (answer.kind !== 'answered') {
      if (answer.kind === 'failed') console.warn(JSON.stringify({ event: 'voice_phone_dial_failed', phoneCallId, reason: answer.reason }));
      return close({ kind: 'unanswered', result: answer });
    }
    peer = answer.participantIdentity;
    await answered();
  }

  async function answered(): Promise<void> {
    const at = deps.now();
    const [row] = await db.update(phoneCalls).set({ status: 'active', answeredAt: at }).where(and(eq(phoneCalls.id, phoneCallId), eq(phoneCalls.status, 'dialing'))).returning({ id: phoneCalls.id });
    if (!row) return close({ kind: 'external' });
    answeredAt = at.getTime();
    await publishEvent(db, redis, userId, 'phone.changed', { phoneCallId, status: 'active' });
    if (over) return;
    joined = true;
    if (!(await activateCall({ db, redis }, callId, deps.now().getTime()))) return close({ kind: 'external' });
    // 잡은 분이 끝나기 전에 마무리한다(명세 14 §10.1).
    after(reservedMinutes * 60_000 - REAL_TIMING.wrapUpMs, () => void timeUp().catch(crashed));
    flow = talk().then(
      () => {},
      (e: unknown) => {
        if (e instanceof Gone) return hungUp().catch(crashed);
        crashed(e);
      },
    );
  }

  /** 전화 상태를 다시 읽고 할 일을 한다. 겹치지 않게 차례로 돈다. */
  async function step(): Promise<void> {
    if (over) return;
    const [now] = await db.select({ status: phoneCalls.status }).from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
    if (!now || over) return;
    if (now.status === 'dialing') {
      dialed ??= dial().catch(crashed);
      return;
    }
    if (now.status !== 'active' && now.status !== 'waiting_owner') return close({ kind: 'external' });
    // `active` 는 이 작업만 쓴다. 다른 작업이 건 것이면 다시 걸지 않는다.
    if (!joined && !dialed) return close({ kind: 'external' });
    if (question && !question.answered) {
      const [q] = await db.select({ status: phoneQuestions.status }).from(phoneQuestions).where(eq(phoneQuestions.id, question.id));
      if (q?.status === 'answered') {
        question.answered = true;
        ear.wake();
      }
    }
  }

  let poking: Promise<void> = Promise.resolve();
  function poke(): Promise<void> {
    poking = poking.then(step).catch(crashed);
    return poking;
  }

  const onStop = () => {
    void (async () => {
      // 재시작처럼 안내가 필요한 멈춤이면 사과하고 끊는다.
      if (typeof stop?.reason === 'string' && answeredAt !== null && !over) {
        playback?.abort();
        await speak(SORRY_TEXT, 'solid').catch(() => false);
      }
      await close({ kind: 'external' });
    })().catch((e: unknown) => logErrorKind('voice_phone_stop_failed', { phoneCallId }, e));
  };
  stop?.addEventListener('abort', onStop, { once: true });
  const unsubscribe = await deps.subscriber.subscribe(userId, (env) => {
    if (env.type === 'phone.changed' && (env.payload as { phoneCallId?: string }).phoneCallId === phoneCallId) void poke();
  });
  room.onAudio((pcm, identity) => {
    if (joined && !over && identity === peer) ear.hear(pcm);
  });
  room.onParticipant((identity, here) => {
    // SIP 은 다시 들어오지 않는다. 받기 전의 것은 `dial` 결과가 알린다.
    if (identity !== peer || here || over || !joined) return;
    gone = true;
    playback?.abort();
    ear.wake();
    // 거절 분류를 기다리지 않는다. 이제부터의 답은 늦은 답이다.
    if (question) void closeQuestion(question).catch(crashed);
  });
  try {
    if (stop?.aborted) onStop();
    else void poke();
    await finished;
    // 울리는 중에 끝났으면 참가자를 지울 때까지 방에 있는다.
    await dialed;
    await flow;
  } finally {
    stop?.removeEventListener('abort', onStop);
    await unsubscribe();
  }
}
