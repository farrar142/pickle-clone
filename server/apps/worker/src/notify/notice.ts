import { and, eq, isNull, lt, or } from 'drizzle-orm';
import { vaultKeys, type Db } from '@pickle/db';
import { transferTakenAt } from '@pickle/events';
import type { NoticeJob } from '@pickle/queues';
import type { Redis } from 'ioredis';
import type { PushSender } from '@pickle/core/notify/push.js';

/** api 가 값을 꺼내기 전에 맡긴 일. 꺼내지 않고 끝난 요청이면 아무것도 하지 않고, 던지면 큐가 다시 한다. */
export async function runNoticeJob(o: { db: Db; redis: Redis; push?: PushSender }, job: NoticeJob): Promise<void> {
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
