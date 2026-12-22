import { eq } from 'drizzle-orm';
import { appendEvent, pickles, type DbExecutor } from '@pickle/db';
import type { AutonomyLevel } from '@pickle/protocol';
import type { Envelope } from './bus.js';

/**
 * 자율 수준을 바꾸고 `autonomy.changed` 이벤트를 쓴다(둘째 조각 명세 §7). 이미 그 값이면 아무것도 쓰지 않고 null.
 * 발행은 부르는 쪽이 커밋 뒤에 한다.
 */
export async function changeAutonomyTx(tx: DbExecutor, userId: string, level: AutonomyLevel): Promise<Envelope | null> {
  return tx.transaction(async (t) => {
    const [p] = await t.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, userId)).for('update');
    if (!p) throw new Error(`피클이 없다: ${userId}`);
    if (p.autonomy === level) return null;
    await t.update(pickles).set({ autonomy: level }).where(eq(pickles.userId, userId));
    const ev = await appendEvent(t, userId, 'autonomy.changed', { autonomy: level });
    return { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload };
  });
}
