// 번호 연락처 `/v1/phonebook`(명세 15 §6). 이름과 번호는 로그에 남기지 않는다.
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { devices, phoneCalls, phonebookDeleted, phonebookEntries, phonebookLinks, phonebookSyncs, phonebookUnlinked, sessions, verifiedPhones, type DbExecutor, users } from '@pickle/db';
import {
  closePhoneAction,
  dropOrphanContacts,
  forgetUnlinked,
  phoneMatchHash,
  unlinkPeer,
  lockPhonebook,
  lockPhoneAction,
  mergePhonebook,
  openPhonebookPerson,
  phonebookDeletedHash,
  publishEnvelope,
  samePersonKey,
  sealPhonebookText,
  type Envelope,
  type PhonebookField,
  type PhonebookNumber,
  type PhonebookNumbers,
  type PhonebookPerson as Person,
  bumpShareVersion,
} from '@pickle/events';
import { ownMobileNumber, PEER_SHARES } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { closeConnectCards } from '../connectCards.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 한 계정의 사람 수. */
const MAX_ENTRIES = 10_000;
const MAX_CHUNK = 1_000;
const CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_NAME = 120;
const MAX_NUMBERS = 20;
const MAX_NUMBER = 40;
const MAX_IDS = 50;
/** 끝나지 않은 동기화를 버리는 때. */
const SYNC_TTL_MS = 60 * 60_000;

const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const full = () => new ApiError(409, 'phonebook_full', '연락처는 10,000명까지 담을 수 있어요.');

/** 항목을 지운다. 그 사람에게 걸려던 확인 카드는 만료시키고 번호를 지운다. 지난 전화 기록은 남는다. */
async function removeEntries(tx: DbExecutor, userId: string, ids: string[], now: Date): Promise<Envelope[]> {
  const envs: Envelope[] = [];
  for (let i = 0; i < ids.length; i += MAX_CHUNK) {
    const part = ids.slice(i, i + MAX_CHUNK);
    const waiting = await tx
      .select({ id: phoneCalls.id })
      .from(phoneCalls)
      .where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.phonebookEntryId, part), eq(phoneCalls.status, 'awaiting_approval')));
    for (const { id } of waiting) {
      const action = await lockPhoneAction(tx, userId, id);
      if (action?.state === 'open') {
        const closed = await closePhoneAction(tx, { userId, action, state: 'expired', statusText: '연락처를 지웠어요', now, wipe: true });
        envs.push(...closed.envs);
      }
      await tx.update(phoneCalls).set({ status: 'cancelled', endedAt: now, label: '', number: null, numberHash: null }).where(eq(phoneCalls.id, id));
    }
    await tx.delete(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, part)));
  }
  return envs;
}

/**
 * 연락처를 지울 때 이어진 주소록 항목을 함께 지우고 번호·계정을 기억한다(명세 17 §6).
 * 다른 계정과도 이어진 항목은 남기고 이 상대의 연결만 푼다.
 */
export async function forgetPerson(tx: DbExecutor, o: { secret: string; userId: string; peerId: string; now: Date }): Promise<Envelope[]> {
  const { secret, userId } = o;
  const ids = await unlinkPeer(tx, userId, o.peerId);
  if (!ids.length) return [];
  const shared = new Set((await tx.select({ id: phonebookLinks.entryId }).from(phonebookLinks).where(and(inArray(phonebookLinks.entryId, ids), eq(phonebookLinks.state, 'linked')))).map((r) => r.id));
  const own = ids.filter((id) => !shared.has(id));
  if (!own.length) return [];
  const rows = await tx.select().from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, own)));
  const hashes = rows.map((r) => openPhonebookPerson(secret, r)).flatMap((p) => p.numbers.items.map((n) => phonebookDeletedHash({ secret, userId, name: p.name, number: n.number })));
  await tx.insert(phonebookDeleted).values(hashes.map((hash) => ({ userId, hash }))).onConflictDoNothing();
  return removeEntries(tx, userId, own, o.now);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const cleanName = (v: unknown) => (typeof v === 'string' ? [...v.trim()].slice(0, MAX_NAME).join('').trim() : '');
const cleanRegion = (v: unknown) => (typeof v === 'string' && /^[A-Za-z]{2}$/.test(v) ? v.toUpperCase() : null);

/** 받은 번호 목록에서 쓰는 칸만 남긴다. */
function cleanNumbers(v: unknown): PhonebookNumber[] {
  if (!Array.isArray(v)) return [];
  const out: PhonebookNumber[] = [];
  for (const n of v) {
    if (!isObject(n) || typeof n.number !== 'string') continue;
    const number = n.number.trim().slice(0, MAX_NUMBER);
    if (!/\d/.test(number)) continue;
    out.push({ number, label: n.label === 'work' || n.label === 'home' ? n.label : 'mobile' });
    if (out.length === MAX_NUMBERS) break;
  }
  return out;
}

const view = (people: Person[]) =>
  mergePhonebook(people).map((p) => ({ id: p.id, name: p.name, numbers: p.numbers.items, alias: p.alias, source: p.deviceId === null ? ('manual' as const) : ('device' as const) }));

type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string, sessionId: string) => Promise<unknown>;

export function registerPhonebookRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, config } = ctx;
  const secret = config.phonebookKey;
  if (!secret) return;
  const auth = requireAuth(ctx);

  const route = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, handle: Handler, bodyLimit?: number) =>
    app.route({
      method,
      url,
      preHandler: auth,
      ...(bodyLimit ? { bodyLimit } : {}),
      handler: async (req, reply) => {
        try {
          return await handle(req, reply, req.auth!.userId, req.auth!.sessionId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          throw e;
        }
      },
    });

  const seal = (userId: string, field: PhonebookField, text: string) => sealPhonebookText({ secret, userId, field, text });
  const person = (row: typeof phonebookEntries.$inferSelect): Person => openPhonebookPerson(secret, row);
  const hashes = (userId: string, name: string, numbers: PhonebookNumber[]) =>
    numbers.map((n) => phonebookDeletedHash({ secret, userId, name, number: n.number }));

  const all = async (tx: DbExecutor, userId: string) =>
    (await tx.select().from(phonebookEntries).where(eq(phonebookEntries.userId, userId))).map(person);

  /** 한 사용자의 목록을 바꾸는 일은 차례로 한다. */
  const locked = <T>(userId: string, work: (tx: DbExecutor) => Promise<T>) =>
    db.transaction(async (tx) => {
      await lockPhonebook(tx, userId);
      return work(tx);
    });

  /** 번호 인증을 켠 서버만 주소록을 맞춘다(명세 17 §5). 응답에는 가입 여부가 없다. */
  const match = async (userId: string) => {
    if (config.sms) await ctx.phonebookQueue.add('match', { owner: userId });
  };

  const publish = async (userId: string, envs: Envelope[]) => {
    for (const env of envs) await publishEnvelope(redis, userId, env);
  };

  const remove = (tx: DbExecutor, userId: string, ids: string[]) => removeEntries(tx, userId, ids, new Date(now()));
  /** 항목이 빠진 뒤, 다른 항목이 남지 않은 자동 추가 연락처를 정리한다(명세 17 §6). */
  const drop = async (userId: string) => {
    if (config.sms) await dropOrphanContacts({ ...ctx.peer, secret }, userId);
  };

  const sessionDevice = async (sessionId: string) => {
    const [row] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    if (!row?.deviceId) throw invalid();
    return row.deviceId;
  };

  /** 이 기기가 올리는 중인 동기화. */
  const running = async (tx: DbExecutor, userId: string, deviceId: string, id: string) => {
    if (!UUID.test(id)) throw notFound();
    const [row] = await tx
      .select()
      .from(phonebookSyncs)
      .where(and(eq(phonebookSyncs.id, id), eq(phonebookSyncs.userId, userId), eq(phonebookSyncs.deviceId, deviceId), isNull(phonebookSyncs.endedAt)))
      .limit(1);
    if (!row || row.createdAt.getTime() <= now() - SYNC_TTL_MS) throw notFound();
    return row;
  };
  /** 다 불러온 것이 아니면 끝나도 지우지 않는다. */
  const keeps = (sync: { partial: boolean; total: number }) => sync.partial || sync.total > MAX_ENTRIES;

  route('GET', '/v1/phonebook', async (_req, _reply, userId, sessionId) => {
    const [me] = await db.select({ deviceId: sessions.deviceId }).from(sessions).where(eq(sessions.id, sessionId)).limit(1);
    const people = await all(db, userId);
    const synced = await db.select().from(phonebookSyncs).where(and(eq(phonebookSyncs.userId, userId), isNotNull(phonebookSyncs.endedAt))).orderBy(desc(phonebookSyncs.endedAt));
    const ids = [...new Set([...synced.map((s) => s.deviceId), ...people.flatMap((p) => (p.deviceId ? [p.deviceId] : []))])];
    const known = ids.length ? await db.select({ id: devices.id, model: devices.model }).from(devices).where(and(eq(devices.userId, userId), inArray(devices.id, ids))) : [];
    const [u] = await db.select({ share: users.phoneContactsShare }).from(users).where(eq(users.id, userId)).limit(1);
    return {
      peerShare: u!.share,
      // 앱이 「동의하고 연결」을 누른 계정을 가린다.
      account: userId,
      devices: ids.map((deviceId) => ({
        deviceId,
        model: known.find((d) => d.id === deviceId)?.model ?? null,
        count: people.filter((p) => p.deviceId === deviceId).length,
        syncedAt: synced.find((s) => s.deviceId === deviceId)?.endedAt?.toISOString() ?? null,
        current: deviceId === me?.deviceId,
      })),
      items: view(people),
    };
  });

  route('GET', '/v1/phonebook/entries', async (req, _reply, userId) => {
    const query = (req.query as { ids?: unknown }).ids;
    const ids = typeof query === 'string' ? query.split(',').filter((id) => UUID.test(id)).slice(0, MAX_IDS) : [];
    const rows = ids.length ? await db.select().from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, ids))) : [];
    // 카드가 가리킨 항목마다 하나씩 — 합치지 않는다.
    return { items: rows.map(person).flatMap((p) => view([p])) };
  });

  route('POST', '/v1/phonebook/syncs', async (req, _reply, userId, sessionId) => {
    const body = isObject(req.body) ? req.body : {};
    const { total, partial } = body;
    if (!Number.isInteger(total) || (total as number) < 0 || typeof partial !== 'boolean') throw invalid();
    const deviceId = await sessionDevice(sessionId);
    return locked(userId, async (tx) => {
      await tx.delete(phonebookSyncs).where(
        and(
          eq(phonebookSyncs.userId, userId),
          isNull(phonebookSyncs.endedAt),
          or(eq(phonebookSyncs.deviceId, deviceId), lt(phonebookSyncs.createdAt, new Date(now() - SYNC_TTL_MS))),
        ),
      );
      const [row] = await tx
        .insert(phonebookSyncs)
        .values({ userId, deviceId, total: Math.min(total as number, 2_147_483_647), partial, createdAt: new Date(now()) })
        .returning({ id: phonebookSyncs.id });
      return { syncId: row!.id };
    });
  });

  route(
    'PUT',
    '/v1/phonebook/syncs/:syncId/chunks/:n',
    async (req, _reply, userId, sessionId) => {
      const body = isObject(req.body) ? req.body : {};
      if (!Array.isArray(body.contacts) || body.contacts.length > MAX_CHUNK) throw invalid();
      const region = cleanRegion(body.region);
      const incoming = new Map<string, { name: string; items: PhonebookNumber[] }>();
      for (const c of body.contacts) {
        if (!isObject(c) || typeof c.id !== 'string' || !c.id || c.id.length > 1_024 || c.id.includes('\0')) continue;
        const name = cleanName(c.name);
        const items = cleanNumbers(c.numbers);
        if (name && items.length) incoming.set(c.id, { name, items });
      }
      const deviceId = await sessionDevice(sessionId);
      const { syncId } = req.params as { syncId: string };
      return locked(userId, async (tx) => {
        const sync = await running(tx, userId, deviceId, syncId);
        const gone = new Set((await tx.select({ hash: phonebookDeleted.hash }).from(phonebookDeleted).where(eq(phonebookDeleted.userId, userId))).map((r) => r.hash));
        const wanted = [...incoming].filter(([, c]) => !hashes(userId, c.name, c.items).some((hash) => gone.has(hash)));
        if (!wanted.length) return { capped: false };
        // 끝나면 지워질 이 기기의 옛 항목은 자리를 차지하지 않는다.
        const [used] = await tx
          .select({ n: count() })
          .from(phonebookEntries)
          .where(
            and(
              eq(phonebookEntries.userId, userId),
              keeps(sync) ? undefined : sql`(${phonebookEntries.deviceId} IS DISTINCT FROM ${deviceId} OR ${phonebookEntries.syncId} = ${sync.id})`,
            ),
          );
        const present = await tx
          .select({ externalId: phonebookEntries.externalId })
          .from(phonebookEntries)
          .where(
            and(
              eq(phonebookEntries.userId, userId),
              eq(phonebookEntries.deviceId, deviceId),
              inArray(phonebookEntries.externalId, wanted.map(([id]) => id)),
              keeps(sync) ? undefined : eq(phonebookEntries.syncId, sync.id),
            ),
          );
        const counted = new Set(present.map((r) => r.externalId));
        let room = MAX_ENTRIES - used!.n;
        const taken = wanted.filter(([id]) => counted.has(id) || room-- > 0);
        const capped = taken.length < wanted.length;
        if (taken.length) {
          await tx
            .insert(phonebookEntries)
            .values(taken.map(([externalId, c]) => ({
              userId,
              deviceId,
              externalId,
              name: seal(userId, 'name', c.name),
              numbers: seal(userId, 'numbers', JSON.stringify({ region, items: c.items } satisfies PhonebookNumbers)),
              syncId: sync.id,
            })))
            .onConflictDoUpdate({
              target: [phonebookEntries.userId, phonebookEntries.deviceId, phonebookEntries.externalId],
              targetWhere: sql`${phonebookEntries.externalId} IS NOT NULL`,
              set: { name: sql`excluded.name`, numbers: sql`excluded.numbers`, hashedAt: null, syncId: sync.id, updatedAt: new Date(now()) },
            });
        }
        if (capped) await tx.update(phonebookSyncs).set({ partial: true, total: Math.max(sync.total, MAX_ENTRIES + 1) }).where(eq(phonebookSyncs.id, sync.id));
        return { capped };
      });
    },
    CHUNK_BYTES,
  );

  route('POST', '/v1/phonebook/syncs/:syncId/end', async (req, _reply, userId, sessionId) => {
    const deviceId = await sessionDevice(sessionId);
    const { syncId } = req.params as { syncId: string };
    const done = await locked(userId, async (tx) => {
      const sync = await running(tx, userId, deviceId, syncId);
      const mine = and(eq(phonebookEntries.userId, userId), eq(phonebookEntries.deviceId, deviceId));
      let envs: Envelope[] = [];
      if (!keeps(sync)) {
        const stale = await tx.select({ id: phonebookEntries.id }).from(phonebookEntries).where(and(mine, sql`${phonebookEntries.syncId} IS DISTINCT FROM ${sync.id}`));
        envs = await remove(tx, userId, stale.map((r) => r.id));
      }
      await tx.delete(phonebookSyncs).where(and(eq(phonebookSyncs.userId, userId), eq(phonebookSyncs.deviceId, deviceId), ne(phonebookSyncs.id, sync.id)));
      await tx.update(phonebookSyncs).set({ endedAt: new Date(now()) }).where(eq(phonebookSyncs.id, sync.id));
      envs.push(...(await closeConnectCards(tx, userId, 'phonebook')).envs);
      const [n] = await tx.select({ n: count() }).from(phonebookEntries).where(mine);
      // `total` 이 10,000 을 넘었거나 조각에서 잘렸다.
      return { envs, result: { count: n!.n, capped: sync.total > MAX_ENTRIES } };
    });
    await publish(userId, done.envs);
    await drop(userId);
    await match(userId);
    return done.result;
  });

  route('DELETE', '/v1/phonebook', async (req, reply, userId) => {
    const { deviceId } = req.query as { deviceId?: unknown };
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) throw invalid();
    const envs = await locked(userId, async (tx) => {
      const rows = await tx.select({ id: phonebookEntries.id }).from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), eq(phonebookEntries.deviceId, deviceId)));
      const envs = await remove(tx, userId, rows.map((r) => r.id));
      await tx.delete(phonebookSyncs).where(and(eq(phonebookSyncs.userId, userId), eq(phonebookSyncs.deviceId, deviceId)));
      const [left] = await tx.select({ n: count() }).from(phonebookEntries).where(eq(phonebookEntries.userId, userId));
      const [synced] = await tx.select({ n: count() }).from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), isNotNull(phonebookEntries.deviceId)));
      if (!synced!.n) {
        // 다시 가져오면 「말하지 않음」부터다.
        const off = await tx.update(users).set({ phoneContactsShare: 'never' }).where(and(eq(users.id, userId), eq(users.phoneContactsShare, 'by_level'))).returning({ id: users.id });
        if (off.length) await bumpShareVersion(tx, userId);
      }
      if (!left!.n) {
        // 주소록이 하나도 남지 않으면 삭제 기억도 지운다(명세 17 §6).
        if (config.sms) {
          await tx.delete(phonebookDeleted).where(eq(phonebookDeleted.userId, userId));
          await tx.delete(phonebookUnlinked).where(eq(phonebookUnlinked.userId, userId));
        }
      }
      return envs;
    });
    await publish(userId, envs);
    await drop(userId);
    return reply.status(204).send();
  });

  route('PATCH', '/v1/phonebook', async (req, reply, userId) => {
    const body = (req.body ?? {}) as { peerShare?: unknown };
    const peerShare = PEER_SHARES.find((p) => p === body.peerShare);
    if (!peerShare || Object.keys(body).length !== 1) throw invalid();
    await db.transaction(async (tx) => {
      const [u] = await tx.select({ share: users.phoneContactsShare }).from(users).where(eq(users.id, userId)).for('update');
      if (peerShare === 'never' && u!.share !== 'never') await bumpShareVersion(tx, userId);
      await tx.update(users).set({ phoneContactsShare: peerShare }).where(eq(users.id, userId));
    });
    return reply.status(204).send();
  });

  /** 직접 넣은 이름·번호. 보낸 칸만 본다. */
  const typed = (body: Record<string, unknown>) => {
    const name = body.name === undefined ? undefined : cleanName(body.name);
    const items = body.numbers === undefined ? undefined : cleanNumbers(body.numbers);
    if (name === '' || items?.length === 0) throw invalid();
    return { name, items };
  };
  const revive = (tx: DbExecutor, userId: string, name: string, items: PhonebookNumber[]) =>
    tx.delete(phonebookDeleted).where(and(eq(phonebookDeleted.userId, userId), inArray(phonebookDeleted.hash, hashes(userId, name, items))));

  route('POST', '/v1/phonebook/entries', async (req, _reply, userId) => {
    const body = isObject(req.body) ? req.body : {};
    const { name, items } = typed(body);
    if (!name || !items) throw invalid();
    const added = await locked(userId, async (tx) => {
      const [used] = await tx.select({ n: count() }).from(phonebookEntries).where(eq(phonebookEntries.userId, userId));
      if (used!.n >= MAX_ENTRIES) throw full();
      await revive(tx, userId, name, items);
      // 번호를 직접 넣으면 그 번호의 상대를 지웠던 기억을 지운다(명세 17 §6).
      if (config.sms) {
        const wanted = items.flatMap((n) => {
          const number = ownMobileNumber(n.number);
          return number ? [phoneMatchHash(secret, number)] : [];
        });
        const peers = wanted.length ? await tx.select({ id: verifiedPhones.userId }).from(verifiedPhones).where(inArray(verifiedPhones.numberHash, wanted)) : [];
        await forgetUnlinked(tx, userId, peers.map((p) => p.id));
      }
      const [row] = await tx
        .insert(phonebookEntries)
        .values({ userId, name: seal(userId, 'name', name), numbers: seal(userId, 'numbers', JSON.stringify({ region: cleanRegion(body.region), items } satisfies PhonebookNumbers)) })
        .returning({ id: phonebookEntries.id });
      return { id: row!.id };
    });
    await match(userId);
    return added;
  });

  const owned = async (tx: DbExecutor, userId: string, id: string) => {
    if (!UUID.test(id)) throw notFound();
    const [row] = await tx.select().from(phonebookEntries).where(and(eq(phonebookEntries.id, id), eq(phonebookEntries.userId, userId))).limit(1);
    if (!row) throw notFound();
    return person(row);
  };

  route('PATCH', '/v1/phonebook/entries/:id', async (req, reply, userId) => {
    const body = isObject(req.body) ? req.body : {};
    const { name, items } = typed(body);
    if (!name && !items) throw invalid();
    await locked(userId, async (tx) => {
      const had = await owned(tx, userId, (req.params as { id: string }).id);
      if (had.deviceId !== null) throw new ApiError(409, 'imported_contact', '휴대폰에서 고친 뒤 다시 불러와 주세요.');
      const next = { name: name ?? had.name, items: items ?? had.numbers.items };
      await revive(tx, userId, next.name, next.items);
      await tx
        .update(phonebookEntries)
        .set({
          name: seal(userId, 'name', next.name),
          numbers: seal(userId, 'numbers', JSON.stringify({ region: cleanRegion(body.region) ?? had.numbers.region, items: next.items } satisfies PhonebookNumbers)),
          hashedAt: null,
          updatedAt: new Date(now()),
        })
        .where(eq(phonebookEntries.id, had.id));
    });
    await match(userId);
    return reply.status(204).send();
  });

  /** 목록에서 한 사람으로 보이던 항목을 모두 지우고, 다시 불러와도 되살리지 않는다. */
  route('DELETE', '/v1/phonebook/entries/:id', async (req, reply, userId) => {
    const envs = await locked(userId, async (tx) => {
      const one = await owned(tx, userId, (req.params as { id: string }).id);
      const same = (await all(tx, userId)).filter((p) => samePersonKey(p) === samePersonKey(one));
      await tx
        .insert(phonebookDeleted)
        .values(hashes(userId, one.name, one.numbers.items).map((hash) => ({ userId, hash })))
        .onConflictDoNothing();
      return remove(tx, userId, same.map((p) => p.id));
    });
    await publish(userId, envs);
    await drop(userId);
    return reply.status(204).send();
  });
}
