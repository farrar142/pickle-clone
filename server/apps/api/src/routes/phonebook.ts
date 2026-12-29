// 번호 연락처 `/v1/phonebook`(명세 15 §6). 이름과 번호는 로그에 남기지 않는다.
import { and, count, desc, eq, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { devices, phoneCalls, phonebookDeleted, phonebookEntries, phonebookSyncs, sessions, type DbExecutor } from '@pickle/db';
import {
  closePhoneAction,
  lockPhoneAction,
  openPhonebookText,
  phonebookDeletedHash,
  phonebookDigits,
  publishEnvelope,
  sealPhonebookText,
  type Envelope,
  type PhonebookField,
  type PhonebookNumber,
  type PhonebookNumbers,
} from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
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

interface Person {
  id: string;
  name: string;
  numbers: PhonebookNumbers;
  alias: string | null;
  deviceId: string | null;
}

/** 이름과 번호가 같으면 한 사람이다. */
const sameKey = (p: Person) => JSON.stringify([p.name, [...new Set(p.numbers.items.map((n) => phonebookDigits(n.number)))].sort()]);

/** 같은 사람을 하나로. 직접 추가한 것의 id 를 앞세운다. */
function merged(people: Person[]) {
  const by = new Map<string, Person>();
  for (const p of people) {
    const k = sameKey(p);
    const had = by.get(k);
    if (!had) by.set(k, p);
    else by.set(k, { ...(had.deviceId !== null && p.deviceId === null ? p : had), alias: had.alias ?? p.alias });
  }
  return [...by.values()]
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
    .map((p) => ({ id: p.id, name: p.name, numbers: p.numbers.items, alias: p.alias, source: p.deviceId === null ? ('manual' as const) : ('device' as const) }));
}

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
  const open = (userId: string, field: PhonebookField, sealed: string) => openPhonebookText({ secret, userId, field, sealed });
  const person = (row: typeof phonebookEntries.$inferSelect): Person => ({
    id: row.id,
    name: open(row.userId, 'name', row.name),
    numbers: JSON.parse(open(row.userId, 'numbers', row.numbers)) as PhonebookNumbers,
    alias: row.alias === null ? null : open(row.userId, 'alias', row.alias),
    deviceId: row.deviceId,
  });
  const hashes = (userId: string, name: string, numbers: PhonebookNumber[]) =>
    numbers.map((n) => phonebookDeletedHash({ secret, userId, name, number: n.number }));

  const all = async (tx: DbExecutor, userId: string) =>
    (await tx.select().from(phonebookEntries).where(eq(phonebookEntries.userId, userId))).map(person);

  /** 한 사용자의 목록을 바꾸는 일은 차례로 한다. */
  const locked = <T>(userId: string, work: (tx: DbExecutor) => Promise<T>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`phonebook:${userId}`}, 0))`);
      return work(tx);
    });

  const publish = async (userId: string, envs: Envelope[]) => {
    for (const env of envs) await publishEnvelope(redis, userId, env);
  };

  /** 항목을 지운다. 그 사람에게 걸려던 확인 카드는 만료시키고 번호를 지운다. 지난 전화 기록은 남는다. */
  async function remove(tx: DbExecutor, userId: string, ids: string[]): Promise<Envelope[]> {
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
          const closed = await closePhoneAction(tx, { userId, action, state: 'expired', statusText: '연락처를 지웠어요', now: new Date(now()), wipe: true });
          envs.push(...closed.envs);
        }
        await tx.update(phoneCalls).set({ status: 'cancelled', endedAt: new Date(now()), label: '', number: null, numberHash: null }).where(eq(phoneCalls.id, id));
      }
      await tx.delete(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, part)));
    }
    return envs;
  }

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
    return {
      // 앱이 「동의하고 연결」을 누른 계정을 가린다.
      account: userId,
      devices: ids.map((deviceId) => ({
        deviceId,
        model: known.find((d) => d.id === deviceId)?.model ?? null,
        count: people.filter((p) => p.deviceId === deviceId).length,
        syncedAt: synced.find((s) => s.deviceId === deviceId)?.endedAt?.toISOString() ?? null,
        current: deviceId === me?.deviceId,
      })),
      items: merged(people),
    };
  });

  route('GET', '/v1/phonebook/entries', async (req, _reply, userId) => {
    const query = (req.query as { ids?: unknown }).ids;
    const ids = typeof query === 'string' ? query.split(',').filter((id) => UUID.test(id)).slice(0, MAX_IDS) : [];
    const rows = ids.length ? await db.select().from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), inArray(phonebookEntries.id, ids))) : [];
    // 카드가 가리킨 항목마다 하나씩 — 합치지 않는다.
    return { items: rows.map(person).flatMap((p) => merged([p])) };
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
              set: { name: sql`excluded.name`, numbers: sql`excluded.numbers`, syncId: sync.id, updatedAt: new Date(now()) },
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
      const [n] = await tx.select({ n: count() }).from(phonebookEntries).where(mine);
      // `total` 이 10,000 을 넘었거나 조각에서 잘렸다.
      return { envs, result: { count: n!.n, capped: sync.total > MAX_ENTRIES } };
    });
    await publish(userId, done.envs);
    return done.result;
  });

  route('DELETE', '/v1/phonebook', async (req, reply, userId) => {
    const { deviceId } = req.query as { deviceId?: unknown };
    if (typeof deviceId !== 'string' || !UUID.test(deviceId)) throw invalid();
    const envs = await locked(userId, async (tx) => {
      const rows = await tx.select({ id: phonebookEntries.id }).from(phonebookEntries).where(and(eq(phonebookEntries.userId, userId), eq(phonebookEntries.deviceId, deviceId)));
      const envs = await remove(tx, userId, rows.map((r) => r.id));
      await tx.delete(phonebookSyncs).where(and(eq(phonebookSyncs.userId, userId), eq(phonebookSyncs.deviceId, deviceId)));
      return envs;
    });
    await publish(userId, envs);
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
    return locked(userId, async (tx) => {
      const [used] = await tx.select({ n: count() }).from(phonebookEntries).where(eq(phonebookEntries.userId, userId));
      if (used!.n >= MAX_ENTRIES) throw full();
      await revive(tx, userId, name, items);
      const [row] = await tx
        .insert(phonebookEntries)
        .values({ userId, name: seal(userId, 'name', name), numbers: seal(userId, 'numbers', JSON.stringify({ region: cleanRegion(body.region), items } satisfies PhonebookNumbers)) })
        .returning({ id: phonebookEntries.id });
      return { id: row!.id };
    });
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
          updatedAt: new Date(now()),
        })
        .where(eq(phonebookEntries.id, had.id));
    });
    return reply.status(204).send();
  });

  /** 목록에서 한 사람으로 보이던 항목을 모두 지우고, 다시 불러와도 되살리지 않는다. */
  route('DELETE', '/v1/phonebook/entries/:id', async (req, reply, userId) => {
    const envs = await locked(userId, async (tx) => {
      const one = await owned(tx, userId, (req.params as { id: string }).id);
      const same = (await all(tx, userId)).filter((p) => sameKey(p) === sameKey(one));
      await tx
        .insert(phonebookDeleted)
        .values(hashes(userId, one.name, one.numbers.items).map((hash) => ({ userId, hash })))
        .onConflictDoNothing();
      return remove(tx, userId, same.map((p) => p.id));
    });
    await publish(userId, envs);
    return reply.status(204).send();
  });
}
