// 관리자가 한 일의 기록(명세 24). 번호·대화 내용·까닭의 글은 적지 않는다.
import { adminActions, type DbExecutor } from '@pickle/db';

export type AdminAction =
  /** `target` 은 대상 사용자·신청의 id. */
  | { action: 'usage.reset' | 'ticket.grant' | 'user.suspend' | 'user.unsuspend' | 'limits.save'; target?: string }
  /** 번호는 남기지 않는다. */
  | { action: 'phone.block' | 'phone.unblock'; target?: never };

/** `db` 에 한 일의 트랜잭션을 넘기면 일과 기록이 함께 남거나 함께 남지 않는다. */
export async function recordAdminAction(db: DbExecutor, { by, action, target, at }: AdminAction & { by: string; at: Date }): Promise<void> {
  await db.insert(adminActions).values({ adminId: by, action, target: target ?? null, createdAt: at });
}
