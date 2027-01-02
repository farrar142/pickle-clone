// 파트너 업체 신청의 결정(명세 21 §16.11, 24).
import { and, eq } from 'drizzle-orm';
import { partnerApplications, type DbExecutor } from '@pickle/db';

/**
 * 지금 `from` 인 신청만 결정한다. 승인한 것(`from: 'approved'`)을 거절하면 목록에서 내려간다.
 * 그사이 다른 관리자가 결정했거나 없는 신청이면 덮어쓰지 않고 false.
 */
export async function decidePartner(db: DbExecutor, o: { id: string; from: 'pending' | 'approved'; approve: boolean; by: string; at: Date }): Promise<boolean> {
  const done = await db
    .update(partnerApplications)
    .set({ status: o.approve ? 'approved' : 'rejected', decidedBy: o.by, decidedAt: o.at })
    .where(and(eq(partnerApplications.id, o.id), eq(partnerApplications.status, o.from)))
    .returning({ id: partnerApplications.id });
  return done.length > 0;
}
