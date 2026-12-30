/** `deploy/check-deletion.sh` 의 항목. 이름만 내고 값은 내지 않는다. */
import { and, count, isNull, lt } from 'drizzle-orm';
import { accountDeletions, type Db } from '@pickle/db';

const LATE_MS = 24 * 60 * 60_000;

export async function checkDeletion(o: { db: Db; ledger: { assertObjectLock(): Promise<void> } | null; missing: string[]; now: Date }): Promise<Array<{ name: string; ok: boolean }>> {
  const locked = o.ledger ? await o.ledger.assertObjectLock().then(() => true, () => false) : false;
  const [late] = await o.db.select({ n: count() }).from(accountDeletions).where(and(isNull(accountDeletions.doneAt), lt(accountDeletions.requestedAt, new Date(o.now.getTime() - LATE_MS))));
  const left = Number(late!.n);
  return [
    { name: o.missing.length ? `필요한 값이 있다(없음: ${o.missing.join(', ')})` : '필요한 값이 있다', ok: o.missing.length === 0 },
    { name: '삭제 장부 버킷이 있고 Object Lock(COMPLIANCE)이 걸려 있다', ok: locked },
    { name: left ? `24시간 넘게 남은 삭제가 없다(${left}건)` : '24시간 넘게 남은 삭제가 없다', ok: left === 0 },
  ];
}
