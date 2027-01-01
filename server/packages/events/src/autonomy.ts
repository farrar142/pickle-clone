import { and, eq, sql } from 'drizzle-orm';
import { appendEvent, pickles, users, type DbExecutor } from '@pickle/db';
import type { AutonomyLevel } from '@pickle/protocol';
import type { Envelope } from './bus.js';
import { grantOnboardingTicket } from './tickets.js';

/**
 * 자율 수준을 바꾸고 `autonomy.changed` 이벤트를 쓴다(둘째 조각 명세 §7). 이미 그 값이면 이벤트 없이 null.
 * 첫 선택지를 누르지 않고 수준을 바꾼 사용자도 가입이 끝난다(`autonomy` → `done`, #218). 수준을 바꾸는 길은 모두 여기를 지난다.
 * 발행은 부르는 쪽이 커밋 뒤에 한다. 초대한 사람이 티켓을 받았으면 `invited` 로 알려 준다(커밋 뒤 `tellInviter`).
 */
export async function changeAutonomyTx(tx: DbExecutor, userId: string, level: AutonomyLevel, invited?: (inviterId: string) => void): Promise<Envelope | null> {
  return tx.transaction(async (t) => {
    const [p] = await t.select({ autonomy: pickles.autonomy }).from(pickles).where(eq(pickles.userId, userId)).for('update');
    if (!p) throw new Error(`피클이 없다: ${userId}`);
    // `due`: 가입을 마친 사람에게 worker 가 아침 브리핑을 만든다(명세 21 §8).
    const [done] = await t.update(users).set({ onboardingStep: 'done', briefingState: sql`coalesce(${users.briefingState}, 'due')` }).where(and(eq(users.id, userId), eq(users.onboardingStep, 'autonomy'))).returning({ id: users.id });
    const inviter = done ? await grantOnboardingTicket(t, userId) : null;
    if (inviter) invited?.(inviter);
    if (p.autonomy === level) return null;
    await t.update(pickles).set({ autonomy: level }).where(eq(pickles.userId, userId));
    const ev = await appendEvent(t, userId, 'autonomy.changed', { autonomy: level });
    return { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload };
  });
}
