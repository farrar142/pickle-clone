/**
 * 계정 삭제 접수(명세 16 §7): 「지우는 중」으로 만들고 로그인·PC·통화·작업을 끊은 뒤 202.
 * 지우는 일은 worker 가 장부를 보고 한다.
 */
import { and, count, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { automations, connections, invites, phoneCalls, pickles, schedules, sessions, tasks, users, type DbExecutor } from '@pickle/db';
import { putLedger, recordDeletion, type LedgerEntry } from '@pickle/events';
import { PICKLE_NAME_MISMATCH, type AccountDeletionPreview } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { announceAccountCut } from '../password/accountCut.js';
import { announceSignInCut, cutGrants, cutSignIns } from '../password/cut.js';

const RUNNING = ['queued', 'provisioning', 'running', 'awaiting_permission'];
const LIVE_CALLS = ['scheduled', 'queued', 'calling', 'dialing', 'active', 'waiting_owner'] as const;

async function pickleName(db: DbExecutor, userId: string): Promise<string | null> {
  const [p] = await db.select({ name: pickles.name }).from(pickles).where(eq(pickles.userId, userId));
  return p?.name ?? null;
}

async function preview(db: DbExecutor, userId: string): Promise<AccountDeletionPreview> {
  const one = async (q: Promise<Array<{ n: number }>>) => Number((await q)[0]!.n);
  return {
    pickleName: await pickleName(db, userId),
    tasks: await one(db.select({ n: count() }).from(tasks).where(and(eq(tasks.userId, userId), inArray(tasks.status, RUNNING)))),
    schedules:
      (await one(db.select({ n: count() }).from(schedules).where(and(eq(schedules.userId, userId), ne(schedules.state, 'ended'), isNull(schedules.deletedAt))))) +
      (await one(db.select({ n: count() }).from(automations).where(and(eq(automations.userId, userId), ne(automations.state, 'ended'), isNull(automations.deletedAt))))),
    calls: await one(db.select({ n: count() }).from(phoneCalls).where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, [...LIVE_CALLS]), isNull(phoneCalls.deletedAt)))),
    connections: [...new Set((await db.select({ provider: connections.provider }).from(connections).where(eq(connections.userId, userId))).map((c) => c.provider))],
  };
}

export function registerDeletionRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  if (!ctx.config.accountDeletion) return;
  const ledger = ctx.deletionLedger;
  if (!ledger) throw new Error('계정 삭제를 켰는데 장부 저장소가 없다');
  const auth = requireAuth(ctx);

  app.get('/v1/me/deletion', { preHandler: auth }, async (req) => preview(db, req.auth!.userId));

  app.delete('/v1/me', { preHandler: auth }, async (req, reply) => {
    const { userId } = req.auth!;
    if (!(await ctx.reauth.isFresh(req.auth!))) return sendError(reply, new ApiError(403, 'reauth_required', '다시 로그인해 주세요.'));
    const name = await pickleName(db, userId);
    const typed = (req.body as { pickleName?: unknown } | null)?.pickleName;
    if (name !== null && (typeof typed !== 'string' || typed.trim().normalize('NFC') !== name.trim().normalize('NFC'))) {
      return sendError(reply, new ApiError(400, PICKLE_NAME_MISMATCH, '피클 이름이 달라요.'));
    }

    const at = new Date(now());
    const cut = await db.transaction(async (tx) => {
      const sessionIds = await cutSignIns(tx, userId, at);
      const pcIds = await cutGrants(tx, userId, at, { keepVault: true });
      await tx.update(users).set({ deletingAt: at }).where(eq(users.id, userId));
      await tx.update(schedules).set({ state: 'ended', nextAt: null }).where(eq(schedules.userId, userId));
      await tx.update(automations).set({ state: 'ended' }).where(eq(automations.userId, userId));
      await tx.update(invites).set({ revokedAt: at }).where(and(eq(invites.inviterUserId, userId), isNull(invites.usedAt), isNull(invites.revokedAt)));
      // 지난 세션도 적는다: 오래 꺼 둔 기기의 갱신 토큰에도 지웠다고 답한다.
      const all = await tx.select({ id: sessions.id }).from(sessions).where(eq(sessions.userId, userId));
      const entry: LedgerEntry = { userId, sessionIds: all.map((s) => s.id), requestedAt: at.toISOString() };
      await recordDeletion(tx, entry);
      return { sessionIds, pcIds, entry };
    });
    await announceSignInCut(db, redis, userId, cut.sessionIds);
    await announceAccountCut(ctx, userId, cut.pcIds);
    // 못 써도 접수는 됐다. worker 가 지우기 전에 다시 쓴다.
    await putLedger(ledger, cut.entry).catch((e: unknown) => console.error(JSON.stringify({ event: 'account_ledger_put_failed', userId, error: (e as Error).name })));
    return reply.code(202).send({});
  });
}
