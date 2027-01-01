// 주소록의 번호로 피클 사용자를 맞춘다(명세 17 §5). 인증한 계정의 주소록에서, 인증했고 찾기를 켠 계정만 찾는다.
import { and, asc, count, eq, gt, inArray, isNull, ne, notExists, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { blocks, contactGroupMembers, contacts, invites, peerErrands, neverItems, phonebookEntries, phonebookLinks, phonebookNumbers, phonebookProbes, phonebookSyncs, phonebookUnlinked, pickles, users, verifiedPhones, type DbExecutor } from '@pickle/db';
import { ownMobileNumber, type LinkedPhonebookDto, type PhonebookAskDto } from '@pickle/protocol';
import { publishEvent } from './bus.js';
import { contactNames } from './contactNames.js';
import { lockPeerPair, onConnected, onDisconnected, runPeer } from './peer/errands.js';
import type { PeerDeps, PeerWork } from './peer/ports.js';
import { isGone } from './accountDeletion.js';
import { peerAlias } from './peer/views.js';
import { openPhonebookPerson, openPhonebookText, phonebookDigits } from './phonebook.js';
import { phoneMatchHash } from './phoneIdentity.js';

export interface PhonebookMatchDeps extends PeerDeps {
  secret: string;
  probeLimit?: number;
}

/** 무엇을 맞출지: 한 계정의 주소록, 한 계정을 번호로 가진 주소록, 비우면 남은 것 모두. */
export type PhonebookScope = { owner?: string; peer?: string };

/** 한 계정이 30일에 새로 맞춰 보는 번호 수. */
const PROBE_LIMIT = 20_000;
const DAY_MS = 24 * 3600_000;
const WINDOW_MS = 30 * DAY_MS;
/** 이보다 오래 끝나지 않은 동기화는 올리는 중으로 보지 않는다. */
const SYNC_TTL_MS = 60 * 60_000;
const BATCH = 500;

/** 한 사용자의 주소록을 바꾸는 일은 차례로 한다. 두 사람 잠금보다 먼저 잡는다. */
export async function lockPhonebook(tx: DbExecutor, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`phonebook:${userId}`}, 0))`);
}

/** 아직 해시를 만들지 않은 항목을 채운다. 올리는 중인 동기화의 항목은 「끝」 뒤에 한다. */
async function hashEntries(deps: PhonebookMatchDeps, userId: string): Promise<void> {
  const running = deps.db
    .select({ id: phonebookSyncs.id })
    .from(phonebookSyncs)
    .where(and(eq(phonebookSyncs.userId, userId), isNull(phonebookSyncs.endedAt), gt(phonebookSyncs.createdAt, new Date(deps.now().getTime() - SYNC_TTL_MS))));
  for (;;) {
    const done = await deps.db.transaction(async (tx) => {
      await lockPhonebook(tx, userId);
      const rows = await tx
        .select()
        .from(phonebookEntries)
        .where(and(eq(phonebookEntries.userId, userId), isNull(phonebookEntries.hashedAt), or(isNull(phonebookEntries.syncId), sql`${phonebookEntries.syncId} NOT IN ${running}`)))
        .limit(BATCH);
      if (!rows.length) return true;
      const ids = rows.map((r) => r.id);
      const values = rows.flatMap((row) => {
        const numbers = openPhonebookPerson(deps.secret, row).numbers.items.map((n) => ownMobileNumber(n.number));
        return [...new Set(numbers.filter((n) => n !== null))].map((n) => ({ entryId: row.id, userId, hash: phoneMatchHash(deps.secret, n) }));
      });
      await tx.delete(phonebookNumbers).where(inArray(phonebookNumbers.entryId, ids));
      if (values.length) await tx.insert(phonebookNumbers).values(values);
      await tx.update(phonebookEntries).set({ hashedAt: deps.now() }).where(inArray(phonebookEntries.id, ids));
      return rows.length < BATCH;
    });
    if (done) return;
  }
}

/** 인증한 계정의 새 번호를 상한까지 맞춰 본 것으로 적는다. 넘은 번호는 창이 지난 뒤에 적는다. */
async function probe(deps: PhonebookMatchDeps, userId: string): Promise<void> {
  const now = deps.now();
  await deps.db.transaction(async (tx) => {
    await lockPhonebook(tx, userId);
    const [me] = await tx.select({ id: verifiedPhones.userId }).from(verifiedPhones).where(eq(verifiedPhones.userId, userId));
    if (!me) return;
    const [row] = await tx.select({ n: count() }).from(phonebookProbes).where(and(eq(phonebookProbes.userId, userId), gt(phonebookProbes.at, new Date(now.getTime() - WINDOW_MS))));
    const used = row!.n;
    const room = (deps.probeLimit ?? PROBE_LIMIT) - used;
    if (room <= 0) return;
    await tx.execute(sql`
      INSERT INTO ${phonebookProbes} (user_id, hash, at)
      SELECT DISTINCT n.user_id, n.hash, ${now.toISOString()}::timestamptz FROM ${phonebookNumbers} n
      WHERE n.user_id = ${userId} AND NOT EXISTS (SELECT 1 FROM ${phonebookProbes} p WHERE p.user_id = n.user_id AND p.hash = n.hash)
      LIMIT ${room}`);
  });
}

const blocked = (db: DbExecutor, a: SQL | typeof phonebookNumbers.userId, b: typeof verifiedPhones.userId) =>
  db.select({ x: sql`1` }).from(blocks).where(or(and(eq(blocks.userId, a), eq(blocks.peerUserId, b)), and(eq(blocks.userId, b), eq(blocks.peerUserId, a))));

/** 이을 수 있는 (주소록 항목, 계정). 이미 이었거나 묻는 중인 것, 다시 잇지 않는 것, 차단은 빠진다. */
function candidates(db: DbExecutor, ...where: SQL[]) {
  const me = alias(verifiedPhones, 'me');
  return db
    .select({ owner: phonebookNumbers.userId, entryId: phonebookNumbers.entryId, peer: verifiedPhones.userId, hash: phonebookNumbers.hash })
    .from(phonebookNumbers)
    .innerJoin(phonebookProbes, and(eq(phonebookProbes.userId, phonebookNumbers.userId), eq(phonebookProbes.hash, phonebookNumbers.hash)))
    .innerJoin(me, eq(me.userId, phonebookNumbers.userId))
    .innerJoin(verifiedPhones, and(eq(verifiedPhones.numberHash, phonebookNumbers.hash), eq(verifiedPhones.discoverable, true), ne(verifiedPhones.userId, phonebookNumbers.userId)))
    .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookNumbers.entryId))
    .where(
      and(
        ...where,
        notExists(db.select({ x: sql`1` }).from(phonebookLinks).where(and(eq(phonebookLinks.entryId, phonebookNumbers.entryId), eq(phonebookLinks.peerUserId, verifiedPhones.userId)))),
        notExists(db.select({ x: sql`1` }).from(phonebookUnlinked).where(and(eq(phonebookUnlinked.userId, phonebookNumbers.userId), eq(phonebookUnlinked.peerUserId, verifiedPhones.userId)))),
        notExists(blocked(db, phonebookNumbers.userId, verifiedPhones.userId)),
      ),
    )
    .orderBy(asc(phonebookNumbers.userId), asc(phonebookEntries.createdAt), asc(phonebookEntries.id), asc(verifiedPhones.verifiedAt));
}

/** 그 사람의 이 상대와의 연결. */
const linksTo = (db: DbExecutor, userId: string, peerId: string) =>
  db
    .select({ id: phonebookLinks.id, entryId: phonebookLinks.entryId, state: phonebookLinks.state })
    .from(phonebookLinks)
    .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookLinks.entryId))
    .where(and(eq(phonebookEntries.userId, userId), eq(phonebookLinks.peerUserId, peerId)));

/** ID·QR 추가와 같은 길로 내 연락처에 넣는다. 알림은 없다. */
async function addContact(w: PeerWork, userId: string, peerId: string): Promise<void> {
  const [linked] = await w.tx
    .select({ id: invites.inviterUserId })
    .from(invites)
    .where(or(and(eq(invites.inviterUserId, userId), eq(invites.usedBy, peerId)), and(eq(invites.inviterUserId, peerId), eq(invites.usedBy, userId))))
    .limit(1);
  const [mine] = await w.tx.select({ invite: users.inviteLevel, phonebook: users.phonebookLevel }).from(users).where(eq(users.id, userId));
  const [peer] = await w.tx.select({ name: users.name, contactId: pickles.contactId }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(eq(users.id, peerId));
  const [added] = await w.tx
    .insert(contacts)
    .values({ userId, peerUserId: peerId, alias: peerAlias(peer!.name, peer!.contactId ?? peerId.toUpperCase()), level: linked ? mine!.invite : mine!.phonebook, fromPhonebook: true })
    .onConflictDoNothing()
    .returning({ id: contacts.id });
  if (added) await onConnected(w, userId, peerId);
}

const changed = (deps: PeerDeps, w: PeerWork, userId: string) => w.after(() => publishEvent(deps.db, deps.redis, userId, 'contacts.changed', {}));

/** 용건을 주고받은 적이 있다. 내게 전하지 않은 상대의 용건은 모른다. */
async function talked(db: DbExecutor, userId: string, peerId: string): Promise<boolean> {
  const [seen] = await db
    .select({ id: peerErrands.id })
    .from(peerErrands)
    .where(
      or(
        and(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, peerId)),
        and(eq(peerErrands.requesterId, peerId), eq(peerErrands.responderId, userId), eq(peerErrands.noRedeliver, false)),
      ),
    )
    .limit(1);
  return !!seen;
}

async function connect(deps: PhonebookMatchDeps, c: { owner: string; entryId: string; peer: string }): Promise<void> {
  await runPeer(deps, async (w) => {
    await lockPhonebook(w.tx, c.owner);
    await lockPeerPair(w.tx, c.owner, c.peer);
    const [now] = await candidates(w.tx, eq(phonebookNumbers.entryId, c.entryId), eq(verifiedPhones.userId, c.peer));
    if (!now || (await isGone(w.tx, c.owner)) || (await isGone(w.tx, c.peer))) return;
    const link = (state: 'linked' | 'ask') => w.tx.insert(phonebookLinks).values({ entryId: c.entryId, peerUserId: c.peer, numberHash: now.hash, state });
    /** 이 항목이 이미 다른 계정과 이어져 있다. */
    const [other] = await w.tx.select({ n: count() }).from(phonebookLinks).where(and(eq(phonebookLinks.entryId, c.entryId), eq(phonebookLinks.state, 'linked')));
    const taken = other!.n > 0;
    const [had] = await linksTo(w.tx, c.owner, c.peer).limit(1);
    if (had) {
      if (had.state === 'linked' && taken) return;
      await link(had.state);
    } else {
      const [contact] = await w.tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, c.owner), eq(contacts.peerUserId, c.peer)));
      if (contact) {
        // 이미 있는 연락처에는 번호만 붙인다.
        if (taken) return;
        await link('linked');
      } else {
        if (taken || (await talked(w.tx, c.owner, c.peer))) await link('ask');
        else {
          await addContact(w, c.owner, c.peer);
          await link('linked');
        }
      }
    }
    changed(deps, w, c.owner);
  });
}

export async function matchPhonebook(deps: PhonebookMatchDeps, scope: PhonebookScope): Promise<void> {
  if (!scope.peer) {
    const owners = scope.owner
      ? [scope.owner]
      : (await deps.db.selectDistinct({ id: phonebookEntries.userId }).from(phonebookEntries)).map((r) => r.id);
    for (const owner of owners) {
      // 한 계정의 실패가 다른 계정을 막지 않게 한다. 번호가 섞일 수 있어 오류 이름만 남긴다.
      try {
        await hashEntries(deps, owner);
        await probe(deps, owner);
      } catch (e) {
        console.error('[phonebook] 주소록을 맞추지 못했다', (e as Error).name);
      }
    }
  }
  const where = [...(scope.owner ? [eq(phonebookNumbers.userId, scope.owner)] : []), ...(scope.peer ? [eq(verifiedPhones.userId, scope.peer)] : [])];
  for (const c of await candidates(deps.db, ...where)) {
    try {
      await connect(deps, c);
    } catch (e) {
      console.error('[phonebook] 연락처를 잇지 못했다', (e as Error).name);
    }
  }
}

/** 지웠던 상대의 기억을 지운다. 직접 다시 추가한 때다. */
export async function forgetUnlinked(db: DbExecutor, userId: string, peers: string[]): Promise<void> {
  if (peers.length) await db.delete(phonebookUnlinked).where(and(eq(phonebookUnlinked.userId, userId), inArray(phonebookUnlinked.peerUserId, peers)));
}

/** 그 상대와의 연결을 풀고 다시 잇지 않는다. 이어져 있던 항목의 id 를 돌려준다. */
export async function unlinkPeer(tx: DbExecutor, userId: string, peerId: string): Promise<string[]> {
  const links = await linksTo(tx, userId, peerId);
  await tx.insert(phonebookUnlinked).values({ userId, peerUserId: peerId }).onConflictDoNothing();
  if (links.length) await tx.delete(phonebookLinks).where(inArray(phonebookLinks.id, links.map((l) => l.id)));
  return links.filter((l) => l.state === 'linked').map((l) => l.entryId);
}

/** 주소록에서 추가했는데 이어진 항목이 남지 않은 연락처. */
function orphans(db: DbExecutor, ...where: SQL[]) {
  return db
    .select({ id: contacts.id, userId: contacts.userId, peer: contacts.peerUserId, touched: contacts.touched, note: contacts.note, muted: contacts.muted })
    .from(contacts)
    .where(
      and(
        eq(contacts.fromPhonebook, true),
        notExists(
          db
            .select({ x: sql`1` })
            .from(phonebookLinks)
            .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookLinks.entryId))
            .where(and(eq(phonebookEntries.userId, contacts.userId), eq(phonebookLinks.peerUserId, contacts.peerUserId), eq(phonebookLinks.state, 'linked'))),
        ),
        ...where,
      ),
    );
}

/** 손대지 않은 것은 지우고, 설정을 바꿨거나 대화한 것은 상대의 공개 이름으로 남긴다(§6). */
export async function dropOrphanContacts(deps: PhonebookMatchDeps, userId?: string): Promise<void> {
  for (const found of await orphans(deps.db, ...(userId ? [eq(contacts.userId, userId)] : []))) {
    await runPeer(deps, async (w) => {
      await lockPhonebook(w.tx, found.userId);
      await lockPeerPair(w.tx, found.userId, found.peer);
      const [c] = await orphans(w.tx, eq(contacts.id, found.id));
      if (!c) return;
      const [grouped] = await w.tx.select({ id: contactGroupMembers.contactId }).from(contactGroupMembers).where(eq(contactGroupMembers.contactId, c.id)).limit(1);
      // 말하지 않기 줄은 연락처와 함께 지워진다.
      const [never] = await w.tx.select({ id: neverItems.id }).from(neverItems).where(eq(neverItems.contactId, c.id)).limit(1);
      if (c.touched || c.note || c.muted || grouped || never || (await talked(w.tx, c.userId, c.peer))) {
        await w.tx.update(contacts).set({ fromPhonebook: false }).where(eq(contacts.id, c.id));
      } else {
        await w.tx.delete(contacts).where(eq(contacts.id, c.id));
        await onDisconnected(w, c.userId, c.peer, { blocked: false });
      }
      changed(deps, w, c.userId);
    });
  }
}

/** 이어진 연락처에 보일 이름(`contactNames`)과 합친 번호(§7). 연락처 id 로 준다. */
export async function linkedPhonebook(db: DbExecutor, secret: string, userId: string): Promise<Map<string, { fromPhonebook?: boolean; phonebook: LinkedPhonebookDto }>> {
  const rows = await db
    .select({ contactId: contacts.id, fromPhonebook: contacts.fromPhonebook, entry: phonebookEntries })
    .from(phonebookLinks)
    .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookLinks.entryId))
    .innerJoin(contacts, and(eq(contacts.userId, phonebookEntries.userId), eq(contacts.peerUserId, phonebookLinks.peerUserId)))
    .where(and(eq(phonebookEntries.userId, userId), eq(phonebookLinks.state, 'linked')))
    .orderBy(asc(phonebookEntries.createdAt), asc(phonebookEntries.id));
  const names = await contactNames(db, userId, secret);
  const out = new Map<string, { fromPhonebook?: boolean; phonebook: LinkedPhonebookDto }>();
  for (const r of rows) {
    const person = openPhonebookPerson(secret, r.entry);
    const had = out.get(r.contactId) ?? { ...(r.fromPhonebook ? { fromPhonebook: true } : {}), phonebook: { name: names.get(r.contactId)!.display, numbers: [], entryIds: [] } };
    out.set(r.contactId, had);
    had.phonebook.entryIds.push(person.id);
    for (const n of person.numbers.items) {
      if (!had.phonebook.numbers.some((x) => phonebookDigits(x.number) === phonebookDigits(n.number))) had.phonebook.numbers.push(n);
    }
  }
  return out;
}

/** 창이 지난 해시를 지우고, 남은 것(채우지 않은 항목, 상한에 밀린 번호, 놓친 일)을 맞춘다. */
export async function sweepPhonebook(deps: PhonebookMatchDeps): Promise<void> {
  await deps.db.execute(sql`
    DELETE FROM ${phonebookProbes} p WHERE p.at < ${new Date(deps.now().getTime() - WINDOW_MS).toISOString()}::timestamptz
    AND NOT EXISTS (SELECT 1 FROM ${phonebookNumbers} n WHERE n.user_id = p.user_id AND n.hash = p.hash)`);
  await matchPhonebook(deps, {});
  await dropOrphanContacts(deps);
}

/** 묻는 중인 연결 가운데 지금도 보여도 되는 것: 상대가 그 번호를 인증한 채 찾기를 켜 두었고, 차단한 사이가 아니다. */
function asking(db: DbExecutor, userId: string, ...where: SQL[]) {
  const me = alias(verifiedPhones, 'me');
  return db
    .select({ id: phonebookLinks.id, entryId: phonebookLinks.entryId, peer: phonebookLinks.peerUserId, name: phonebookEntries.name })
    .from(phonebookLinks)
    .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookLinks.entryId))
    .innerJoin(me, eq(me.userId, phonebookEntries.userId))
    .innerJoin(verifiedPhones, and(eq(verifiedPhones.userId, phonebookLinks.peerUserId), eq(verifiedPhones.numberHash, phonebookLinks.numberHash), eq(verifiedPhones.discoverable, true)))
    .innerJoin(users, and(eq(users.id, phonebookLinks.peerUserId), isNull(users.deletedAt), isNull(users.deletingAt)))
    .where(and(eq(phonebookEntries.userId, userId), eq(phonebookLinks.state, 'ask'), notExists(blocked(db, sql`${userId}::uuid`, verifiedPhones.userId)), ...where))
    .orderBy(asc(phonebookEntries.createdAt), asc(phonebookLinks.id));
}

export async function phonebookAsks(db: DbExecutor, secret: string, userId: string): Promise<PhonebookAskDto[]> {
  const rows = await asking(db, userId);
  if (!rows.length) return [];
  const taken = new Set(
    (await db.select({ entryId: phonebookLinks.entryId }).from(phonebookLinks).where(and(inArray(phonebookLinks.entryId, rows.map((r) => r.entryId)), eq(phonebookLinks.state, 'linked')))).map((r) => r.entryId),
  );
  // 한 상대는 한 번만 묻는다.
  const byPeer = new Map(rows.reverse().map((r) => [r.peer, r]));
  return [...byPeer.values()].map((r) => ({ id: r.id, name: openPhonebookText({ secret, userId, field: 'name', sealed: r.name }), kind: taken.has(r.entryId) ? 'other_account' : 'seen_before' }));
}

/** 「잇기」·「아니요」. 내가 답할 수 있는 연결이 아니면 false. */
export async function answerPhonebookAsk(deps: PhonebookMatchDeps, userId: string, linkId: string, accept: boolean): Promise<boolean> {
  const [found] = await asking(deps.db, userId, eq(phonebookLinks.id, linkId));
  if (!found) return false;
  return runPeer(deps, async (w) => {
    await lockPhonebook(w.tx, userId);
    await lockPeerPair(w.tx, userId, found.peer);
    const [link] = await asking(w.tx, userId, eq(phonebookLinks.id, linkId));
    if (!link) return false;
    const asked = (await linksTo(w.tx, userId, link.peer)).filter((l) => l.state === 'ask');
    const ids = asked.map((l) => l.id);
    if (!accept) {
      await w.tx.insert(phonebookUnlinked).values({ userId, peerUserId: link.peer }).onConflictDoNothing();
      await w.tx.delete(phonebookLinks).where(inArray(phonebookLinks.id, ids));
    } else {
      // 이름은 새 연결로 옮긴다. 앞 연락처는 상대의 공개 이름으로 남는다.
      const old = await w.tx
        .delete(phonebookLinks)
        .where(and(inArray(phonebookLinks.entryId, asked.map((l) => l.entryId)), ne(phonebookLinks.peerUserId, link.peer), eq(phonebookLinks.state, 'linked')))
        .returning({ peer: phonebookLinks.peerUserId });
      for (const { peer } of old) {
        if (!(await linksTo(w.tx, userId, peer)).some((l) => l.state === 'linked')) {
          await w.tx.update(contacts).set({ fromPhonebook: false }).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peer)));
        }
      }
      await addContact(w, userId, link.peer);
      await w.tx.update(phonebookLinks).set({ state: 'linked' }).where(inArray(phonebookLinks.id, ids));
    }
    changed(deps, w, userId);
    return true;
  });
}
