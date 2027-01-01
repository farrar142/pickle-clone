// 친구 요청(명세 21 §6). 연락처의 상호 추가 위에 얹는다. 만들기와 수락은 부르는 쪽이 `lockPeerPair` 를 잡은 트랜잭션에서 한다.
import { and, desc, eq, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { blocks, contacts, friendRequests, users, type DbExecutor } from '@pickle/db';

/** 같은 두 사람의 「새 친구 요청」 알림은 이 사이에 한 번이다. */
const NOTIFY_EVERY_MS = 30 * 24 * 60 * 60 * 1000;

/** 보낼 알림. `userId` 가 받는 사람이다. */
export interface FriendNotice {
  what: 'request' | 'accept';
  userId: string;
  peerId: string;
}

const pairOf = (a: string, b: string) =>
  or(and(eq(friendRequests.fromUserId, a), eq(friendRequests.toUserId, b)), and(eq(friendRequests.fromUserId, b), eq(friendRequests.toUserId, a)));

async function contactOf(tx: DbExecutor, userId: string, peerId: string) {
  const [c] = await tx.select({ fromPhonebook: contacts.fromPhonebook }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerId)));
  return c;
}

/**
 * `userId` 가 직접 `peerId` 를 추가했다(ID·QR·초대 링크·수락). `inserted` 는 이번에 연락처가 새로 생겼는가.
 * 주소록 자동 추가와 이관은 부르지 않는다.
 */
export async function noteDirectAdd(tx: DbExecutor, o: { userId: string; peerId: string; inserted: boolean; now: Date }): Promise<FriendNotice | null> {
  const { userId, peerId, now } = o;
  const [row] = await tx.select().from(friendRequests).where(pairOf(userId, peerId));
  const theirs = await contactOf(tx, peerId, userId);
  if (theirs) {
    if (!o.inserted) return null;
    // 상대가 먼저 추가했다. 자동 추가만 한 상대는 요청한 적이 없어 알리지 않는다.
    const notify = row ? row.state !== 'accepted' && row.fromUserId === peerId : !theirs.fromPhonebook;
    if (row) await tx.update(friendRequests).set({ state: 'accepted' }).where(eq(friendRequests.id, row.id));
    else await tx.insert(friendRequests).values({ fromUserId: peerId, toUserId: userId, state: 'accepted' });
    return notify ? { what: 'accept', userId: peerId, peerId: userId } : null;
  }
  // 이미 있던 연락처를 다시 추가한 것은 거절한 요청을 되살리지 않는다.
  // 친구였다가 상대가 지운 사이(`accepted`)는 다시 요청한다.
  if (!o.inserted && row?.fromUserId === userId && row.state !== 'accepted') return null;
  // 차단당했으면 알리지 않고 거절한 요청으로 남긴다. 요청한 쪽에는 거절과 똑같이 「기다리는 중」이다.
  const [blocked] = await tx.select({ id: blocks.id }).from(blocks).where(and(eq(blocks.userId, peerId), eq(blocks.peerUserId, userId)));
  const notify = !blocked && (!row?.notifiedAt || now.getTime() - row.notifiedAt.getTime() >= NOTIFY_EVERY_MS);
  const set = { fromUserId: userId, toUserId: peerId, state: blocked ? ('declined' as const) : ('pending' as const), createdAt: now, ...(notify ? { notifiedAt: now } : {}) };
  if (row) await tx.update(friendRequests).set(set).where(eq(friendRequests.id, row.id));
  else await tx.insert(friendRequests).values(set);
  return notify ? { what: 'request', userId: peerId, peerId: userId } : null;
}

/** 둘이 연결됐다(어느 길이든). 남은 요청을 닫는다. 알림은 없다. */
export async function settleFriendRequest(tx: DbExecutor, a: string, b: string): Promise<void> {
  await tx.update(friendRequests).set({ state: 'accepted' }).where(and(pairOf(a, b), ne(friendRequests.state, 'accepted')));
}

/** `toUserId` 가 `fromUserId` 의 요청을 거절한다. 차단도 거절이라 차단을 풀어도 되살아나지 않는다. */
export async function declineFriendRequest(tx: DbExecutor, toUserId: string, fromUserId: string): Promise<void> {
  await tx.update(friendRequests).set({ state: 'declined' }).where(and(eq(friendRequests.toUserId, toUserId), eq(friendRequests.fromUserId, fromUserId), eq(friendRequests.state, 'pending')));
}

/** 내가 답할 수 있는 받은 요청, 새 것부터. */
export async function pendingFriendRequests(db: DbExecutor, userId: string, o: { id?: string } = {}): Promise<Array<{ id: string; fromUserId: string; createdAt: Date }>> {
  const theirs = alias(contacts, 'theirs');
  return db
    .select({ id: friendRequests.id, fromUserId: friendRequests.fromUserId, createdAt: friendRequests.createdAt })
    .from(friendRequests)
    .innerJoin(theirs, and(eq(theirs.userId, friendRequests.fromUserId), eq(theirs.peerUserId, friendRequests.toUserId)))
    .innerJoin(users, and(eq(users.id, friendRequests.fromUserId), isNull(users.deletedAt), isNull(users.deletingAt)))
    .where(
      and(
        eq(friendRequests.toUserId, userId),
        eq(friendRequests.state, 'pending'),
        ...(o.id ? [eq(friendRequests.id, o.id)] : []),
        notExists(db.select({ x: sql`1` }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, friendRequests.fromUserId)))),
        notExists(
          db
            .select({ x: sql`1` })
            .from(blocks)
            .where(or(and(eq(blocks.userId, userId), eq(blocks.peerUserId, friendRequests.fromUserId)), and(eq(blocks.userId, friendRequests.fromUserId), eq(blocks.peerUserId, userId)))),
        ),
      ),
    )
    .orderBy(desc(friendRequests.createdAt), desc(friendRequests.id));
}
