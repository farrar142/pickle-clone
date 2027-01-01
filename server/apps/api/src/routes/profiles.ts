// 계정 프로필·팔로우·소개 초안(명세 21 §16.7).
import { randomUUID } from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { accountProfiles, blocks, follows, pendingActions, users } from '@pickle/db';
import { bumpShareVersion, publishEnvelope } from '@pickle/events';
import { lockProfile, patchIntroCardTx, type ProfileIntroPayload } from '@pickle/core/profile/intro.js';
import { PROFILE_BIO_MAX, PROFILE_LIGHT_INTRO_MAX, PROFILE_NAME_MAX, PROFILE_PHOTO_MAX_BYTES, PROFILE_PRONOUNS_MAX, type AccountProfileDto, type UserProfileDto } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { sniff } from '../attachments/sniff.js';
import { appHref, browserPlatform } from '../appLinks.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { cleanName, invalid, isOffensive } from '../profile.js';
import { noAppLink, openAppPage } from './appTicket.js';

const PUBLIC_ID = /^[A-Za-z0-9_-]{12}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 없는 것·차단한 사이·정지·삭제는 가려 말하지 않는다. */
const unavailable = () => new ApiError(404, 'profile_unavailable', '열 수 없는 프로필이에요.');
const conflict = () => new ApiError(409, 'profile_conflict', '다른 기기에서 프로필이 바뀌었어요.');

function text(v: unknown, max: number, oneLine: boolean): string {
  if (typeof v !== 'string') throw invalid('요청이 올바르지 않아요.');
  const t = v.trim();
  if ([...t].length > max || t.includes('\0') || (oneLine && /[\r\n\u0085\u2028\u2029]/.test(t))) throw invalid('글이 너무 길어요.');
  if (isOffensive(t)) throw new ApiError(400, 'offensive', '쓸 수 없는 표현이에요.');
  return t;
}

export function registerProfileRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, config } = ctx;
  const auth = requireAuth(ctx);

  const store = () => {
    if (!ctx.store) throw new ApiError(503, 'storage_unavailable', '보관함을 지금 쓸 수 없어요.');
    return ctx.store;
  };

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const handle = (handler: Handler) => async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      return await handler(req, reply, req.auth!.userId);
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };
  const route = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, handler: Handler) => app.route({ method, url, preHandler: auth, handler: handle(handler) });

  async function mine(userId: string): Promise<AccountProfileDto> {
    return db.transaction(async (tx) => {
      const p = await lockProfile(tx, userId);
      const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
      return { name: u!.name ?? '', pronouns: p.pronouns, bio: p.bio, lightIntro: p.lightIntro, hasPhoto: !!p.photoKey, version: p.version, link: `${config.publicBaseUrl}/u/${p.publicId}` };
    });
  }

  /** 볼 수 있는 남의(또는 내) 프로필. 아니면 모두 같은 404. */
  async function visible(viewerId: string, publicId: string) {
    if (!PUBLIC_ID.test(publicId)) throw unavailable();
    const [row] = await db
      .select({ profile: accountProfiles, name: users.name, step: users.onboardingStep, suspendedAt: users.suspendedAt, deletingAt: users.deletingAt, deletedAt: users.deletedAt })
      .from(accountProfiles)
      .innerJoin(users, eq(users.id, accountProfiles.userId))
      .where(eq(accountProfiles.publicId, publicId));
    if (!row || row.step !== 'done' || row.suspendedAt || row.deletingAt || row.deletedAt) throw unavailable();
    const other = row.profile.userId;
    const [blocked] = await db
      .select({ id: blocks.id })
      .from(blocks)
      .where(or(and(eq(blocks.userId, viewerId), eq(blocks.peerUserId, other)), and(eq(blocks.userId, other), eq(blocks.peerUserId, viewerId))))
      .limit(1);
    if (blocked) throw unavailable();
    return row;
  }

  async function sendPhoto(reply: FastifyReply, key: string | null) {
    const data = key ? await store().get(key) : null;
    if (!data) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
    const bytes = Buffer.from(data);
    return reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, no-store').type(sniff(bytes, '').mime).send(bytes);
  }

  /** 사진을 바꾸거나(`key`) 지운다(null). 버전이 다르면 아무것도 바꾸지 않는다. */
  async function setPhoto(userId: string, version: number, key: string | null) {
    const old = await db.transaction(async (tx) => {
      const p = await lockProfile(tx, userId);
      if (p.version !== version) throw conflict();
      await tx.update(accountProfiles).set({ photoKey: key, version: p.version + 1 }).where(eq(accountProfiles.userId, userId));
      return p.photoKey;
    });
    if (old) await store().delete(old).catch(() => undefined);
  }

  const versionOf = (v: unknown): number => {
    const n = typeof v === 'string' ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isInteger(n)) throw invalid('요청이 올바르지 않아요.');
    return n;
  };

  route('GET', '/v1/profile', async (_req, _reply, userId) => mine(userId));

  route('PUT', '/v1/profile', async (req, _reply, userId) => {
    const b = (req.body ?? {}) as Record<string, unknown>;
    const version = versionOf(b.version);
    const name = cleanName(b.name, PROFILE_NAME_MAX, '이름을 입력해 주세요.');
    const values = { pronouns: text(b.pronouns, PROFILE_PRONOUNS_MAX, true), bio: text(b.bio, PROFILE_BIO_MAX, false), lightIntro: text(b.lightIntro, PROFILE_LIGHT_INTRO_MAX, true) };
    await db.transaction(async (tx) => {
      // 계정 화면의 이름 저장과 같은 순서(users → 프로필)로 잠근다.
      const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId)).for('update');
      const p = await lockProfile(tx, userId);
      if (p.version !== version) throw conflict();
      await tx.update(accountProfiles).set({ ...values, version: p.version + 1 }).where(eq(accountProfiles.userId, userId));
      if (name !== u!.name) {
        await tx.update(users).set({ name }).where(eq(users.id, userId));
        await bumpShareVersion(tx, userId);
      }
    });
    return mine(userId);
  });

  route('GET', '/v1/profile/photo', async (_req, reply, userId) => {
    const [p] = await db.select({ key: accountProfiles.photoKey }).from(accountProfiles).where(eq(accountProfiles.userId, userId));
    return sendPhoto(reply, p?.key ?? null);
  });

  route('DELETE', '/v1/profile/photo', async (req, _reply, userId) => {
    await setPhoto(userId, versionOf((req.query as { version?: string }).version), null);
    return mine(userId);
  });

  // 사진 올리기만 본문을 그대로 받는다.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: PROFILE_PHOTO_MAX_BYTES }, (_req, body, done) => done(null, body));
    scope.put(
      '/v1/profile/photo',
      { preHandler: auth, bodyLimit: PROFILE_PHOTO_MAX_BYTES },
      handle(async (req, _reply, userId) => {
        const version = versionOf((req.query as { version?: string }).version);
        const data = req.body;
        if (!Buffer.isBuffer(data) || data.length === 0) throw invalid('요청이 올바르지 않아요.');
        const found = sniff(data, '');
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(found.mime)) throw invalid('사진 파일만 올릴 수 있어요.');
        const key = `users/${userId}/profile/${randomUUID()}`;
        await store().put(key, data, found.mime);
        try {
          await setPhoto(userId, version, key);
        } catch (e) {
          await store().delete(key).catch(() => undefined);
          throw e;
        }
        return mine(userId);
      }),
    );
  });

  route('GET', '/v1/users/:publicId/profile', async (req, _reply, userId): Promise<UserProfileDto> => {
    const row = await visible(userId, (req.params as { publicId: string }).publicId);
    const p = row.profile;
    const [followed] = await db.select({ at: follows.createdAt }).from(follows).where(and(eq(follows.followerId, userId), eq(follows.followeeId, p.userId)));
    return { name: row.name ?? '', pronouns: p.pronouns, bio: p.bio, lightIntro: p.lightIntro, hasPhoto: !!p.photoKey, following: !!followed, self: p.userId === userId };
  });

  route('GET', '/v1/users/:publicId/photo', async (req, reply, userId) => {
    const row = await visible(userId, (req.params as { publicId: string }).publicId);
    return sendPhoto(reply, row.profile.photoKey);
  });

  route('PUT', '/v1/users/:publicId/follow', async (req, reply, userId) => {
    const other = (await visible(userId, (req.params as { publicId: string }).publicId)).profile.userId;
    if (other === userId) throw invalid('나는 팔로우할 수 없어요.');
    await db.insert(follows).values({ followerId: userId, followeeId: other }).onConflictDoNothing();
    return reply.code(204).send();
  });

  // 그만두기는 상대를 볼 수 없게 된 뒤에도 된다.
  route('DELETE', '/v1/users/:publicId/follow', async (req, reply, userId) => {
    const { publicId } = req.params as { publicId: string };
    await db.delete(follows).where(and(eq(follows.followerId, userId), sql`${follows.followeeId} IN (SELECT ${accountProfiles.userId} FROM ${accountProfiles} WHERE ${accountProfiles.publicId} = ${publicId})`));
    return reply.code(204).send();
  });

  for (const verb of ['apply', 'discard'] as const) {
    route('POST', `/v1/profile/drafts/:id/${verb}`, async (req, reply, userId) => {
      const { id } = req.params as { id: string };
      const version = versionOf((req.body as { version?: unknown } | null)?.version);
      const done = await db.transaction(async (tx) => {
        const profile = await lockProfile(tx, userId);
        const [action] = UUID.test(id) ? await tx.select().from(pendingActions).where(and(eq(pendingActions.id, id), eq(pendingActions.userId, userId), eq(pendingActions.kind, 'profile_intro'))).for('update') : [];
        if (!action) throw new ApiError(404, 'not_found', '찾을 수 없어요.');
        if (action.state !== 'open' || action.version !== version) throw new ApiError(409, 'action_closed', '이미 닫힌 카드예요.');
        if (verb === 'discard') return { changed: false, env: await patchIntroCardTx(tx, { userId, action, state: 'dismissed', statusText: '초안을 버렸어요' }) };
        const draft = action.payload as ProfileIntroPayload;
        // 초안을 낸 뒤에 프로필이 바뀌었으면 덮지 않고 알린다. 알림을 보고 다시 누르면 바꾼다.
        if (draft.baseVersion !== profile.version) {
          return { changed: true, env: await patchIntroCardTx(tx, { userId, action, state: 'open', statusText: '그사이 프로필이 바뀌었어요. 다시 누르면 이 초안으로 바꿔요.', baseVersion: profile.version }) };
        }
        await tx.update(accountProfiles).set({ bio: draft.bio, ...(draft.lightIntro ? { lightIntro: draft.lightIntro } : {}), version: profile.version + 1 }).where(eq(accountProfiles.userId, userId));
        return { changed: false, env: await patchIntroCardTx(tx, { userId, action, state: 'done', statusText: '프로필을 바꿨어요' }) };
      });
      if (done.env) await publishEnvelope(redis, userId, done.env);
      if (done.changed) throw conflict();
      return reply.code(204).send();
    });
  }

  // App Link 가 앱을 못 잡았을 때 브라우저에 뜨는 페이지. DB 를 읽지 않는다.
  app.get('/u/:publicId', async (req, reply) => {
    const { publicId } = req.params as { publicId: string };
    if (!PUBLIC_ID.test(publicId)) return sendError(reply, unavailable());
    const platform = browserPlatform(req);
    const href = appHref(config, platform, `/u/${publicId}`);
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
      .type('text/html; charset=utf-8')
      .send(openAppPage(href, href ? '' : noAppLink(platform)));
  });
}
