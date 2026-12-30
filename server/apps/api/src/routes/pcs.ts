import { localeOf, localize, PC_NOT_DONE_TEXT, PC_STOPPED_TEXT, type Locale } from '@pickle/protocol';
import { and, desc, eq, gt, isNull, lt, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { pcCommands, pcPairings, pcs, permissionRequests, sessions, tasks, users } from '@pickle/db';
import { cancelRequested, listPcs } from '@pickle/events';
import {
  capMessage, isOlderVersion, isSignedCap, MAX_PC_NAME, MAX_PCS, pairMessage, PAIR_TTL_MS, pairPollMessage, parsePublicKey, UPLOAD_LIMIT, verifyByPc, verifyByPhone,
  type PairConfirmRequest, type PairLookupResponse, type PcAppListResponse, type PcAppRevokeRequest, type PcAppRevokeResponse, type PcApproveRequest, type PcCommandListResponse, type PairPollResponse, type PairStartResponse, type PcListResponse, type PcView, type SignedCap,
} from '@pickle/pc-protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { isPcScreenUser, isPcUser } from '../config.js';
import { ApiError, sendError } from '../http.js';
import { approvePcCommand } from '../permission.js';
import { RateLimiter } from '../rateLimit.js';
import { UUID } from './pcSocket.js';

/** SHA-256·HMAC 의 base64url. */
const DIGEST = /^[A-Za-z0-9_-]{43}$/;
const VERSION = /^[0-9A-Za-z.+-]{1,40}$/;
/** PC 시계와의 차이로 받아 주는 폭. */
const POLL_SKEW_MS = 5 * 60 * 1000;
/** 명령 기록 화면에 주는 최근 줄 수. */
const COMMAND_LIMIT = 200;

interface Approval {
  name: string;
  userId: string;
  displayName: string;
  phonePublicKey: string;
  phoneMac: string;
  cap: SignedCap;
}

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const pairNotFound = () => new ApiError(404, 'pair_not_found', '코드가 맞지 않거나 시간이 지났어요. PC 의 창에서 새 코드를 확인해 주세요.');

function tooMany(wait: number): ApiError {
  return new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });
}

/** 상한이 이 PC·이 사용자의 것이고 이 폰이 서명했는가. */
const capSignedFor = (cap: unknown, pcId: string, userId: string, phonePublicKey: string): cap is SignedCap =>
  isSignedCap(cap) && cap.cap.pcId === pcId && cap.cap.userId === userId && verifyByPhone(phonePublicKey, capMessage(cap.cap), cap.signature);

/** 이름은 앞뒤 빈칸을 뺀 1~20자. */
function pcName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || [...name].length > MAX_PC_NAME || /\p{Cc}/u.test(name)) throw new ApiError(400, 'invalid_name', `이름은 1~${MAX_PC_NAME}자로 적어 주세요.`);
  return name;
}

/** 등록 API(명세 08 §5·§14). `PC_USER_IDS` 가 비면 모두 404. */
/** 멈춤·결과 모름은 `end` 로 말한다: 모르는 앱은 `failed` 로 보인다(성공으로 보이면 안 된다). */
const commandOutcome = (outcome: string, locale: Locale): Pick<PcCommandListResponse['items'][number], 'outcome' | 'end' | 'statusText'> => {
  if (outcome === 'unknown') return { outcome: 'failed', end: outcome };
  if (outcome === 'stopped') return { outcome: 'failed', end: outcome, statusText: localize(locale, PC_STOPPED_TEXT) };
  return { outcome: outcome as PcCommandListResponse['items'][number]['outcome'], ...(outcome === 'rejected' ? { statusText: localize(locale, PC_NOT_DONE_TEXT) } : {}) };
};

export function registerPcRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, config, now } = ctx;
  const startLimiter = new RateLimiter(10, 60_000, now);
  const pollLimiter = new RateLimiter(120, 60_000, now);
  const lookupLimiter = new RateLimiter(5, PAIR_TTL_MS, now);
  const confirmLimiter = new RateLimiter(5, PAIR_TTL_MS, now);

  const enabled = async (_req: FastifyRequest, reply: FastifyReply) => (ctx.pcHub ? undefined : sendError(reply, notFound()));
  const auth = requireAuth(ctx);
  const mine = [
    enabled,
    auth,
    async (req: FastifyRequest, reply: FastifyReply) => (isPcUser(config, req.auth!.userId) ? undefined : sendError(reply, notFound())),
  ];
  // 화면 조작을 켜지 않은 사용자에게는 없는 경로다.
  const screen = [...mine, async (req: FastifyRequest, reply: FastifyReply) => (isPcScreenUser(config, req.auth!.userId) ? undefined : sendError(reply, notFound()))];
  const limit = (limiter: RateLimiter, key: string) => {
    const wait = limiter.hit(key);
    if (wait !== null) throw tooMany(wait);
  };
  const run = async <T>(reply: FastifyReply, work: () => Promise<T>): Promise<T | FastifyReply> => {
    try {
      return await work();
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };

  // ── PC 프로그램(로그인 없음, PC 열쇠 서명) ──
  app.post('/v1/pc/pair', { preHandler: enabled }, (req, reply) =>
    run(reply, async (): Promise<PairStartResponse> => {
      limit(startLimiter, `ip:${req.ip}`);
      const b = (req.body ?? {}) as Record<string, unknown>;
      const { codeHash, pcPublicKey, pcMac, signature, version } = b;
      if (typeof codeHash !== 'string' || !DIGEST.test(codeHash) || typeof pcMac !== 'string' || !DIGEST.test(pcMac)) throw invalid();
      if (typeof pcPublicKey !== 'string' || pcPublicKey.length > 200 || !parsePublicKey(pcPublicKey, 'ed25519')) throw invalid();
      if (typeof version !== 'string' || !VERSION.test(version) || typeof signature !== 'string') throw invalid();
      if (!verifyByPc(pcPublicKey, pairMessage(codeHash, pcPublicKey), signature)) throw invalid();
      if (isOlderVersion(version, config.pcMinAgentVersion)) throw new ApiError(426, 'upgrade_required', 'PC 프로그램을 새로 받아 주세요.');
      const expiresAt = new Date(now() + PAIR_TTL_MS);
      await db.delete(pcPairings).where(lt(pcPairings.expiresAt, new Date(now())));
      const [row] = await db.insert(pcPairings).values({ codeHash, pcPublicKey, pcMac, version, expiresAt }).onConflictDoNothing().returning({ id: pcPairings.id });
      if (!row) throw new ApiError(409, 'code_in_use', '새 코드를 만들어 주세요.');
      return { pcId: row.id, expiresAt: expiresAt.getTime() };
    }),
  );

  app.get('/v1/pc/pair/:id', { preHandler: enabled }, (req, reply) =>
    run(reply, async (): Promise<PairPollResponse> => {
      limit(pollLimiter, `ip:${req.ip}`);
      const { id } = req.params as { id: string };
      const timestamp = Number(req.headers['x-pc-timestamp']);
      const signature = req.headers['x-pc-signature'];
      if (!UUID.test(id) || !Number.isSafeInteger(timestamp) || Math.abs(now() - timestamp) > POLL_SKEW_MS || typeof signature !== 'string') throw notFound();
      const [row] = await db.select().from(pcPairings).where(and(eq(pcPairings.id, id), gt(pcPairings.expiresAt, new Date(now())))).limit(1);
      if (!row || !verifyByPc(row.pcPublicKey, pairPollMessage(id, timestamp), signature)) throw notFound();
      if (!row.approval) return { status: 'pending' };
      return { status: 'approved', ...(row.approval as Approval) };
    }),
  );

  // 요청마다 한 번 쓰는 올리기 주소(명세 08 §13). 주소 속 난수가 자격이다.
  void app.register(async (scope) => {
    scope.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
    scope.post('/v1/pc/uploads/:id', { preHandler: enabled, bodyLimit: UPLOAD_LIMIT }, async (req, reply) => {
      const ok = Buffer.isBuffer(req.body) && ctx.pcHub!.upload((req.params as { id: string }).id, req.body);
      return ok ? reply.status(204).send() : sendError(reply, notFound());
    });
  });

  // ── 앱 ──
  app.get('/v1/pcs', { preHandler: mine }, async (req): Promise<PcListResponse> => {
    const rows = await listPcs(db, redis, req.auth!.userId);
    return { items: rows.map(view) };
  });

  function view(r: Awaited<ReturnType<typeof listPcs>>[number]): PcView {
    const cap = isSignedCap(r.cap) ? { level: r.cap.cap.level, serial: r.cap.cap.serial, issuedAt: r.cap.cap.issuedAt } : null;
    return {
      id: r.id,
      name: r.name,
      pcPublicKey: r.pcPublicKey,
      online: r.online,
      lastSeenAt: r.lastSeenAt?.toISOString() ?? null,
      version: r.version,
      outdated: isOlderVersion(r.version, config.pcMinAgentVersion),
      cap,
    };
  }

  app.post('/v1/pcs/pair/lookup', { preHandler: mine }, (req, reply) =>
    run(reply, async (): Promise<PairLookupResponse> => {
      const { userId } = req.auth!;
      limit(lookupLimiter, userId);
      const codeHash = (req.body as { codeHash?: unknown } | null)?.codeHash;
      if (typeof codeHash !== 'string' || !DIGEST.test(codeHash)) throw invalid();
      const [row] = await db
        .select()
        .from(pcPairings)
        .where(and(eq(pcPairings.codeHash, codeHash), isNull(pcPairings.approval), gt(pcPairings.expiresAt, new Date(now()))))
        .limit(1);
      if (!row) throw pairNotFound();
      return { pcId: row.id, pcPublicKey: row.pcPublicKey, pcMac: row.pcMac, userId };
    }),
  );

  app.post('/v1/pcs/pair/confirm', { preHandler: mine }, (req, reply) =>
    run(reply, async () => {
      const { userId, sessionId } = req.auth!;
      limit(confirmLimiter, userId);
      const b = (req.body ?? {}) as Partial<PairConfirmRequest>;
      const { pcId, codeHash, displayName, phonePublicKey, phoneMac, cap } = b;
      if (typeof pcId !== 'string' || !UUID.test(pcId) || typeof codeHash !== 'string' || !DIGEST.test(codeHash)) throw invalid();
      if (typeof displayName !== 'string' || /\p{Surrogate}/u.test(displayName) || displayName.length > 100 || typeof phoneMac !== 'string' || !DIGEST.test(phoneMac)) throw invalid();
      if (typeof phonePublicKey !== 'string' || phonePublicKey.length > 200 || !parsePublicKey(phonePublicKey, 'ec')) throw invalid();
      if (!capSignedFor(cap, pcId, userId, phonePublicKey)) throw invalid();
      const name = pcName(b.name);
      await db.transaction(async (tx) => {
        // 한도·이름 검사가 동시 요청에 새지 않게 사용자 행을 잠근다.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        // 잠그기를 기다리는 사이에 계정의 권한이 끊겼을 수 있다.
        const [live] = await tx.select({ id: sessions.id }).from(sessions).where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt))).limit(1);
        if (!live) throw new ApiError(401, 'unauthorized', '로그인이 필요해요.');
        const [pairing] = await tx
          .select()
          .from(pcPairings)
          .where(and(eq(pcPairings.id, pcId), eq(pcPairings.codeHash, codeHash), isNull(pcPairings.approval), gt(pcPairings.expiresAt, new Date(now()))))
          .for('update');
        if (!pairing) throw pairNotFound();
        const alive = await tx.select({ name: pcs.name }).from(pcs).where(and(eq(pcs.userId, userId), isNull(pcs.revokedAt)));
        if (alive.length >= MAX_PCS) throw new ApiError(409, 'pc_limit', `PC 는 ${MAX_PCS}대까지 등록할 수 있어요.`);
        if (alive.some((p) => p.name === name)) throw nameTaken();
        const approval: Approval = { name, userId, displayName, phonePublicKey, phoneMac, cap };
        await tx.insert(pcs).values({ id: pcId, userId, name, pcPublicKey: pairing.pcPublicKey, phonePublicKey, cap, version: pairing.version });
        await tx.update(pcPairings).set({ approval }).where(eq(pcPairings.id, pcId));
      });
      return reply.status(204).send();
    }),
  );

  const nameTaken = () => new ApiError(409, 'name_taken', '같은 이름의 PC 가 있어요.');

  async function own(userId: string, id: string) {
    if (!UUID.test(id)) throw notFound();
    const [row] = await db.select().from(pcs).where(and(eq(pcs.id, id), eq(pcs.userId, userId), isNull(pcs.revokedAt))).limit(1);
    if (!row) throw notFound();
    return row;
  }

  app.get('/v1/pcs/:id/commands', { preHandler: mine }, (req, reply) =>
    run(reply, async (): Promise<PcCommandListResponse> => {
      const row = await own(req.auth!.userId, (req.params as { id: string }).id);
      const items = await db.select().from(pcCommands).where(eq(pcCommands.pcId, row.id)).orderBy(desc(pcCommands.createdAt), desc(pcCommands.seq)).limit(COMMAND_LIMIT);
      return { items: items.map((c) => ({ taskId: c.taskId, seq: c.seq, tool: c.tool, detail: c.program ?? c.detail, ...commandOutcome(c.outcome, localeOf(req.headers['accept-language'])), exitCode: c.exitCode, createdAt: c.createdAt.toISOString() })) };
    }),
  );

  app.post('/v1/pc/approvals/:requestId', { preHandler: mine }, (req, reply) =>
    run(reply, async () => {
      const { requestId } = req.params as { requestId: string };
      const { nonce, signature } = (req.body ?? {}) as Partial<PcApproveRequest>;
      if (!UUID.test(requestId) || typeof nonce !== 'string' || typeof signature !== 'string' || signature.length > 200) throw invalid();
      const result = await approvePcCommand({ db, redis, now, pcHub: ctx.pcHub, ...(ctx.computerQueue ? { computerQueue: ctx.computerQueue } : {}) }, { userId: req.auth!.userId, requestId, nonce, signature });
      if (result === 'permission_not_found') throw notFound();
      if (result === 'permission_closed') throw new ApiError(409, 'permission_closed', '이미 끝났거나 시간이 지난 요청이에요.');
      if (result === 'invalid_signature') throw new ApiError(403, 'invalid_signature', '이 폰으로는 승인할 수 없어요.');
      return reply.status(204).send();
    }),
  );

  app.get('/v1/pcs/:id/apps', { preHandler: screen }, (req, reply) =>
    run(reply, async (): Promise<PcAppListResponse> => {
      const { userId } = req.auth!;
      const row = await own(userId, (req.params as { id: string }).id);
      const items = await ctx.pcHub!.apps(userId, row.id);
      return { online: items !== null, items: items ?? [] };
    }),
  );

  app.delete('/v1/pcs/:id/apps/:appId', { preHandler: screen }, (req, reply) =>
    run(reply, async (): Promise<PcAppRevokeResponse> => {
      const { userId } = req.auth!;
      const { id, appId } = req.params as { id: string; appId: string };
      const { nonce } = (req.body ?? {}) as Partial<PcAppRevokeRequest>;
      if (!DIGEST.test(appId) || typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce)) throw invalid();
      const row = await own(userId, id);
      const signature = await ctx.pcHub!.revokeApp(userId, row.id, appId, nonce);
      return signature === null ? { status: 'pending' } : { status: 'revoked', signature };
    }),
  );

  // 보내기 전 카드의 창 그림. 열린 카드의 것만 준다.
  app.get('/v1/pc/previews/:id', { preHandler: screen }, async (req, reply) => {
    const { userId } = req.auth!;
    const { id } = req.params as { id: string };
    const [open] = await db
      .select({ id: permissionRequests.id })
      .from(permissionRequests)
      .where(and(eq(permissionRequests.userId, userId), ne(permissionRequests.status, 'answered'), sql`${permissionRequests.pc}->'request'->'screen'->'preview'->>'id' = ${id}`))
      .limit(1);
    if (!open) ctx.pcHub!.dropPreview(userId, id);
    const data = open ? ctx.pcHub!.preview(userId, id) : null;
    if (!data) return sendError(reply, notFound());
    return reply.header('cache-control', 'no-store').type(data[0] === 0x89 ? 'image/png' : 'image/jpeg').send(data);
  });

  // 도는 중 카드의 「멈추기」. 작업 job 이 보고 PC 에 멈춤을 보낸다.
  app.post('/v1/pc/tasks/:taskId/stop', { preHandler: mine }, (req, reply) =>
    run(reply, async () => {
      const { taskId } = req.params as { taskId: string };
      if (!UUID.test(taskId)) throw notFound();
      const stopped = await db.transaction(async (tx) => {
        const [task] = await tx.select({ status: tasks.status, interrupt: tasks.interrupt }).from(tasks).where(and(eq(tasks.id, taskId), eq(tasks.userId, req.auth!.userId), eq(tasks.pcTask, true))).for('update');
        if (!task) throw notFound();
        if (!['queued', 'provisioning', 'running'].includes(task.status) || task.interrupt?.kind === 'sealed') return false;
        await tx.update(tasks).set({ interrupt: { kind: 'cancel', texts: [...(task.interrupt?.texts ?? []), '멈추기'] }, cancelRequestedAt: cancelRequested(new Date(ctx.now())) }).where(eq(tasks.id, taskId));
        return true;
      });
      if (!stopped) throw new ApiError(409, 'task_not_running', '이미 끝난 일이에요.');
      return reply.status(204).send();
    }),
  );

  app.patch('/v1/pcs/:id', { preHandler: mine }, (req, reply) =>
    run(reply, async () => {
      const { userId } = req.auth!;
      const row = await own(userId, (req.params as { id: string }).id);
      const b = (req.body ?? {}) as { name?: unknown; cap?: unknown };
      if (b.name === undefined && b.cap === undefined) throw invalid();
      const name = b.name === undefined ? undefined : pcName(b.name);
      if (b.cap !== undefined && !capSignedFor(b.cap, row.id, userId, row.phonePublicKey)) throw invalid();
      const cap = b.cap as SignedCap | undefined;
      await db.transaction(async (tx) => {
        await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
        if (name !== undefined) {
          const taken = await tx.select({ id: pcs.id }).from(pcs).where(and(eq(pcs.userId, userId), isNull(pcs.revokedAt), eq(pcs.name, name), sql`${pcs.id} <> ${row.id}`));
          if (taken.length > 0) throw nameTaken();
          await tx.update(pcs).set({ name }).where(eq(pcs.id, row.id));
        }
        if (cap) {
          // 번호가 커지는 것만 받는다: 옛 상한을 다시 보내 올릴 수 없다.
          const newer = await tx.update(pcs).set({ cap }).where(and(eq(pcs.id, row.id), sql`(${pcs.cap}->'cap'->>'serial')::bigint < ${cap.cap.serial}`)).returning({ id: pcs.id });
          if (newer.length === 0) throw new ApiError(409, 'stale_cap', '다시 시도해 주세요.');
        }
      });
      if (cap) ctx.pcHub!.cap(row.id, cap);
      return reply.status(204).send();
    }),
  );

  app.delete('/v1/pcs/:id', { preHandler: mine }, (req, reply) =>
    run(reply, async () => {
      const { userId } = req.auth!;
      const row = await own(userId, (req.params as { id: string }).id);
      await db.update(pcs).set({ revokedAt: new Date(now()) }).where(eq(pcs.id, row.id));
      await db.delete(pcPairings).where(eq(pcPairings.id, row.id));
      await ctx.pcHub!.revoke(userId, row.id);
      return reply.status(204).send();
    }),
  );
}
