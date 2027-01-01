// 연락처 ID·조회·추가·단계·차단·추가 대화·말하지 않는 것(명세 05 §11). #420
import { randomInt } from 'node:crypto';
import { and, asc, count, desc, eq, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { blocks, contactGroupMembers, contactGroups, contacts, dismissedSuggestions, friendRequests, invites, neverItems, peerErrands, peerMessages, pickles, users, type DbExecutor } from '@pickle/db';
import { addBuiltinNever, isBuiltinNever, neverList, contactNeverList, answerPhonebookAsk, bumpShareVersion, forgetUnlinked, linkedPhonebook, lockPhonebook, phonebookAsks, publishEnvelope, unlinkPeer, isGone, lockPeerPair, onConnected, onDisconnected, peerAlias, publishEvent, runPeer, type ContactFinder, declineFriendRequest, neverLinked, noteDirectAdd, pendingFriendRequests, requestFriend, type FriendNotice, type PeerWork, friendBirthdays, friendSuggestions } from '@pickle/events';
import { DELETED_USER_NAME,
  CONTACT_LEVELS,
  GROUPS_MAX,
  parsePeerAlias,
  type BlockDto,
  type ContactDto,
  type PickleLook,
  type ContactLevel,
  type ContactsResponse,
  type FriendRequestDto,
  type FriendBirthdayDto,
  type FriendSuggestionDto,
  type InboxItemDto,
  type NeverItemDto,
  localDay,
  localeOf,
  localize,
} from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { appHref, browserPlatform } from '../appLinks.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RateLimiter } from '../rateLimit.js';
import { noAppLink, openAppPage } from './appTicket.js';
import { forgetPerson } from './phonebook.js';

/** 헷갈리는 0·1·I·O 를 뺀 32글자. */
const ID_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ID_SHAPE = new RegExp(`^[${ID_ALPHABET}]{10}$`);
const newContactId = (): string => Array.from({ length: 10 }, () => ID_ALPHABET[randomInt(ID_ALPHABET.length)]).join('');

/**
 * 손으로 적은 ID 의 공백·`-`·대소문자를 받아 준다. 꼴이 아니면 null.
 * 서버가 뽑은 ID 는 대문자로, 사용자가 지은 ID(명세 16 §6)는 소문자로 돌려준다.
 */
export function parseContactId(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 40) return null;
  const s = input.replace(/[\s-]/g, '');
  if (ID_SHAPE.test(s.toUpperCase())) return s.toUpperCase();
  return /^[A-Za-z0-9_]{3,20}$/.test(s) ? s.toLowerCase() : null;
}

export { peerAlias };

/** 조회·추가가 함께 쓰는 한도(사용자·IP 마다). */
const LOOKUP_MAX = 20;
const LOOKUP_WINDOW_MS = 60 * 60 * 1000;
const NEVER_MAX = 30;
/** 말풍선에서 바로 지정한 말이 그대로 들어간다. 직접 적는 칸의 길이는 앱이 더 짧게 둔다. */
const NEVER_LENGTH = 500;
const NOTE_MAX = 500;
const INBOX_MAX = 20;
const BULK_MAX = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const uuid = (v: unknown): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw notFound();
  return v;
};
const body = (req: FastifyRequest): Record<string, unknown> => (typeof req.body === 'object' && req.body ? (req.body as Record<string, unknown>) : {});

const contactCols = { id: contacts.id, alias: contacts.alias, level: contacts.level, note: contacts.note, muted: contacts.muted };

export function dbContactFinder(db: DbExecutor): ContactFinder {
  return {
    async find(key) {
      const [row] = await db
        .select({ userId: pickles.userId, pickleName: pickles.name, ownerName: users.name })
        .from(pickles)
        .innerJoin(users, eq(users.id, pickles.userId))
        .where(inArray(pickles.contactId, [key, key.toLowerCase()]));
      return row ? { userId: row.userId, pickleName: row.pickleName ?? '', ownerName: row.ownerName ?? '' } : null;
    },
  };
}

/** 내 연락처 ID(없으면 만든다). 피클이 없으면 null. */
export async function ensureContactId(db: DbExecutor, userId: string): Promise<string | null> {
  await db.update(pickles).set({ contactId: newContactId() }).where(and(eq(pickles.userId, userId), isNull(pickles.contactId)));
  const [p] = await db.select({ contactId: pickles.contactId }).from(pickles).where(eq(pickles.userId, userId));
  return p?.contactId ?? null;
}

export function registerContactRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, config } = ctx;
  const auth = requireAuth(ctx);
  const finder = dbContactFinder(db);
  /** 번호 인증을 켠 서버(명세 17). */
  const identity = config.sms && config.phonebookKey ? { secret: config.phonebookKey } : null;
  const limiter = new RateLimiter(LOOKUP_MAX, LOOKUP_WINDOW_MS, ctx.now);

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handler: Handler) =>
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

  const changed = (userId: string) => publishEvent(db, redis, userId, 'contacts.changed', {});

  /** 상대들의 피클 모습. 내가 차단했거나 삭제한 사용자는 빠진다. 상대가 나를 차단한 것은 드러내지 않는다(명세 21 §6). */
  async function looksFor(userId: string, peerIds: string[]): Promise<Map<string, PickleLook>> {
    if (!peerIds.length) return new Map();
    const rows = await db
      .select({ userId: pickles.userId, look: pickles.look })
      .from(pickles)
      .innerJoin(users, eq(users.id, pickles.userId))
      .where(
        and(
          inArray(pickles.userId, peerIds),
          isNull(users.deletedAt),
          notExists(db.select({ x: sql`1` }).from(blocks).where(and(eq(blocks.userId, userId), eq(blocks.peerUserId, pickles.userId)))),
        ),
      );
    return new Map(rows.map((r) => [r.userId, r.look as PickleLook]));
  }

  async function contactIdOf(userId: string): Promise<string> {
    const id = await ensureContactId(db, userId);
    if (!id) throw notFound();
    return id;
  }

  /** ID 로 상대를 찾는다. 맞든 틀리든 한 번으로 센다. */
  async function findById(req: FastifyRequest, userId: string) {
    const waits = [`user:${userId}`, `ip:${req.ip}`].map((k) => limiter.hit(k)).filter((w) => w !== null);
    if (waits.length) {
      const wait = Math.max(...waits);
      throw new ApiError(429, 'rate_limited', '시도가 너무 많아요. 잠시 뒤에 다시 해 주세요.', { retryAfterSeconds: wait }, { 'retry-after': String(wait) });
    }
    const key = parseContactId(body(req).contactId);
    const found = key ? await finder.find(key) : null;
    if (!key || !found || (await isGone(db, found.userId))) throw new ApiError(404, 'not_found', '찾을 수 없는 ID 예요.');
    if (found.userId === userId) throw new ApiError(400, 'self_contact', '내 ID 예요.');
    return { ...found, contactId: key };
  }

  /** 상대의 이름과, 별명을 지을 때 쓸 ID. */
  async function peerName(tx: DbExecutor, userId: string): Promise<string> {
    const [row] = await tx
      .select({ name: users.name, contactId: pickles.contactId, deletedAt: users.deletedAt })
      .from(users)
      .leftJoin(pickles, eq(pickles.userId, users.id))
      .where(eq(users.id, userId));
    if (row?.deletedAt) return DELETED_USER_NAME;
    return peerAlias(row?.name ?? null, row?.contactId ?? userId.toUpperCase());
  }

  /** 내가 참여자로 볼 수 있는 용건의 상대. 전하지 않는 용건은 응답자에게 없다. */
  async function errandPeer(tx: DbExecutor, userId: string, errandId: string) {
    const [e] = await tx
      .select({ requesterId: peerErrands.requesterId, responderId: peerErrands.responderId, noRedeliver: peerErrands.noRedeliver })
      .from(peerErrands)
      .where(eq(peerErrands.id, errandId));
    if (e?.requesterId === userId) return { peerId: e.responderId, responder: false };
    if (e?.responderId === userId && !e.noRedeliver) return { peerId: e.requesterId, responder: true };
    throw notFound();
  }

  route('GET', '/v1/contact-id', async (_req, _reply, userId) => ({ contactId: await contactIdOf(userId) }));

  route('POST', '/v1/contact-id/rotate', async (_req, _reply, userId) => {
    const [p] = await db.update(pickles).set({ contactId: newContactId() }).where(eq(pickles.userId, userId)).returning({ contactId: pickles.contactId });
    if (!p) throw notFound();
    return { contactId: p.contactId };
  });

  route('POST', '/v1/contacts/lookup', async (req, _reply, userId) => {
    const { pickleName, ownerName, userId: peerId } = await findById(req, userId);
    const look = (await looksFor(userId, [peerId])).get(peerId);
    return { pickleName, ownerName, ...(look ? { look } : {}) };
  });

  /** 추가 대화의 용건: 내가 아직 추가·차단하지 않은 상대마다 가장 새 것 하나. */
  async function inbox(userId: string): Promise<InboxItemDto[]> {
    const rows = await db
      .selectDistinctOn([peerErrands.requesterId], {
        errandId: peerErrands.id,
        requesterId: peerErrands.requesterId,
        firstLine: peerMessages.text,
        createdAt: peerErrands.createdAt,
      })
      .from(peerErrands)
      .innerJoin(peerMessages, and(eq(peerMessages.errandId, peerErrands.id), eq(peerMessages.n, 1), eq(peerMessages.senderId, peerErrands.requesterId)))
      .where(
        and(
          eq(peerErrands.responderId, userId),
          eq(peerErrands.noRedeliver, false),
          ne(peerErrands.state, 'closed'),
          notExists(db.select({ x: sql`1` }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerErrands.requesterId)))),
          notExists(db.select({ x: sql`1` }).from(blocks).where(and(eq(blocks.userId, userId), eq(blocks.peerUserId, peerErrands.requesterId)))),
        ),
      )
      .orderBy(peerErrands.requesterId, desc(peerErrands.createdAt));
    const newest = rows.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()).slice(0, INBOX_MAX);
    return Promise.all(
      newest.map(async (r) => ({ errandId: r.errandId, name: await peerName(db, r.requesterId), firstLine: r.firstLine, createdAt: r.createdAt.toISOString() })),
    );
  }

  route('GET', '/v1/peer/inbox', async (_req, _reply, userId) => ({ items: await inbox(userId) }));

  route('GET', '/v1/contacts', async (req, _reply, userId): Promise<ContactsResponse> => {
    const found = await db
      .select({ ...contactCols, peerId: contacts.peerUserId, deletedAt: users.deletedAt })
      .from(contacts)
      .innerJoin(users, eq(users.id, contacts.peerUserId))
      .where(eq(contacts.userId, userId))
      .orderBy(asc(contacts.alias), asc(contacts.id));
    const looks = await looksFor(userId, found.map((r) => r.peerId));
    const states = await notFriends(userId, found.map((r) => r.peerId));
    const rows = found.map(({ peerId, deletedAt, ...r }) => ({ ...r, ...(!deletedAt && states.has(peerId) ? { friend: states.get(peerId)! } : {}), ...(deletedAt ? { alias: localize(localeOf(req.headers['accept-language']), DELETED_USER_NAME) } : {}), ...(looks.get(peerId) ? { look: looks.get(peerId)! } : {}) }));
    const inboxCount = (await inbox(userId)).length;
    if (!identity) return { contacts: rows, inboxCount };
    const linked = await linkedPhonebook(db, identity.secret, userId);
    const asks = await phonebookAsks(db, identity.secret, userId);
    return { contacts: rows.map((r) => ({ ...r, ...linked.get(r.id) })), inboxCount, ...(asks.length ? { asks } : {}) };
  });

  if (identity) {
    // 「이 사람이 아니에요」: 연락처만 지우고 주소록 항목은 남긴다. 다시 잇지 않는다(명세 17 §6).
    route('POST', '/v1/contacts/:id/unlink', async (req, reply, userId) => {
      const id = uuid((req.params as { id: string }).id);
      const mine = and(eq(contacts.id, id), eq(contacts.userId, userId));
      const [found] = await db.select({ peerId: contacts.peerUserId }).from(contacts).where(mine);
      if (!found) throw notFound();
      await runPeer(ctx.peer, async (w) => {
        await lockPhonebook(w.tx, userId);
        await lockPeerPair(w.tx, userId, found.peerId);
        const [gone] = await w.tx.delete(contacts).where(mine).returning({ fromPhonebook: contacts.fromPhonebook });
        if (!gone) throw notFound();
        const links = await unlinkPeer(w.tx, userId, found.peerId);
        // 주소록과 이어지지 않은 연락처에는 없는 동작이다. 던지면 지운 것도 되돌아간다.
        if (!gone.fromPhonebook && !links.length) throw notFound();
        await onDisconnected(w, userId, found.peerId, { blocked: false });
        w.after(() => changed(userId));
      });
      return reply.status(204).send();
    });

    route('POST', '/v1/phonebook/links/:id', async (req, reply, userId) => {
      const id = uuid((req.params as { id: string }).id);
      const { accept } = body(req);
      if (typeof accept !== 'boolean') throw invalid();
      if (!(await answerPhonebookAsk({ ...ctx.peer, secret: identity.secret }, userId, id, accept))) throw notFound();
      return reply.status(204).send();
    });
  }

  /** 직접 추가(ID·QR·초대 링크·요청 수락) 하나. 연락처 쌍 잠금을 잡은 트랜잭션에서 부른다. */
  async function addDirect(
    w: PeerWork,
    o: { userId: string; peerId: string; alias: string; level?: ContactLevel; groups: string[] },
  ): Promise<{ contact: ContactDto; added: boolean; notice: FriendNotice | null }> {
    const { userId, peerId, alias, groups } = o;
    if (await isGone(w.tx, peerId)) throw notFound();
    // 직접 추가하면 그 상대를 지웠던 기억도 지운다(명세 17 §6).
    if (identity) await forgetUnlinked(w.tx, userId, [peerId]);
    // 다시 추가하는 것은 차단을 푸는 것이다.
    await w.tx.delete(blocks).where(and(eq(blocks.userId, userId), eq(blocks.peerUserId, peerId)));
    // 초대 링크로 이어진 둘이면 요청에 단계가 없을 때 내 기본 공개 범위로 넣는다(명세 16 §8).
    const [linked] = await w.tx
      .select({ level: users.inviteLevel })
      .from(users)
      .innerJoin(invites, or(and(eq(invites.inviterUserId, userId), eq(invites.usedBy, peerId)), and(eq(invites.inviterUserId, peerId), eq(invites.usedBy, userId))))
      .where(eq(users.id, userId))
      .limit(1);
    const initial = o.level ?? linked?.level;
    const [inserted] = await w.tx
      .insert(contacts)
      .values({ userId, peerUserId: peerId, alias, ...(initial ? { level: initial } : {}) })
      .onConflictDoNothing()
      .returning(contactCols);
    // `onConnected` 가 요청을 닫기 전에 본다.
    const notice = await noteDirectAdd(w.tx, { userId, peerId });
    const invited = linked ? await connectInvited(w, userId, peerId) : false;
    const [contact] = inserted ? [inserted] : await w.tx.select(contactCols).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerId)));
    if (inserted && groups.length) {
      const mine = await w.tx.select({ id: contactGroups.id }).from(contactGroups).where(and(eq(contactGroups.userId, userId), inArray(contactGroups.id, groups))).for('share');
      if (mine.length !== groups.length) throw notFound();
      await w.tx.insert(contactGroupMembers).values(groups.map((groupId) => ({ groupId, contactId: inserted.id })));
    }
    if (inserted || invited) {
      await onConnected(w, userId, peerId);
      w.after(() => changed(userId));
    }
    return { contact: contact! as ContactDto, added: !!inserted, notice };
  }

  /**
   * 초대 링크로 이어진 둘은 한 사람이 처음 추가하면 상대 연락처에도 들어가 바로 친구가 된다.
   * 한 번 이어졌거나 요청이 있었던 둘, 상대가 나를 차단한 경우는 그대로 둔다.
   */
  async function connectInvited(w: PeerWork, userId: string, peerId: string): Promise<boolean> {
    if (!(await neverLinked(w.tx, userId, peerId))) return false;
    const [blocked] = await w.tx.select({ id: blocks.id }).from(blocks).where(and(eq(blocks.userId, peerId), eq(blocks.peerUserId, userId)));
    if (blocked) return false;
    const [me] = await w.tx.select({ name: users.name, contactId: pickles.contactId }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(eq(users.id, userId));
    const [peer] = await w.tx.select({ level: users.inviteLevel }).from(users).where(eq(users.id, peerId));
    const [theirs] = await w.tx
      .insert(contacts)
      .values({ userId: peerId, peerUserId: userId, alias: peerAlias(me!.name, me!.contactId ?? userId.toUpperCase()), level: peer!.level })
      .onConflictDoNothing()
      .returning({ id: contacts.id });
    if (theirs) w.after(() => changed(peerId));
    return !!theirs;
  }

  /**
   * 커밋 뒤에 부른다. 받는 사람의 연락처 화면을 새로 고치고 알림을 맡긴다. 기다리지 않는다:
   * 응답 시간이나 실패로 알림이 갔는지(차단당했는지)가 드러나지 않는다.
   */
  function announce(req: FastifyRequest, notice: FriendNotice | null): void {
    if (!notice) return;
    Promise.all([changed(notice.userId), ctx.noticeQueue.add('friend', { kind: 'friend', ...notice })]).catch((e) =>
      req.log.error({ error: (e as Error).name }, '친구 알림을 맡기지 못함'),
    );
  }

  /**
   * 아직 친구가 아닌 상대. 내가 보낸 요청이 남아 있으면 `pending` 이다(거절과 차단도 같다).
   * 상대의 차단은 보지 않는다 — 봐서 달라지면 차단이 드러난다.
   */
  async function notFriends(userId: string, peerIds: string[]): Promise<Map<string, 'pending' | 'none'>> {
    if (!peerIds.length) return new Map();
    const back = await db.select({ id: contacts.userId }).from(contacts).where(and(eq(contacts.peerUserId, userId), inArray(contacts.userId, peerIds)));
    const asked = await db
      .select({ id: friendRequests.toUserId })
      .from(friendRequests)
      .where(and(eq(friendRequests.fromUserId, userId), inArray(friendRequests.toUserId, peerIds), inArray(friendRequests.state, ['pending', 'declined'])));
    const friends = new Set(back.map((r) => r.id));
    const waiting = new Set(asked.map((r) => r.id));
    return new Map(peerIds.filter((id) => !friends.has(id)).map((id) => [id, waiting.has(id) ? 'pending' : 'none']));
  }

  // 「친구 요청 보내기」: 요청과 알림은 여기서만 생긴다. 옛 앱의 「친구 추가」도 이 길이다.
  route('POST', '/v1/contacts/:id/request', async (req, reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const [found] = await db.select({ peerId: contacts.peerUserId }).from(contacts).where(and(eq(contacts.id, id), eq(contacts.userId, userId)));
    if (!found) throw notFound();
    const notice = await runPeer(ctx.peer, async (w) => {
      await lockPeerPair(w.tx, userId, found.peerId);
      if (await isGone(w.tx, found.peerId)) throw notFound();
      const [mine] = await w.tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, id), eq(contacts.userId, userId)));
      if (!mine) throw notFound();
      return requestFriend(w.tx, { userId, peerId: found.peerId, now: w.now });
    });
    announce(req, notice);
    return reply.status(204).send();
  });

  route('GET', '/v1/friends/birthdays', async (_req, _reply, userId) => {
    const [me] = await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    const items: FriendBirthdayDto[] = await friendBirthdays(db, userId, localDay(ctx.now(), me!.timezone));
    return { items };
  });

  route('GET', '/v1/friends/suggestions', async (_req, _reply, userId) => {
    const found = await friendSuggestions(db, userId, localDay(ctx.now(), 'UTC'));
    const looks = await looksFor(userId, found.map((r) => r.userId));
    const items: FriendSuggestionDto[] = found.map((r) => ({
      id: r.userId,
      name: peerAlias(r.name, r.contactId ?? r.userId.toUpperCase()),
      mutual: r.mutual,
      ...(looks.get(r.userId) ? { look: looks.get(r.userId)! } : {}),
    }));
    return { items };
  });

  /** 지금도 추천에 있는 사람만 넣거나 넘길 수 있다. */
  async function suggested(userId: string, raw: unknown): Promise<string> {
    const peerId = uuid(raw);
    if (!(await friendSuggestions(db, userId, localDay(ctx.now(), 'UTC'))).some((r) => r.userId === peerId)) throw notFound();
    return peerId;
  }

  route('POST', '/v1/friends/suggestions/:id/add', async (req, reply, userId) => {
    const peerId = await suggested(userId, (req.params as { id: string }).id);
    const { contact, notice } = await runPeer(ctx.peer, async (w) => {
      await lockPeerPair(w.tx, userId, peerId);
      return addDirect(w, { userId, peerId, alias: await peerName(w.tx, peerId), groups: [] });
    });
    announce(req, notice);
    if (config.sms) await ctx.phonebookQueue.add('match', { owner: userId });
    return reply.status(201).send(contact);
  });

  route('DELETE', '/v1/friends/suggestions/:id', async (req, reply, userId) => {
    const peerId = await suggested(userId, (req.params as { id: string }).id);
    await db.insert(dismissedSuggestions).values({ userId, peerUserId: peerId }).onConflictDoNothing();
    return reply.status(204).send();
  });

  route('GET', '/v1/friend-requests', async (_req, _reply, userId) => {
    const pending = await pendingFriendRequests(db, userId);
    const looks = await looksFor(userId, pending.map((r) => r.fromUserId));
    const items: FriendRequestDto[] = await Promise.all(
      pending.map(async (r) => ({ id: r.id, name: await peerName(db, r.fromUserId), createdAt: r.createdAt.toISOString(), ...(looks.get(r.fromUserId) ? { look: looks.get(r.fromUserId)! } : {}) })),
    );
    return { items };
  });

  route('POST', '/v1/friend-requests/:id/accept', async (req, _reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const [found] = await pendingFriendRequests(db, userId, { id });
    if (!found) throw notFound();
    const peerId = found.fromUserId;
    const { contact, notice } = await runPeer(ctx.peer, async (w) => {
      await lockPeerPair(w.tx, userId, peerId);
      // 그 사이에 거두었거나 거절·차단했을 수 있다.
      if (!(await pendingFriendRequests(w.tx, userId, { id })).length) throw notFound();
      return addDirect(w, { userId, peerId, alias: await peerName(w.tx, peerId), groups: [] });
    });
    announce(req, notice);
    if (config.sms) await ctx.phonebookQueue.add('match', { owner: userId });
    return contact;
  });

  // 요청한 쪽에는 아무것도 달라지지 않는다.
  route('POST', '/v1/friend-requests/:id/decline', async (req, reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const [found] = await pendingFriendRequests(db, userId, { id });
    if (!found) throw notFound();
    await declineFriendRequest(db, userId, found.fromUserId);
    await changed(userId);
    return reply.status(204).send();
  });

  route('POST', '/v1/contacts', async (req, reply, userId) => {
    // 추가 확인 화면은 공개 범위와 그룹을 함께 정한다(명세 16 §9). 새로 추가할 때만 쓴다.
    const { errandId, level, groupIds } = body(req);
    if (level !== undefined && !CONTACT_LEVELS.includes(level as ContactLevel)) throw invalid();
    if (groupIds !== undefined && (!Array.isArray(groupIds) || groupIds.length > GROUPS_MAX)) throw invalid();
    const groups = [...new Set(((groupIds as unknown[] | undefined) ?? []).map((v) => uuid(v).toLowerCase()))];
    let peerId: string;
    let alias: string;
    if (errandId !== undefined) {
      const found = await errandPeer(db, userId, uuid(errandId));
      if (!found.responder) throw notFound();
      peerId = found.peerId;
      alias = await peerName(db, peerId);
    } else {
      const found = await findById(req, userId);
      peerId = found.userId;
      alias = peerAlias(found.ownerName, found.contactId);
    }
    const { contact, added, notice } = await runPeer(ctx.peer, async (w) => {
      await lockPeerPair(w.tx, userId, peerId);
      return addDirect(w, { userId, peerId, alias, level: level as ContactLevel | undefined, groups });
    });
    announce(req, notice);
    // 주소록에 있던 사람이면 번호를 붙인다.
    if (config.sms) await ctx.phonebookQueue.add('match', { owner: userId });
    return reply.status(added ? 201 : 200).send(contact);
  });

  /** 공개 범위 화면의 「옮기기」. 하나라도 내 연락처가 아니면 아무것도 바꾸지 않는다(명세 16 §8). */
  route('PATCH', '/v1/contacts/levels', async (req, _reply, userId) => {
    const { ids, level } = body(req);
    if (!Array.isArray(ids) || !ids.length || ids.length > BULK_MAX || !CONTACT_LEVELS.includes(level as ContactLevel)) throw invalid();
    const wanted = [...new Set(ids.map((v: unknown) => uuid(v).toLowerCase()))];
    const moved = await db.transaction(async (tx) => {
      const rows = await tx
        .update(contacts)
        .set({ level: level as ContactLevel, touched: true })
        .where(and(inArray(contacts.id, wanted), eq(contacts.userId, userId)))
        .returning(contactCols);
      if (rows.length !== wanted.length) throw notFound();
      await bumpShareVersion(tx, userId);
      return rows;
    });
    await changed(userId);
    return { contacts: moved };
  });

  route('PATCH', '/v1/contacts/:id', async (req, _reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const { level, note, alias, muted } = body(req);
    const set: Partial<typeof contacts.$inferInsert> = {};
    if (level !== undefined) {
      if (!CONTACT_LEVELS.includes(level as ContactLevel)) throw invalid();
      set.level = level as ContactLevel;
    }
    if (note !== undefined) {
      if (typeof note !== 'string' || note.length > NOTE_MAX) throw invalid();
      set.note = note.trim();
    }
    if (alias !== undefined) {
      const parsed = typeof alias === 'string' ? parsePeerAlias(alias) : null;
      if (!parsed) throw new ApiError(400, 'alias_invalid', '별명은 2~20자의 한글·일본어·영문·숫자로 정해 주세요.');
      set.alias = parsed;
    }
    if (muted !== undefined) {
      if (typeof muted !== 'boolean') throw invalid();
      set.muted = muted;
    }
    if (!Object.keys(set).length) throw invalid();
    set.touched = true;
    const contact = await db.transaction(async (tx) => {
      // 별명을 고치면 그때부터 주소록 이름이 아니라 그 별명으로 부른다(명세 17 §7).
      if (set.alias !== undefined) await tx.update(contacts).set({ fromPhonebook: false }).where(and(eq(contacts.id, id), eq(contacts.userId, userId), ne(contacts.alias, set.alias)));
      const [row] = await tx.update(contacts).set(set).where(and(eq(contacts.id, id), eq(contacts.userId, userId))).returning(contactCols);
      if (!row) throw notFound();
      // 알림 끄기는 말하는 쪽에 들어가지 않는다.
      if (level !== undefined || note !== undefined || alias !== undefined) await bumpShareVersion(tx, userId);
      return row;
    });
    await changed(userId);
    return contact;
  });

  route('DELETE', '/v1/contacts/:id', async (req, reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const mine = and(eq(contacts.id, id), eq(contacts.userId, userId));
    const [found] = await db.select({ peerId: contacts.peerUserId }).from(contacts).where(mine);
    if (!found) throw notFound();
    await runPeer(ctx.peer, async (w) => {
      if (identity) await lockPhonebook(w.tx, userId);
      await lockPeerPair(w.tx, userId, found.peerId);
      const [gone] = await w.tx.delete(contacts).where(mine).returning({ id: contacts.id });
      if (!gone) throw notFound();
      if (identity) {
        const envs = await forgetPerson(w.tx, { secret: identity.secret, userId, peerId: found.peerId, now: new Date(ctx.now()) });
        w.after(async () => {
          for (const env of envs) await publishEnvelope(redis, userId, env);
        });
      }
      await onDisconnected(w, userId, found.peerId, { blocked: false });
      w.after(() => changed(userId));
    });
    return reply.status(204).send();
  });

  route('GET', '/v1/blocks', async (_req, _reply, userId) => {
    const rows = await db.select({ id: blocks.id, peerId: blocks.peerUserId }).from(blocks).where(eq(blocks.userId, userId)).orderBy(desc(blocks.createdAt), asc(blocks.id));
    const items: BlockDto[] = await Promise.all(rows.map(async (r) => ({ id: r.id, name: await peerName(db, r.peerId) })));
    return { items };
  });

  // `contact` 는 연락처 행의 id 다.
  route('POST', '/v1/blocks', async (req, reply, userId) => {
    const { contact, errandId } = body(req);
    let peerId: string;
    if (contact !== undefined) {
      const [c] = await db.select({ peerId: contacts.peerUserId }).from(contacts).where(and(eq(contacts.id, uuid(contact)), eq(contacts.userId, userId)));
      if (!c) throw notFound();
      peerId = c.peerId;
    } else if (errandId !== undefined) {
      peerId = (await errandPeer(db, userId, uuid(errandId))).peerId;
    } else throw invalid();
    const id = await runPeer(ctx.peer, async (w) => {
      await lockPeerPair(w.tx, userId, peerId);
      await w.tx.delete(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerId)));
      await w.tx.insert(blocks).values({ userId, peerUserId: peerId }).onConflictDoNothing();
      await declineFriendRequest(w.tx, userId, peerId);
      await onDisconnected(w, userId, peerId, { blocked: true });
      w.after(() => changed(userId));
      const [b] = await w.tx.select({ id: blocks.id }).from(blocks).where(and(eq(blocks.userId, userId), eq(blocks.peerUserId, peerId)));
      return b!.id;
    });
    const dto: BlockDto = { id, name: await peerName(db, peerId) };
    return reply.status(201).send(dto);
  });

  route('DELETE', '/v1/blocks/:id', async (req, reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    const [gone] = await db.delete(blocks).where(and(eq(blocks.id, id), eq(blocks.userId, userId))).returning({ id: blocks.id });
    if (!gone) throw notFound();
    await changed(userId);
    return reply.status(204).send();
  });

  route('GET', '/v1/peer/never', async (req, _reply, userId) => ({ items: await neverList(db, userId, localeOf(req.headers['accept-language'])) }));

  route('GET', '/v1/contacts/:id/never', async (req, _reply, userId) => ({ items: await contactNeverList(db, userId, uuid((req.params as { id: string }).id)) }));

  route('POST', '/v1/peer/never', async (req, reply, userId) => {
    const raw = body(req).text;
    const text = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length > NEVER_LENGTH) throw invalid();
    const contactId = body(req).contactId === undefined ? undefined : uuid(body(req).contactId);
    const item = await db.transaction(async (tx) => {
      // 사용자 행 갱신이 먼저라 같은 사람의 추가가 줄 서고, 줄 수를 넘기지 않는다.
      await bumpShareVersion(tx, userId);
      if (contactId) {
        const [own] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.userId, userId))).for('share');
        if (!own) throw notFound();
        if ((await contactNeverList(tx, userId, contactId)).length >= NEVER_MAX) throw new ApiError(409, 'never_full', `${NEVER_MAX}줄까지 적을 수 있어요.`);
        const [row] = await tx.insert(neverItems).values({ userId, contactId, text }).returning({ id: neverItems.id, text: neverItems.text });
        return row!;
      }
      if (isBuiltinNever(text)) {
        await addBuiltinNever(tx, userId);
        const [builtin] = await tx.select({ id: neverItems.id }).from(neverItems).where(and(eq(neverItems.userId, userId), eq(neverItems.builtin, true)));
        return { id: builtin!.id, text };
      }
      const [{ n }] = (await tx.select({ n: count() }).from(neverItems).where(and(eq(neverItems.userId, userId), eq(neverItems.builtin, false), isNull(neverItems.contactId)))) as [{ n: number }];
      if (n >= NEVER_MAX) throw new ApiError(409, 'never_full', `${NEVER_MAX}줄까지 적을 수 있어요.`);
      const [row] = await tx.insert(neverItems).values({ userId, text }).returning({ id: neverItems.id, text: neverItems.text });
      return row!;
    });
    return reply.status(201).send(item satisfies NeverItemDto);
  });

  route('DELETE', '/v1/peer/never/:id', async (req, reply, userId) => {
    const id = uuid((req.params as { id: string }).id);
    await db.transaction(async (tx) => {
      const [gone] = await tx.delete(neverItems).where(and(eq(neverItems.id, id), eq(neverItems.userId, userId))).returning({ id: neverItems.id });
      if (!gone) throw notFound();
      await bumpShareVersion(tx, userId);
    });
    return reply.status(204).send();
  });

  // App Link 가 앱을 못 잡았을 때 브라우저에 뜨는 페이지. DB 를 읽지 않는다.
  app.get('/add/:contactId', async (req, reply) => {
    const id = parseContactId((req.params as { contactId: string }).contactId);
    if (!id) return sendError(reply, notFound());
    const platform = browserPlatform(req);
    const href = appHref(config, platform, `/add/${id}`);
    return reply
      .header('cache-control', 'no-store')
      .header('referrer-policy', 'no-referrer')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'")
      .type('text/html; charset=utf-8')
      .send(openAppPage(href, href ? '' : noAppLink(platform)));
  });
}
