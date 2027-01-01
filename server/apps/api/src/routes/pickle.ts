import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { pickles, users } from '@pickle/db';
import { changeAutonomyTx, publishEnvelope, tellInviter } from '@pickle/events';
import { saveLook } from '@pickle/core/base/look.js';
import { isAutonomyLevel, parsePickleLook, type PickleVoices } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { pickleVoices } from './voices.js';
import { ApiError, sendError } from '../http.js';

export function registerPickleRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;

  /** 화면의 「적용하기」. 채팅 알림 말풍선은 내지 않는다. */
  app.put('/v1/pickle/autonomy', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const level = (req.body as { autonomy?: unknown } | null)?.autonomy;
    if (!isAutonomyLevel(level)) return sendError(reply, new ApiError(400, 'invalid_request', '수준 값을 확인해 주세요.'));
    const userId = req.auth!.userId;
    const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
    if (u?.step !== 'autonomy' && u?.step !== 'done') return sendError(reply, new ApiError(409, 'onboarding_required', '가입을 먼저 마쳐 주세요.'));
    let inviter: string | undefined;
    const env = await changeAutonomyTx(db, userId, level, (id) => (inviter = id));
    if (inviter) await tellInviter(db, redis, ctx.noticeQueue, inviter, userId);
    if (env) await publishEnvelope(redis, userId, env);
    return { autonomy: level };
  });

  /** 피클의 모습(명세 19 §2). */
  app.put('/v1/pickle/look', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const look = Object.keys(body).join() === 'look' ? parsePickleLook(body.look) : undefined;
    if (look === undefined) return sendError(reply, new ApiError(400, 'invalid_request', '모습 값을 확인해 주세요.'));
    const userId = req.auth!.userId;
    const [u] = await db.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).limit(1);
    // 가입 흐름은 세팅이 끝나기 전에 모습을 고른다.
    if ((u?.step !== 'setting' && u?.step !== 'autonomy' && u?.step !== 'done') || !(await saveLook(db, redis, userId, look))) return sendError(reply, new ApiError(409, 'onboarding_required', '가입을 먼저 마쳐 주세요.'));
    return { look };
  });

  /** 통화 목소리(명세 07 §10). */
  app.get('/v1/pickle/voice', { preHandler: requireAuth(ctx) }, async (req): Promise<PickleVoices> => {
    const list = await pickleVoices(ctx, req.auth!.userId);
    if (!list?.all.length) return { voices: [], voice: null };
    const voices = list.shown;
    const fallback = voices[0]?.id ?? null;
    const userId = req.auth!.userId;
    const [p] = await db.select({ voice: pickles.voice }).from(pickles).where(eq(pickles.userId, userId)).limit(1);
    const saved = p?.voice;
    if (!saved) return { voices, voice: fallback };
    if (list.all.some((v) => v.id === saved)) return { voices, voice: voices.length ? saved : null };
    // 고른 목소리가 없어졌다: 기본 목소리로 되돌리고 한 번 알린다.
    const cleared = await db.update(pickles).set({ voice: null }).where(and(eq(pickles.userId, userId), eq(pickles.voice, saved))).returning({ id: pickles.id });
    return { voices, voice: fallback, ...(cleared.length ? { reset: true as const } : {}) };
  });

  app.put('/v1/pickle/voice', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const voices = (await pickleVoices(ctx, req.auth!.userId))?.shown ?? [];
    if (!voices.length) return sendError(reply, new ApiError(404, 'not_found', '목소리를 고를 수 없어요.'));
    const voice = (req.body as { voice?: unknown } | null)?.voice;
    const picked = voices.find((v) => v.id === voice);
    if (!picked) return sendError(reply, new ApiError(400, 'invalid_request', '목소리를 확인해 주세요.'));
    const saved = await db.update(pickles).set({ voice: picked.id }).where(eq(pickles.userId, req.auth!.userId)).returning({ id: pickles.id });
    if (!saved.length) return sendError(reply, new ApiError(409, 'onboarding_required', '가입을 먼저 마쳐 주세요.'));
    return { voice: picked.id };
  });
}
