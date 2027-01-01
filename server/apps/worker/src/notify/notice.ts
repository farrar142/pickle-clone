import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { contacts, pickles, users, vaultKeys, type Db } from '@pickle/db';
import { birthdaysDue, isGone, peerAlias, pendingFriendRequests, phoneKinds, postMessage, transferTakenAt } from '@pickle/events';
import { DEFAULT_TIME_ZONE, PHONE_LOCATION_BACKGROUND } from '@pickle/protocol';
import type { NoticeJob } from '@pickle/queues';
import type { Redis } from 'ioredis';
import type { PushSender } from '@pickle/core/notify/push.js';
import { isQuiet } from '@pickle/core/notify/quiet.js';

/** api 가 값을 꺼내기 전에 맡긴 일. 꺼내지 않고 끝난 요청이면 아무것도 하지 않고, 던지면 큐가 다시 한다. */
export async function runNoticeJob(o: { db: Db; redis: Redis; push?: PushSender }, job: NoticeJob): Promise<void> {
  if (job.kind === 'friend') return friendNotice(o, job);
  if (job.kind === 'location') return nearbyTalk(o, job);
  if (job.kind === 'login') return o.push?.sendNotice?.(job.userId, { type: 'login_request', title: '새 기기에서 로그인하려고 해요' }, { ttlMs: 10 * 60_000 });
  if (job.kind === 'new_login') return o.push?.sendNotice?.(job.userId, { type: 'new_login', title: '전화번호로 새로 로그인했어요' });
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

const NEARBY_TEXT = {
  arrive: '도착했네요. 근처에서 필요한 게 있으면 말해 주세요.',
  leave: '이제 출발하네요. 가는 길이 필요하면 말해 주세요.',
  move: '멀리 왔네요. 이 근처에서 필요한 게 있으면 말해 주세요.',
} as const;

/** 장소 도착·출발과 먼 이동 때 거는 말(명세 21 §16.29). 조용한 시간에는 알림 없이 대화에만 남긴다. */
async function nearbyTalk(o: { db: Db; redis: Redis; push?: PushSender }, job: Extract<NoticeJob, { kind: 'location' }>): Promise<void> {
  const [me] = await o.db.select({ timezone: users.timezone, quietOn: users.quietOn, quietFrom: users.quietFrom, quietTo: users.quietTo }).from(users).where(eq(users.id, job.userId));
  // 그 사이에 껐으면 말하지 않는다.
  if (!me || !(await phoneKinds(o.db, job.userId)).has(PHONE_LOCATION_BACKGROUND)) return;
  const text = NEARBY_TEXT[job.event];
  const posted = await postMessage(o.db, o.redis, { userId: job.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `nearby:${job.at}` });
  if (!posted.created || isQuiet(new Date(job.at), me.timezone ?? DEFAULT_TIME_ZONE, me)) return;
  await o.push?.sendNotice?.(job.userId, { type: 'nearby', title: text });
}

/** 이미 알린 생일을 적어 두는 시간. 하루가 지나면 다시 걸리지 않는다. */
const BIRTHDAY_SENT_S = 3 * 24 * 60 * 60;

/** 오늘 생일인 친구를 한 번씩 알린다(명세 21 §16.16). */
export async function sweepBirthdays(o: { db: Db; redis: Redis; push?: PushSender }, now: Date): Promise<void> {
  const failed: unknown[] = [];
  for (const due of await birthdaysDue(o.db, now)) {
    const key = `birthday:${due.userId}:${due.peerId}:${due.year}`;
    if (!(await o.redis.set(key, '1', 'EX', BIRTHDAY_SENT_S, 'NX'))) continue;
    try {
      await friendNotice(o, { kind: 'friend', what: 'birthday', userId: due.userId, peerId: due.peerId });
    } catch (e) {
      // 다음 정리에서 다시 보낸다.
      await o.redis.del(key);
      failed.push(e);
    }
  }
  // 남은 사람에게 다 보낸 뒤에 실패를 알린다.
  if (failed.length) throw failed[0];
}

/** 「새 친구 요청」·「친구 요청 수락됨」(명세 21 §6). 설정과 지금도 알릴 일인지는 보내는 때에 본다. */
async function friendNotice(o: { db: Db; push?: PushSender }, job: Extract<NoticeJob, { kind: 'friend' }>): Promise<void> {
  const { db } = o;
  const request = job.what === 'request';
  const [me] = await db.select({ request: users.notifyFriendRequest, accept: users.notifyFriendAccept }).from(users).where(eq(users.id, job.userId));
  if (!me || (job.what !== 'birthday' && !(request ? me.request : me.accept)) || (await isGone(db, job.peerId))) return;
  // 수락은 내가 그 사람을 부르는 별명으로, 요청은 상대의 이름에 별명 규칙을 걸어 부른다.
  const [mine] = await db.select({ alias: contacts.alias, muted: contacts.muted }).from(contacts).where(and(eq(contacts.userId, job.userId), eq(contacts.peerUserId, job.peerId)));
  if (request ? !(await pendingFriendRequests(db, job.userId)).some((r) => r.fromUserId === job.peerId) : job.what !== 'invite' && !mine) return;
  if (job.what === 'birthday' && mine?.muted) return;
  let name = mine?.alias;
  if (!name) {
    const [peer] = await db.select({ name: users.name, contactId: pickles.contactId }).from(users).leftJoin(pickles, eq(pickles.userId, users.id)).where(eq(users.id, job.peerId));
    name = peerAlias(peer?.name ?? null, peer?.contactId ?? job.peerId.toUpperCase());
  }
  if (job.what === 'birthday') {
    await o.push?.sendNotice?.(job.userId, { type: 'friend_birthday', title: `오늘은 ${name} 님의 생일이에요` });
    return;
  }
  if (job.what === 'invite') {
    // 지난 앱도 여는 알림 종류다.
    await o.push?.sendNotice?.(job.userId, { type: 'friend_accept', title: `${name} 님이 가입해서 티켓을 받았어요` });
    return;
  }
  await o.push?.sendNotice?.(
    job.userId,
    request ? { type: 'friend_request', title: `${name} 님이 친구가 되고 싶어 해요` } : { type: 'friend_accept', title: `${name} 님이 친구 요청을 수락했어요` },
  );
}
