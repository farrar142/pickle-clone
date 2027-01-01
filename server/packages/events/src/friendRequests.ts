// 친구 요청(명세 21 §6). 연락처의 상호 추가 위에 얹는다. 만들기와 수락은 부르는 쪽이 `lockPeerPair` 를 잡은 트랜잭션에서 한다.
import { and, desc, eq, inArray, isNull, notExists, or, sql } from 'drizzle-orm';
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
  const [c] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.peerUserId, peerId)));
  return c;
}

/**
 * `userId` 가 직접 `peerId` 를 추가했다(ID·QR·전화번호·추천·수락). 추가만으로는 요청도 알림도 없다.
 * 상대가 보낸 요청이 남아 있으면 이 추가가 수락이다. `onConnected` 가 요청을 닫기 전에 부른다.
 */
export async function noteDirectAdd(tx: DbExecutor, o: { userId: string; peerId: string }): Promise<FriendNotice | null> {
  const { userId, peerId } = o;
  if (!(await contactOf(tx, peerId, userId))) return null;
  const [row] = await tx.select().from(friendRequests).where(pairOf(userId, peerId));
  if (row?.fromUserId !== peerId || (row.state !== 'pending' && row.state !== 'declined')) return null;
  await tx.update(friendRequests).set({ state: 'accepted' }).where(eq(friendRequests.id, row.id));
  return { what: 'accept', userId: peerId, peerId: userId };
}

/** 「친구 요청 보내기」. `peerId` 가 `userId` 의 연락처에 있을 때 부른다. */
export async function requestFriend(tx: DbExecutor, o: { userId: string; peerId: string; now: Date }): Promise<FriendNotice | null> {
  const { userId, peerId, now } = o;
  if (await contactOf(tx, peerId, userId)) return null;
  const [row] = await tx.select().from(friendRequests).where(pairOf(userId, peerId));
  // 보낸 요청이 남아 있으면 그대로다. 거절한 요청을 다시 눌러 되살리지 않는다.
  if (row?.fromUserId === userId && (row.state === 'pending' || row.state === 'declined')) return null;
  // 차단당했으면 알리지 않고 거절한 요청으로 남긴다. 요청한 쪽에는 거절과 똑같이 「기다리는 중」이다.
  const [blocked] = await tx.select({ id: blocks.id }).from(blocks).where(and(eq(blocks.userId, peerId), eq(blocks.peerUserId, userId)));
  const notify = !blocked && (!row?.notifiedAt || now.getTime() - row.notifiedAt.getTime() >= NOTIFY_EVERY_MS);
  const set = { fromUserId: userId, toUserId: peerId, state: blocked ? ('declined' as const) : ('pending' as const), createdAt: now, ...(notify ? { notifiedAt: now } : {}) };
  if (row) await tx.update(friendRequests).set(set).where(eq(friendRequests.id, row.id));
  else await tx.insert(friendRequests).values(set);
  return notify ? { what: 'request', userId: peerId, peerId: userId } : null;
}

/** 둘이 연결됐다(어느 길이든). 남은 요청을 닫고, 한 번 이어진 둘이라는 것을 남긴다. 알림은 없다. */
export async function settleFriendRequest(tx: DbExecutor, a: string, b: string): Promise<void> {
  const closed = await tx.update(friendRequests).set({ state: 'accepted' }).where(pairOf(a, b)).returning({ id: friendRequests.id });
  if (!closed.length) await tx.insert(friendRequests).values({ fromUserId: a, toUserId: b, state: 'accepted' }).onConflictDoNothing();
}

/** 두 사람이 한 번도 이어지거나 요청한 적이 없다. */
export async function neverLinked(tx: DbExecutor, a: string, b: string): Promise<boolean> {
  const [row] = await tx.select({ id: friendRequests.id }).from(friendRequests).where(pairOf(a, b));
  return !row;
}

/** `fromUserId` 가 `toUserId` 를 연락처에서 지웠다. 보낸 요청을 거두고, 지운 적이 있는 둘이라는 것을 남긴다(초대 링크로 다시 이어 주지 않는다). */
export async function withdrawFriendRequest(tx: DbExecutor, fromUserId: string, toUserId: string): Promise<void> {
  await tx
    .update(friendRequests)
    .set({ state: 'withdrawn' })
    .where(and(eq(friendRequests.fromUserId, fromUserId), eq(friendRequests.toUserId, toUserId), inArray(friendRequests.state, ['pending', 'declined'])));
  await tx.insert(friendRequests).values({ fromUserId, toUserId, state: 'withdrawn' }).onConflictDoNothing();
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
    .innerJoin(users, and(eq(users.id, friendRequests.fromUserId), isNull(users.deletedAt), isNull(users.deletingAt), isNull(users.suspendedAt)))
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
