// 걸어 온 전화 한 통(명세 14 §9): 울리는 방에 들어가 받고, 전할 말을 듣고, 닫는다.
// 사용자의 정보와 도구는 쓰지 않는다. 상대의 말은 `phone_inbound_lines` 에 남의 말로만 남는다.
import { and, eq, isNull } from 'drizzle-orm';
import { buildInboundPhoneContext, inboundPhoneToolSet, logErrorKind, pickRouter, streamAgentStep } from '@pickle/agent';
import { calls, phoneInbound, phoneInboundLines, phoneUsage } from '@pickle/db';
import { activateCall, closeCall, heartbeatCall, settlePhoneUsage } from '@pickle/events';
import { maskCardNumbers, type CallEndReason } from '@pickle/protocol';
import type { InboundVoiceJob } from '@pickle/queues';
import { AGENT_IDENTITY, type RoomSession, type SttSession } from '@pickle/voice';
import { createOutboundGuard } from '../peer/speaker.js';
import { HEARTBEAT_MS, type AgentDeps } from './agent.js';
import { Ear, type Utterance } from './realEar.js';
import { REAL_TIMING } from './realRules.js';
import { heardPart } from './text.js';
import { transcriber } from './transcriber.js';

export const INBOUND_GREETING = '안녕하세요, AI 비서예요. 통화 내용은 글로 남아요. 전하실 말씀을 해 주세요.';
export const INBOUND_FALLBACK = '전해 드릴게요. 더 전하실 말씀이 있으세요?';
export const INBOUND_BYE = '전해 드릴게요. 안녕히 계세요.';
export const INBOUND_HELLO = '여보세요?';

export const INBOUND_TIMING = {
  /** 방에 들어간 뒤 이 안에 연결되지 않으면 그만둔다. */
  answerMs: 30_000,
  /** 말이 없으면 한 번 부르고, 또 없으면 끊는다. */
  idleMs: 15_000,
} as const;

const MODEL_DEADLINE_MS = 30_000;
const SYNTH_TIMEOUT_MS = 20_000;
const MAX_TURNS = 20;

export async function runInbound(deps: AgentDeps & { guard?: ReturnType<typeof createOutboundGuard> }, job: InboundVoiceJob, shutdown: AbortSignal): Promise<void> {
  const { db, redis, clock } = deps;
  const { callId } = job;
  const [row] = await db
    .select({ kind: calls.kind, status: calls.status, room: phoneInbound.room, userId: phoneInbound.userId, reserved: phoneUsage.reservedMinutes })
    .from(calls)
    .innerJoin(phoneInbound, eq(phoneInbound.id, calls.id))
    .innerJoin(phoneUsage, eq(phoneUsage.callId, calls.id))
    .where(eq(calls.id, callId));
  if (!row || row.kind !== 'inbound' || row.status !== 'starting' || !row.room) return;
  const roomName = row.room;

  let answeredAt: number | null = null;
  let refused = false;
  let reason: CallEndReason = 'user';

  /** 분·기록·통화·방을 닫고 주인이 있으면 worker 에 알린다. */
  const finish = async () => {
    const at = deps.now();
    await settlePhoneUsage(db, { callId, answeredSeconds: answeredAt === null ? 0 : Math.ceil((at.getTime() - answeredAt) / 1000), now: at });
    const [left] = await db.update(phoneInbound).set({ endedAt: at, refused }).where(eq(phoneInbound.id, callId)).returning({ userId: phoneInbound.userId });
    await closeCall({ db, redis }, callId, reason, at.getTime());
    await deps.transport.deleteRoom(roomName).catch((e: unknown) => logErrorKind('voice_inbound_room_delete_failed', { callId }, e));
    if (left?.userId) await deps.queues.phone.add('call', { phoneCallId: callId, userId: left.userId }, { jobId: `phone-inbound-${callId}` });
  };

  let room: RoomSession;
  try {
    room = await deps.transport.join(roomName, AGENT_IDENTITY);
  } catch (e) {
    logErrorKind('voice_inbound_join_failed', { callId }, e);
    reason = 'agent_lost';
    return finish();
  }

  const ended = new AbortController();
  let session: SttSession | null = null;
  try {
    const { stt, tts } = deps.speech(callId);
    let peer: string | null = room.participants()[0] ?? null;
    let wakeAnswer = () => {};

    let ticks = 0;
    let transcribe: ((pcm: Int16Array) => Promise<string | null>) | null = null;
    let playing: string | null = null;
    const transcript: Array<{ speaker: 'pickle' | 'other'; text: string }> = [];
    let seq = 0;
    let writes: Promise<unknown> = Promise.resolve();
    const record = (speaker: 'pickle' | 'other', raw: string): void => {
      const text = maskCardNumbers(raw).trim();
      if (!text) return;
      transcript.push({ speaker, text });
      const n = ++seq;
      writes = writes
        .then(() =>
          db.transaction(async (tx) => {
            // 지운 통화에는 남기지 않는다. 지우기와는 행 잠금으로 순서가 정해진다.
            const [open] = await tx.select({ id: phoneInbound.id }).from(phoneInbound).where(and(eq(phoneInbound.id, callId), isNull(phoneInbound.endedAt))).for('share');
            if (open) await tx.insert(phoneInboundLines).values({ inboundId: callId, seq: n, speaker, text });
          }),
        )
        .catch((e: unknown) => logErrorKind('voice_inbound_line_failed', { callId }, e));
    };
    const ear = new Ear({
      detect: deps.detector(),
      now: () => clock.now(),
      transcribe: (pcm) => (transcribe ??= transcriber(stt.open('ko').then((s) => (session = s)), clock))(pcm),
      tick: () => ++ticks,
      playing: () => playing,
      heard: (u) => record('other', u.text),
      failed: (e) => {
        logErrorKind('voice_inbound_stt_failed', { callId }, e);
        stop('voice_unavailable');
      },
    });

    const stop = (why: CallEndReason) => {
      if (ended.signal.aborted) return;
      reason = why;
      ended.abort();
      ear.wake();
      wakeAnswer();
    };
    const timers: Array<() => void> = [];
    const after = (ms: number, fn: () => void) => {
      const cancel = clock.after(ms, fn);
      timers.push(cancel);
      return cancel;
    };
    const onShutdown = () => stop('restart');
    shutdown.addEventListener('abort', onShutdown, { once: true });
    if (shutdown.aborted) onShutdown();
    // 들어오기 전에 나간 상대는 나감 알림이 오지 않는다. 바로 자리를 놓는다.
    if (!peer) stop('user');

    room.onParticipant((identity, here) => {
      if (here) peer ??= identity;
      else if (identity === peer) stop('user');
      wakeAnswer();
    });
    room.onCallStatus?.(() => wakeAnswer());
    room.onAudio((pcm, identity) => {
      if (answeredAt !== null && !ended.signal.aborted && identity === peer) ear.hear(pcm);
    });

    let beatCancel = () => {};
    const beat = () => {
      beatCancel = after(HEARTBEAT_MS, () => {
        void heartbeatCall(db, callId, deps.now().getTime()).then((open) => (open ? beat() : stop('user')), () => beat());
      });
    };

    try {
      await heartbeatCall(db, callId, deps.now().getTime());
      beat();
      // 마이크를 낸 것을 보고 livekit-sip 가 받는다(200 OK).
      const giveUp = after(INBOUND_TIMING.answerMs, () => stop('not_joined'));
      while (!ended.signal.aborted && !(peer && room.callStatus?.(peer) === 'active')) await new Promise<void>((done) => (wakeAnswer = done));
      giveUp();
      if (ended.signal.aborted) return;

      answeredAt = deps.now().getTime();
      await db.update(phoneUsage).set({ answeredAt: new Date(answeredAt) }).where(eq(phoneUsage.callId, callId));
      if (!(await activateCall({ db, redis }, callId, answeredAt))) return;

      const guard = deps.guard ?? createOutboundGuard(deps.router);
      const userId = row.userId ?? '';

      /** 끝까지 틀거나 끼어들기·끝까지. 통화 글에는 튼 만큼만 적는다. */
      const speak = async (text: string, until: AbortSignal = ended.signal): Promise<void> => {
        const barge = new AbortController();
        const signal = AbortSignal.any([barge.signal, until]);
        if (signal.aborted) return;
        ear.onVoice = (voiced) => {
          if (voiced > REAL_TIMING.bargeInMs && text !== INBOUND_GREETING) barge.abort();
        };
        playing = text;
        try {
          const samples = await room.play(tts.synth(text, null, AbortSignal.any([signal, AbortSignal.timeout(SYNTH_TIMEOUT_MS)])), signal);
          record('pickle', signal.aborted ? heardPart(text, samples) : text);
        } finally {
          playing = null;
          ear.onVoice = null;
        }
      };

      // 3분 한도(§9). 마무리 말은 끊지 않는다.
      let timeUp = false;
      after(Math.max(0, row.reserved * 60_000 - REAL_TIMING.wrapUpMs), () => {
        timeUp = true;
        ear.wake();
      });

      /** 다음 말. 말이 없는 채 [ms] 가 지나거나 끝낼 때면 null. */
      const next = async (ms: number): Promise<Utterance | null> => {
        let expired = false;
        let cancel: (() => void) | null = null;
        try {
          while (!ended.signal.aborted && !timeUp) {
            if (!ear.busy) {
              const u = ear.take();
              if (u) return u;
              if (expired) return null;
              cancel ??= after(ms, () => {
                expired = true;
                ear.wake();
              });
            } else {
              cancel?.();
              cancel = null;
              expired = false;
            }
            await ear.changed();
          }
          return null;
        } finally {
          cancel?.();
        }
      };

      /** 모델의 답 하나. 검사를 지난 말만 돌려주고, 검사하지 못했으면 말하지 않는다. */
      const answer = async (): Promise<{ text: string | null; outcome: string | null }> => {
        const { system, messages } = buildInboundPhoneContext(transcript);
        const { provider } = pickRouter(deps.router, userId);
        let said = '';
        const step = await streamAgentStep(
          {
            router: deps.router.use?.(provider, userId, { noOverflow: true }) ?? deps.router,
            system,
            messages,
            tools: inboundPhoneToolSet(),
            abortSignal: AbortSignal.any([ended.signal, AbortSignal.timeout(MODEL_DEADLINE_MS)]),
            now: deps.now(),
            urgent: true,
            quiet: true,
          },
          (delta) => (said += delta),
        );
        const end = step.calls.find((c) => c.name === 'end_call');
        const outcome = end ? String((end.input as { outcome?: unknown } | null)?.outcome ?? 'done') : null;
        said = said.trim();
        if (!said) return { text: null, outcome };
        try {
          const verdict = await guard.check({ userId, text: said, never: [], note: '', owner: [] });
          return { text: verdict.ok ? verdict.text : INBOUND_FALLBACK, outcome };
        } catch (e) {
          logErrorKind('voice_inbound_guard_failed', { callId }, e);
          return { text: null, outcome };
        }
      };

      await speak(INBOUND_GREETING);
      let quiet = 0;
      for (let turn = 0; turn < MAX_TURNS && !ended.signal.aborted; ) {
        const heard = await next(INBOUND_TIMING.idleMs);
        if (ended.signal.aborted) break;
        if (timeUp) {
          await speak(INBOUND_BYE);
          break;
        }
        if (!heard) {
          if (quiet++) break;
          await speak(INBOUND_HELLO);
          continue;
        }
        quiet = 0;
        turn += 1;
        let reply: Awaited<ReturnType<typeof answer>>;
        try {
          reply = await answer();
        } catch (e) {
          if (ended.signal.aborted) break;
          logErrorKind('voice_inbound_model_failed', { callId }, e);
          await speak(INBOUND_BYE);
          break;
        }
        if (reply.outcome) {
          refused = reply.outcome === 'refused';
          if (!refused) await speak(reply.text ?? INBOUND_BYE);
          break;
        }
        if (reply.text) await speak(reply.text);
      }
    } finally {
      shutdown.removeEventListener('abort', onShutdown);
      for (const cancel of timers) cancel();
      beatCancel();
      ended.abort();
      // 끊긴 직후의 말까지 적는다.
      await ear.idle().catch(() => {});
      await writes;
    }
  } catch (e) {
    logErrorKind('voice_inbound_failed', { callId }, e);
    reason = 'agent_lost';
  } finally {
    (session as SttSession | null)?.close();
    await finish();
    await room.leave().catch(() => {});
  }
}
