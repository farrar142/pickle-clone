// 사용자가 만드는 초대 링크(명세 05 §12). 코드는 운영자가 발급하는 한 번 쓰는 초대 코드와 같다.
import { and, count, desc, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { generateInviteCode, hashInviteCode, invites, usableInvite, type DbExecutor } from '@pickle/db';
import type { CreatedInviteLink, InviteLinkDto, InviteLinksResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { ensureContactId } from './contacts.js';

const MAX_LINKS = 5;
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 초대 링크로 가입한 계정이 링크를 만들 수 있을 때까지. */
const NEW_ACCOUNT_MS = 30 * 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function joinedByLinkRecently(db: DbExecutor, userId: string, now: Date): Promise<boolean> {
  const [row] = await db
    .select({ id: invites.id })
    .from(invites)
    .where(and(eq(invites.usedBy, userId), isNotNull(invites.inviterUserId), gt(invites.usedAt, new Date(now.getTime() - NEW_ACCOUNT_MS))))
    .limit(1);
  return Boolean(row);
}

/** 쓴 것과 아직 살아 있는 것을 센다. 안 쓰고 취소·만료한 것은 돌려받는다. */
async function remainingLinks(db: DbExecutor, userId: string, now: Date): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(invites)
    .where(and(eq(invites.inviterUserId, userId), or(isNotNull(invites.usedBy), usableInvite(now))));
  return Math.max(0, MAX_LINKS - row!.n);
}

export function registerInviteLinkRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, config, now } = ctx;
  const auth = requireAuth(ctx);

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST' | 'DELETE', url: string, handler: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          return await handler(req, reply, req.auth!.userId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  route('POST', '/v1/invite-links', async (_req, reply, userId) => {
    const at = new Date(now());
    const code = generateInviteCode();
    const expiresAt = new Date(at.getTime() + TTL_MS);
    const id = await db.transaction(async (tx) => {
      // 동시에 눌러도 한도를 넘지 않게 사용자마다 줄 세운다.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`invite-link:${userId}`}))`);
      if (await joinedByLinkRecently(tx, userId, at)) throw new ApiError(403, 'invite_too_new', '초대 링크로 가입하면 30일 뒤부터 만들 수 있어요.');
      if ((await remainingLinks(tx, userId, at)) === 0) throw new ApiError(409, 'invite_limit', '초대 링크를 더 만들 수 없어요.');
      // 링크로 온 사람에게 나를 「추가 확인」으로 보이려면 ID 가 있어야 한다.
      await ensureContactId(tx, userId);
      const [row] = await tx
        .insert(invites)
        .values({ codeHash: hashInviteCode(code), createdBy: 'invite-link', inviterUserId: userId, expiresAt, createdAt: at })
        .returning({ id: invites.id });
      return row!.id;
    });
    const created: CreatedInviteLink = { id, code, url: `${config.publicBaseUrl}/join/${code}`, expiresAt: expiresAt.toISOString() };
    return reply.code(201).header('cache-control', 'no-store').send(created);
  });

  route('GET', '/v1/invite-links', async (_req, _reply, userId): Promise<InviteLinksResponse> => {
    const at = new Date(now());
    const rows = await db.select().from(invites).where(eq(invites.inviterUserId, userId)).orderBy(desc(invites.createdAt), desc(invites.id)).limit(50);
    const items = rows.map(
      (r): InviteLinkDto => ({
        id: r.id,
        status: r.usedBy ? 'used' : r.revokedAt ? 'revoked' : r.expiresAt! <= at ? 'expired' : 'active',
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt!.toISOString(),
      }),
    );
    const tooNew = await joinedByLinkRecently(db, userId, at);
    const remaining = tooNew ? 0 : await remainingLinks(db, userId, at);
    return { items, remaining, blockedReason: tooNew ? 'invite_too_new' : remaining === 0 ? 'invite_limit' : null };
  });

  // 행은 지우지 않고 `revoked_at` 을 적는다. 이미 취소한 것은 그대로 204.
  route('DELETE', '/v1/invite-links/:id', async (req, reply, userId) => {
    const { id } = req.params as { id: string };
    const notFound = new ApiError(404, 'not_found', '찾을 수 없어요.');
    if (!UUID.test(id)) throw notFound;
    const mine = and(eq(invites.id, id), eq(invites.inviterUserId, userId));
    await db.update(invites).set({ revokedAt: new Date(now()) }).where(and(mine, isNull(invites.usedBy), isNull(invites.revokedAt)));
    const [row] = await db.select({ usedBy: invites.usedBy }).from(invites).where(mine);
    if (!row) throw notFound;
    if (row.usedBy) throw new ApiError(409, 'invite_used', '이미 사용된 초대예요.');
    return reply.code(204).send();
  });
}
