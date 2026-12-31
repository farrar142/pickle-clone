import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { contacts, pickles, users, vaultKeys, type Db } from '@pickle/db';
import { isGone, peerAlias, pendingFriendRequests, transferTakenAt } from '@pickle/events';
import type { NoticeJob } from '@pickle/queues';
import type { Redis } from 'ioredis';
import type { PushSender } from '@pickle/core/notify/push.js';

/** api 가 값을 꺼내기 전에 맡긴 일. 꺼내지 않고 끝난 요청이면 아무것도 하지 않고, 던지면 큐가 다시 한다. */
export async function runNoticeJob(o: { db: Db; redis: Redis; push?: PushSender }, job: NoticeJob): Promise<void> {
  if (job.kind === 'friend') return friendNotice(o, job);
  const at = await transferTakenAt(o.redis, job.userId, job.requestId);
  if (at === null) return;
  if (at === 'pending') throw new Error('transfer_pending');
  if (job.kind === 'push') return o.push?.sendNotice?.(job.userId, { type: 'vault_transfer', title: '새 기기가 보관함 키를 가져갔어요' });
  // 금고 화면의 줄. 새 키를 만든 뒤에는 남기지 않고, 늦게 온 job 이 더 뒤의 것을 덮지 않는다.
  const takenAt = new Date(at);
  await o.db
    .update(vaultKeys)
    .set({ takenByModel: job.model, takenAt })
    .where(and(eq(vaultKeys.userId, job.userId), eq(vaultKeys.keyId, job.keyId), or(isNull(vaultKeys.takenAt), lt(vaultKeys.takenAt, takenAt))));
}

/** 「새 친구 요청」·「친구 요청 수락됨」(명세 21 §6). 설정과 지금도 알릴 일인지는 보내는 때에 본다. */
async function friendNotice(o: { db: Db; push?: PushSender }, job: Extract<NoticeJob, { kind: 'friend' }>): Promise<void> {
  const { db } = o;
  const request = job.what === 'request';
  const [me] = await db.select({ request: users.notifyFriendRequest, accept: users.notifyFriendAccept }).from(users).where(eq(users.id, job.userId));
  if (!me || !(request ? me.request : me.accept) || (await isGone(db, job.peerId))) return;
  // 수락은 내가 그 사람을 부르는 별명으로, 요청은 상대의 이름에 별명 규칙을 걸어 부른다.
  const [mine] = await db.select({ alias: contacts.alias }).from(contacts).where(and(eq(contacts.userId, job.userId), eq(contacts.peerUserId, job.peerId)));
  if (request ? !(await pendingFriendRequests(db, job.userId)).some((r) => r.fromUserId === job.peerId) : !mine) return;
  let name = mine?.alias;
  if (!name) {
    const [peer] = await db.select({ name: users.name, contactId: pickles.contactId }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(eq(users.id, job.peerId));
    name = peerAlias(peer?.name ?? null, peer?.contactId ?? job.peerId.toUpperCase());
  }
  await o.push?.sendNotice?.(
    job.userId,
    request ? { type: 'friend_request', title: `${name} 님이 친구가 되고 싶어 해요` } : { type: 'friend_accept', title: `${name} 님이 친구 요청을 수락했어요` },
  );
}
