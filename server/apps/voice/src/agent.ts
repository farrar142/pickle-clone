// 통화 하나를 맡는다: 방에 들어가 양쪽이 모이면 듣고 말하고, 끝낼 일이 생기면 닫는다(명세 07 §4·§5).
import { errorKind } from '@pickle/agent';
import { and, eq } from 'drizzle-orm';
import { calls, cards, phoneCalls, pickles, tasks, users } from '@pickle/db';
import { activateCall, agentCallTimeout, closeCall, heartbeatCall, keepSample, postMessage, limitNow, usageSettings, type Subscriber, periodStopText } from '@pickle/events';
import { EDGE_LANGUAGE_VOICES, CALL_LIMITS, localize, maskCardNumbers, sttLanguage, type CallEndReason, type UsageSettings, type CallSettings } from '@pickle/protocol';
import { AGENT_IDENTITY, userIdentity, type PhoneLine, type RealtimeTransport, type RoomSession, type SpeechToText, type SttSession, type TextToSpeech } from '@pickle/voice';
import type { VoiceJob } from '@pickle/queues';
import { Conversation, PHRASES, type Clock } from './conversation.js';
import { joinMarks, recentMarks, type Marks } from '@pickle/core/base/marks.js';
import { promptMarks } from '@pickle/core/chat/promptState.js';
import { HISTORY_LIMIT } from '@pickle/core/chat/turn.js';
import { runPhoneSession, type PhoneSessionDeps } from './phoneSession.js';
import { ttsIn } from './spokenLanguage.js';
import { transcriber } from './transcriber.js';
import { FallbackTextToSpeech, sentenceKind, withVoice } from './tts.js';
import { CARD_TEXT } from '@pickle/core/phone/cardText.js';
import { meterCall } from './callTime.js';
import { USAGE_BYE_TEXT, USAGE_PERIOD_BYE_TEXT, type CallTurn, type CallTurnDeps } from './turn.js';
import type { SpeechDetector } from './vad.js';

export type AgentTransport = Pick<RealtimeTransport, 'createRoom' | 'join' | 'deleteRoom'>;

export interface AgentDeps extends CallTurnDeps {
  clock: Clock;
  transport: AgentTransport;
  /** 통화마다의 인식·합성. */
  speech(callId: string): { stt: SpeechToText; tts: TextToSpeech };
  detector(): SpeechDetector;
  turn: CallTurn;
  subscriber: Pick<Subscriber, 'subscribe'>;
  /** 시험(`/__dev/calls/{id}/say`)의 글. 켜지 않은 배포에는 없다. 돌려주는 함수로 그만 듣는다. */
  typed?: (callId: string, onText: (text: string) => void) => Promise<() => Promise<void>>;
  phrases: PhraseCache;
  /** 사용량 한도. 없으면 서버의 환경값. */
  usage?: UsageSettings;
  /** `CALLS_MAX_MINUTES` 를 밀리초로. 없으면 null. */
  callMaxMs?: number | null;
  /** 실제 전화의 회선. 회선 설정이 없는 서버에는 없다. */
  sipLine?(room: RoomSession): PhoneLine;
  /** 실제 전화의 플랜 한도와 번호 해시 키. */
  realPhone?: PhoneSessionDeps['realPhone'];
}

export const HEARTBEAT_MS = 10_000;
/** 한 에이전트가 함께 받는 앱 통화. */
const VOICE_JOBS_MAX = 1000;

/**
 * 에이전트가 함께 받는 job 수: 앱 통화와 실제 전화의 회선. 동시 통화 한도는 다시 띄우지 않고 바뀌므로(명세 24) 여기에 두지 않는다.
 * 한도는 거는 쪽(api·worker)이 막고, 기계의 자리는 게이트웨이와 LiveKit 이 막는다.
 */
export const voiceConcurrency = (settings: CallSettings): number => VOICE_JOBS_MAX + settings.phonePlan.lines;
/** 사용량이 다했을 때 하던 답을 기다리는 가장 긴 시간. */
const USAGE_CUT_GRACE_MS = 30_000;

async function synthAll(tts: TextToSpeech, voice: string | null, text: string, ended?: AbortSignal): Promise<Int16Array[]> {
  const out: Int16Array[] = [];
  const timeout = AbortSignal.timeout(20_000);
  for await (const f of tts.synth(text, voice, ended ? AbortSignal.any([ended, timeout]) : timeout)) out.push(f);
  // 끊긴 합성은 오류 없이 끝날 수 있다. 잘린 소리를 담지 않는다.
  ended?.throwIfAborted();
  if (!out.length) throw new Error('empty_phrase');
  return out;
}

/** 안내 말은 목소리별로 한 번 만들어 두고 통화끼리 나눠 쓴다(게이트웨이가 꺼져도 틀 수 있게). */
export class PhraseCache {
  private readonly made = new Map<string, Int16Array[]>();
  private queue: Promise<void> = Promise.resolve();

  /**
   * 급하지 않은 미리 만들기. 프로세스에서 한 번에 하나씩 만들고, 늦어도 통화의 합성을 갈아태우지 않는다.
   * `ended` 가 끊기면 그만둔다: `tts` 는 그 통화의 게이트웨이 자리를 쓰므로, 더 돌면 다음 통화가 429 를 받는다.
   */
  prepare(tts: TextToSpeech, voice: string | null, texts: string[], ended?: AbortSignal): Promise<void> {
    const ahead = tts instanceof FallbackTextToSpeech ? tts.outside : tts;
    for (const text of texts) {
      const key = `${voice ?? ''}\n${text}`;
      this.queue = this.queue.then(async () => {
        if (this.made.has(key) || ended?.aborted) return;
        try {
          this.made.set(key, await synthAll(ahead, voice, text, ended));
        } catch (e) {
          if (ended?.aborted) return;
          console.warn(JSON.stringify({ event: 'voice_phrase_prepare_failed', kind: sentenceKind(text), ...errorKind(e) }));
        }
      });
    }
    return this.queue;
  }

  /** 지금 들려줄 말. 아직 없으면 보통 문장처럼 만든다. mac 으로 갈아탄 통화는 mac 목소리로, 그것도 안 되면 만들어 둔 것을 튼다. */
  async get(tts: TextToSpeech, voice: string | null, text: string): Promise<Int16Array[]> {
    const switched = () => tts instanceof FallbackTextToSpeech && tts.switched;
    const key = `${voice ?? ''}\n${text}`;
    const ready = this.made.get(key);
    if (ready && !switched()) return ready;
    try {
      const frames = await synthAll(tts, voice, text);
      // mac 목소리는 바깥 목소리 자리에 담지 않는다.
      if (!switched()) this.made.set(key, frames);
      return frames;
    } catch (e) {
      if (ready) return ready;
      throw e;
    }
  }
}

async function reportPhone(deps: AgentDeps, userId: string, callId: string): Promise<void> {
  const [phone] = await deps.db.select({ id: phoneCalls.id }).from(phoneCalls).where(and(eq(phoneCalls.callId, callId), eq(phoneCalls.userId, userId)));
  if (phone) await deps.queues.phone.add('call', { phoneCallId: phone.id, userId }, { jobId: `phone-result-${phone.id}` });
}

/** `voice` 큐의 통화 하나. 통화가 끝나면 돌아온다. `shutdown` 이 끊기면 안내하고 닫는다. */
export async function runCall(deps: AgentDeps, job: VoiceJob, shutdown: AbortSignal): Promise<void> {
  const { db, redis, clock } = deps;
  const { callId, userId } = job;
  const [call] = await db.select({ kind: calls.kind, status: calls.status, createdAt: calls.createdAt }).from(calls).where(and(eq(calls.id, callId), eq(calls.userId, userId)));
  if (!call || call.status !== 'starting') return;
  const close = (reason: CallEndReason) => closeCall({ db, redis }, callId, reason, deps.now().getTime());

  let room: RoomSession & { onMuted?: (listener: () => void) => void };
  try {
    // 연습 전화의 방은 관리 키가 있는 여기서 만든다(명세 07 §9). 다른 통화의 방은 api 가 만들었다.
    if (call.kind === 'phone') await deps.transport.createRoom(callId);
    room = await deps.transport.join(callId, AGENT_IDENTITY);
  } catch (e) {
    console.error('[voice] 방에 들어가지 못했다', callId, errorKind(e));
    await close('agent_lost');
    if (call.kind === 'phone') await reportPhone(deps, userId, callId);
    return;
  }

  let finish!: (reason: CallEndReason | null, phrase?: string) => void;
  let finishing = false;
  const finished = new Promise<{ reason: CallEndReason | null; phrase?: string }>((resolve) => {
    finish = (reason, phrase) => {
      finishing = true;
      resolve({ reason, ...(phrase ? { phrase } : {}) });
    };
  });
  const cancels: Array<() => void> = [];
  let stopMeter = async () => {};
  const onShutdown = () => finish('restart', PHRASES.restart);
  shutdown.addEventListener('abort', onShutdown, { once: true });
  if (shutdown.aborted) onShutdown();

  let conversation: Conversation | null = null;
  // 이 통화의 작업이 누를 카드를 띄우면 한 번 말한다(명세 07 §6). 다른 것은 말하지 않는다.
  const announceCard = async (cardId: string) => {
    const [mine] = await db
      .select({ requestId: cards.requestId })
      .from(cards)
      .innerJoin(tasks, eq(cards.taskId, tasks.id))
      .where(and(eq(cards.id, cardId), eq(tasks.fromCallId, callId)));
    if (mine?.requestId) conversation?.notify(CARD_TEXT);
  };
  // api 가 끝낸 통화는 이벤트로 바로 알고, 놓치면 heartbeat 가 알아챈다.
  const unsubscribe = await deps.subscriber.subscribe(userId, (env) => {
    const p = env.payload as { callId?: string; status?: string; cardId?: string };
    if (env.type === 'call.changed' && p.callId === callId && p.status === 'ended') finish(null);
    if (env.type === 'card.created' && p.cardId) void announceCard(p.cardId).catch((e) => console.warn('[voice] 카드 안내 실패', errorKind(e)));
  });
  const beat = async () => {
    if (!(await heartbeatCall(db, callId, deps.now().getTime()))) finish(null);
  };
  let stopBeat = () => {};
  const loop = () => {
    stopBeat = clock.after(HEARTBEAT_MS, () => {
      void beat().catch((e) => console.warn('[voice] heartbeat 실패', errorKind(e)));
      loop();
    });
  };
  await beat();
  loop();

  const { stt, tts } = deps.speech(callId);
  // 열리는 중에 통화가 끝나도 닫는다. 닫지 않으면 게이트웨이의 자리가 남는다.
  let hearing: Promise<SttSession> | null = null;
  const over = new AbortController();
  // 대행 전화는 자기 말·결과를 스스로 맡는다. 여기서는 멈추라고만 알린다.
  const phoneStop = new AbortController();
  let phoneRun: Promise<void> | null = null;
  try {
    const [pickle] = await db.select({ voice: pickles.voice }).from(pickles).where(eq(pickles.userId, userId));
    const voice = pickle?.voice ?? null;
    if (call.kind === 'phone') {
      phoneRun = runPhoneSession({ ...deps, stt, tts: withVoice(tts, voice) }, { userId, callId }, room, phoneStop.signal).then(
        () => finish(null),
        (e) => {
          console.error('[voice] 대행 전화 실패', callId, errorKind(e));
          finish((e as { code?: string }).code === 'voice_unavailable' ? 'voice_unavailable' : 'agent_lost');
        },
      );
    } else {
      const [speaker] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
      const locale = speaker?.locale ?? 'ko';
      // 제 말의 목소리가 있는 언어는 듣기·말하기·정해 둔 문장을 그 말로 한다.
      const own = EDGE_LANGUAGE_VOICES[locale];
      const spoken = own ?? voice;
      const fixed = (text: string) => localize(locale, text);
      // 표에 없는 서버의 말은 옮겨서 읽는다.
      const said = ttsIn(tts, () => deps.router, locale, async (words) => words);
      void deps.phrases.prepare(tts, spoken, Object.values(PHRASES).map(fixed), over.signal);
      const open = (hearing = stt.open(sttLanguage(locale)));
      // 통화 한 번의 상한과 그 통화가 따르는 사용량 한도는 걸 때의 값이다(명세 24).
      const maxMinutes = await limitNow(db, 'callMaxMinutes', deps.callMaxMs == null ? null : deps.callMaxMs / 60_000);
      const callMaxMs = maxMinutes === null ? null : maxMinutes * 60_000;
      const settings = deps.usage ?? (await usageSettings(db));
      const bubble = async (n: number, role: 'user' | 'pickle', body: { text: string } & Record<string, unknown>, marks?: Marks, clean = false) => {
        const sampleOk = role === 'pickle' && clean && !marks?.tainted;
        const { message, created } = await postMessage(db, redis, { userId, role, kind: 'text', body, clientId: `call:${callId}:${n}${role === 'pickle' ? ':reply' : ''}`, sampleOk, ...marks });
        if (created && (role === 'user' || sampleOk)) await keepSample(db, userId, message.id, body.text, role);
        return message.id;
      };
      const talk = (conversation = new Conversation({
        clock,
        maxMs: callMaxMs,
        detect: deps.detector(),
        transcribe: transcriber(open, clock),
        synth: (text, signal) => said.synth(fixed(text), spoken, signal),
        play: (frames, signal) => room.play(frames, signal),
        phrase: (text) => deps.phrases.get(tts, spoken, fixed(text)),
        turn: (input) => deps.turn({ userId, callId, usage: settings, ...input }),
        // 긴 숫자는 저장하기 전에 가린다(명세 07 §9).
        saveUser: (n, text) => bubble(n, 'user', { text: maskCardNumbers(text), voice: { callId } }),
        saveReply: async (n, text, cut, clean) => void (await bubble(n, 'pickle', { text: maskCardNumbers(text), voice: { callId, ...(cut ? { cut: true } : {}) } }, joinMarks(await recentMarks(db, userId, HISTORY_LIMIT), await promptMarks(db, userId)), clean)),
        end: (reason, phrase) => finish(reason, phrase),
      }));

      const user = userIdentity(userId);
      let joined = false;
      let cancelLost = () => {};
      // `since` 부터 `limit` 이 지나면 그 상태의 시한 까닭으로 닫는다.
      const deadline = (status: 'starting' | 'active', since: number, limit: number) =>
        clock.after(Math.max(0, since + limit - deps.now().getTime()), () =>
          finish(agentCallTimeout({ kind: call.kind, status, createdAt: call.createdAt.getTime(), disconnectedAt: since }, since + limit)),
        );
      const cancelJoin = deadline('starting', call.createdAt.getTime(), CALL_LIMITS.joinMs);
      cancels.push(cancelJoin, () => cancelLost());
      const arrive = async () => {
        cancelLost();
        if (joined) return;
        joined = true;
        cancelJoin();
        if (!(await activateCall({ db, redis }, callId, deps.now().getTime()))) return finish(null);
        // 여기까지 오는 사이에 끝난 통화는 셈을 시작하지 않는다.
        if (finishing) return;
        if (settings.dailyUnits === 0) talk.start();
        else {
          const bye = async () => {
            const stop = await periodStopText(db, userId, deps.now(), settings);
            await finish('usage_exhausted', localize(locale, stop ? `${stop}\n${USAGE_PERIOD_BYE_TEXT}` : USAGE_BYE_TEXT));
          };
          stopMeter = meterCall({
            db,
            redis,
            clock,
            now: deps.now,
            userId,
            callId,
            settings,
            maxMs: callMaxMs,
            warn: () => void talk.say(localize(locale, PHRASES.warn)),
            // 하던 답은 마친다. 말이 이어지면 잠깐만 더 기다린다.
            exhausted: () => {
              cancels.push(clock.after(USAGE_CUT_GRACE_MS, bye));
              talk.whenIdle(bye);
            },
            maxed: () => finish('max_length'),
          });
        }
        open.catch((e) => {
          console.warn('[voice] 인식을 열지 못했다', errorKind(e));
          finish('voice_unavailable', PHRASES.unavailable);
        });
        if (deps.typed) {
          const off = await deps.typed(callId, (text) => talk.type(text));
          cancels.push(() => void off());
        }
      };
      const onArrive = () => void arrive().catch((e) => {
        console.error('[voice] 통화 시작 실패', callId, errorKind(e));
        finish('agent_lost');
      });
      room.onAudio((pcm, identity) => {
        if (joined && identity === user) void talk.hear(pcm);
      });
      room.onMuted?.(() => talk.muted());
      room.onParticipant((identity, here) => {
        if (identity !== user) return;
        if (here) return onArrive();
        cancelLost();
        cancelLost = deadline('active', deps.now().getTime(), CALL_LIMITS.reconnectMs);
      });
      if (room.participants().includes(user)) onArrive();
    }

    const { reason, phrase } = await finished;
    over.abort();
    for (const cancel of cancels) cancel();
    await stopMeter();
    await conversation?.stop(phrase);
    phoneStop.abort(phrase);
    await phoneRun;
    if (reason) await close(reason);
    // 결과 말풍선과 알림은 worker 가 낸다(누가 끝냈든 여기를 지난다).
    if (call.kind === 'phone') await reportPhone(deps, userId, callId);
  } catch (e) {
    console.error('[voice] 통화 실패', callId, errorKind(e));
    await close('agent_lost');
  } finally {
    over.abort();
    shutdown.removeEventListener('abort', onShutdown);
    stopBeat();
    void (hearing as Promise<SttSession> | null)?.then((s) => s.close(), () => {});
    await unsubscribe();
    await deps.transport.deleteRoom(callId).catch(() => {});
    await room.leave().catch(() => {});
  }
}
