// 통화 `/v1/calls/*` 와 끊긴 통화 청소(명세 07 §5·§13, #510).
import { EDGE_LANGUAGE_VOICES, isPracticePhone, voiceFull } from '@pickle/protocol';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { calls, phoneCalls, phoneUsage, users, type DbExecutor } from '@pickle/db';
import { closeCall, forgetBlockEvidence, lockCallSlots, openCalls, publishEvent, settleDeadPhoneUsage, staleCall, ensureUsage, readUsage } from '@pickle/events';
import type { CallAvailability, CallError, CallJoinResponse } from '@pickle/protocol';
import { userIdentity, VoiceGatewayStatusError, type VoiceGateway, type VoiceHealth } from '@pickle/voice';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { holdSession, signedOut } from '../callCut.js';
import { ApiError, sendError } from '../http.js';

const SWEEP_MS = 10_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ERRORS: Record<CallError, { status: number; message: string }> = {
  calls_busy: { status: 409, message: '지금은 통화 자리가 다 찼어요. 잠시 뒤에 다시 걸어 주세요.' },
  call_active: { status: 409, message: '이미 통화 중이에요.' },
  voice_unavailable: { status: 503, message: '지금은 통화할 수 없어요. 잠시 뒤에 다시 해 주세요.' },
  rate_limited: { status: 429, message: '요청이 너무 많아요. 잠시 뒤에 다시 해 주세요.' },
  usage_exhausted: { status: 429, message: '오늘 한도를 다 썼어요.' },
};
const callError = (reply: FastifyReply, code: CallError) => sendError(reply, new ApiError(ERRORS[code].status, code, ERRORS[code].message));
const notFound = (reply: FastifyReply) => sendError(reply, new ApiError(404, 'not_found', '통화를 찾을 수 없어요.'));

/** `timeout`(시간 넘김) · `status_<코드>` · `bad_response`(답을 못 읽음) · `connect`(연결 실패). */
function healthFailure(e: unknown): string {
  if (e instanceof VoiceGatewayStatusError) return `status_${e.status}`;
  const name = e instanceof Error ? e.name : '';
  if (name === 'TimeoutError') return 'timeout';
  return name === 'SyntaxError' ? 'bad_response' : 'connect';
}

/** 지금 자리를 잡지 못하는 까닭. 만들 때는 `lockCallSlots` 뒤에 부른다. `max` 는 앱 통화의 자리이고 실제 전화는 세지 않는다. */
async function slotBlock(db: DbExecutor, userId: string, max: number, voice: VoiceHealth | null): Promise<'call_active' | 'calls_busy' | null> {
  const [own] = await db.select({ id: calls.id }).from(calls).where(and(eq(calls.userId, userId), eq(calls.kind, 'user'), ne(calls.status, 'ended'))).limit(1);
  if (own) return 'call_active';
  // 받는 사람이 사용자 자신이라, 연습 전화가 거는 중·통화 중이면 자기 통화를 걸 수 없다.
  const [phone] = await db
    .select({ id: phoneCalls.id })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, ['calling', 'dialing', 'active', 'waiting_owner'])))
    .limit(1);
  if (phone) return 'call_active';
  const open = await openCalls(db);
  return open.filter((c) => !c.line).length >= max || voiceFull(voice, open.length) ? 'calls_busy' : null;
}

/**
 * 그 통화의 voice 작업이 실행 중이거나 곧 실행되는가. 실행 중인 작업은 잠금이 살아 있어야 한다(죽은 에이전트의 작업은 잠금이 풀린다).
 * 분을 잡고 90초가 지나도록 집히지 않은 작업은 거둔다. 그사이 집혔으면 거두지 못해 살아 있는 것이 된다.
 */
export async function voiceJobAlive(queue: AppContext['voiceQueue'], redis: Redis, callId: string): Promise<boolean> {
  // 작업을 볼 수 없으면 살아 있다고 본다(지우지 않는다).
  if (!queue.getJob || !queue.toKey) return true;
  const job = await queue.getJob(`call-${callId}`);
  if (!job) return false;
  const state = await job.getState();
  if (state === 'completed' || state === 'failed' || state === 'unknown') return false;
  if (state === 'active') return (await redis.exists(`${queue.toKey(job.id!)}:lock`)) > 0;
  return job.remove().then(
    () => false,
    () => true,
  );
}

/**
 * 통화의 하나뿐인 청소: 정산 안 된 실제 전화를 닫고, 끊긴 통화를 닫고, 줄 선 대행 전화를 다시 넣는다(jobId 가 같아 이미 있으면 아무 일도 없다).
 * 통화 기능을 꺼도 정산은 한다.
 */
export async function sweepCalls(ctx: AppContext): Promise<void> {
  const { db, redis, rooms, now } = ctx;
  await settleDeadPhoneUsage({ db, redis, rooms }, (callId) => voiceJobAlive(ctx.voiceQueue, redis, callId), new Date(now()));
  await forgetBlockEvidence(db, new Date(now()));
  if (!ctx.calls.enabled) return;
  // 실제 전화의 울림은 voice 가 판정한다. 정산 전의 `starting` 은 여기서 시간으로 닫지 않는다.
  const unsettled = new Set((await db.select({ callId: phoneUsage.callId }).from(phoneUsage).where(isNull(phoneUsage.settledAt))).map((u) => u.callId));
  const open = await db.select().from(calls).where(ne(calls.status, 'ended'));
  const real = await db
    .select({ callId: phoneCalls.callId })
    .from(phoneCalls)
    .innerJoin(calls, eq(phoneCalls.callId, calls.id))
    .where(and(eq(phoneCalls.practice, false), ne(calls.status, 'ended')));
  const realPhone = new Set(real.map((r) => r.callId));
  for (const call of open) {
    if (call.status === 'starting' && unsettled.has(call.id)) continue;
    const reason = staleCall({ ...call, realPhone: realPhone.has(call.id) }, now());
    if (reason) await closeCall({ db, redis, rooms }, call.id, reason, now());
  }
  const practice = isPracticePhone(ctx.calls.phoneLine);
  if (!practice && ctx.calls.phoneLine !== 'sip') return;
  const queued = await db
    .select({ id: phoneCalls.id, userId: phoneCalls.userId })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.status, 'queued'), eq(phoneCalls.practice, practice), isNull(phoneCalls.deletedAt)));
  for (const p of queued) await ctx.phoneQueue.add('call', { phoneCallId: p.id, userId: p.userId }, { jobId: `phone-${p.id}` });
}

export function registerCallRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, rooms, voiceGateway } = ctx;
  const auth = requireAuth(ctx);
  /** 꺼진 배포에는 통화가 없다. */
  const on = ctx.calls.enabled && rooms && voiceGateway ? { rooms, gateway: voiceGateway } : null;

  /** 게이트웨이의 상태. 못 답하면 null 이고 까닭의 종류와 걸린 시간만 남긴다(오류 글에는 주소가 들 수 있다). */
  const gatewayUp = async (gateway: VoiceGateway): Promise<VoiceHealth | null> => {
    const started = performance.now();
    try {
      return await gateway.health();
    } catch (e) {
      console.warn(JSON.stringify({ event: 'voice_health_failed', cause: healthFailure(e), ms: Math.round(performance.now() - started) }));
      return null;
    }
  };

  const sweep = () =>
    sweepCalls(ctx).catch((e: unknown) => console.warn(JSON.stringify({ event: 'call_sweep_failed', error: e instanceof Error ? e.name : 'unknown' })));

  let timer: NodeJS.Timeout | undefined;
  app.addHook('onReady', async () => {
    timer = setInterval(() => void sweep(), SWEEP_MS);
    timer.unref();
  });
  app.addHook('onClose', async () => clearInterval(timer));

  app.get('/v1/calls/availability', { preHandler: auth }, async (req): Promise<CallAvailability> => {
    if (!on) return { enabled: false, blocked: null };
    const voice = await gatewayUp(on.gateway);
    // 자동 사용으로 이어질 통화는 막지 않는다.
    const usage = await readUsage(db, req.auth!.userId, new Date(now()));
    let blocked: CallError | null = usage.exhausted && !(usage.auto && usage.tickets > 0) ? 'usage_exhausted' : null;
    blocked ??= await slotBlock(db, req.auth!.userId, ctx.calls.maxConcurrent, voice);
    blocked ??= voice ? null : 'voice_unavailable';
    return { enabled: true, blocked };
  });

  app.post('/v1/calls', { preHandler: auth }, async (req, reply) => {
    if (!on) return notFound(reply);
    const userId = req.auth!.userId;
    // 채팅과 같은 분당 한도(따로 센다).
    const key = `pickle:rate:call:${userId}:${Math.floor(now() / 60_000)}`;
    const tries = await redis.incr(key);
    if (tries === 1) await redis.expire(key, 120);
    if (tries > ctx.config.chatRatePerMinute) return callError(reply, 'rate_limited');

    // mac 합성에는 이 말의 목소리가 없다.
    if (ctx.calls.ttsProvider === 'mac') {
      const [speaker] = await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId));
      if (EDGE_LANGUAGE_VOICES[speaker?.locale ?? 'ko']) return sendError(reply, new ApiError(503, 'voice_unavailable', '이 언어는 아직 말로 답하지 못해요. 채팅에서 글로 답할게요.'));
    }

    await sweep();
    const voice = await gatewayUp(on.gateway);
    if (!voice) return callError(reply, 'voice_unavailable');
    // 걸 수 없는 통화에 티켓이 자동으로 쓰이지 않게 자리를 먼저 본다.
    const full = await db.transaction(async (tx) => {
      await lockCallSlots(tx);
      return slotBlock(tx, userId, ctx.calls.maxConcurrent, voice);
    });
    if (full) return callError(reply, full);
    if (!(await ensureUsage(db, redis, userId, new Date(now())))) return callError(reply, 'usage_exhausted');

    const made = await db.transaction(async (tx) => {
      await lockCallSlots(tx);
      const block = await slotBlock(tx, userId, ctx.calls.maxConcurrent, voice);
      if (block) return block;
      // 그사이 끊긴 세션으로는 걸지 않는다. 끊는 쪽이 이 통화를 보려면 만드는 것과 한 줄이어야 한다.
      if (!(await holdSession(tx, req.auth!.sessionId))) return 'signed_out' as const;
      const [row] = await tx.insert(calls).values({ userId, kind: 'user', sessionId: req.auth!.sessionId, createdAt: new Date(now()) }).returning({ id: calls.id });
      return { id: row!.id };
    });
    if (made === 'signed_out') return sendError(reply, signedOut());
    if (typeof made === 'string') return callError(reply, made);
    const callId = made.id;

    try {
      await publishEvent(db, redis, userId, 'call.changed', { callId, status: 'starting', endReason: null });
      await on.gateway.load({ tts: ctx.calls.ttsProvider === 'mac' });
      await on.rooms.createRoom(callId);
      const token = await on.rooms.token(callId, userIdentity(userId));
      await ctx.voiceQueue.add('call', { callId, userId }, { jobId: `call-${callId}` });
      return { callId, url: ctx.calls.livekit!.publicUrl, token } satisfies CallJoinResponse;
    } catch (e) {
      console.warn(JSON.stringify({ event: 'call_start_failed', callId, error: e instanceof Error ? e.name : 'unknown' }));
      await closeCall({ db, redis, rooms: on.rooms }, callId, 'voice_unavailable', now());
      return callError(reply, 'voice_unavailable');
    }
  });

  app.post('/v1/calls/:id/end', { preHandler: auth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const [own] = UUID.test(id) ? await db.select({ id: calls.id }).from(calls).where(and(eq(calls.id, id), eq(calls.userId, req.auth!.userId))).limit(1) : [];
    if (!own) return notFound(reply);
    // 일반 전화가 와서 끊으면 앱이 `{reason:'phone'}` 을, 연결되기 전에 끝난 통화면 `{reason:'not_joined'}` 를 보낸다.
    const sent = (req.body as { reason?: unknown } | undefined)?.reason;
    const reason = sent === 'phone' || sent === 'not_joined' ? sent : 'user';
    await closeCall({ db, redis, rooms }, id, reason, now());
    return reply.status(204).send();
  });
}
