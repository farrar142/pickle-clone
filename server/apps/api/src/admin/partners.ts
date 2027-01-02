// 파트너 업체 신청의 결정(명세 21 §16.11, 24).
import { eq } from 'drizzle-orm';
import { partnerApplications, type DbExecutor } from '@pickle/db';

/** 승인한 것을 거절하면 목록에서 내려간다. 없는 신청이면 false. */
export async function decidePartner(db: DbExecutor, o: { id: string; approve: boolean; by: string; at: Date }): Promise<boolean> {
  const done = await db
    .update(partnerApplications)
    .set({ status: o.approve ? 'approved' : 'rejected', decidedBy: o.by, decidedAt: o.at })
    .where(eq(partnerApplications.id, o.id))
    .returning({ id: partnerApplications.id });
  return done.length > 0;
}
