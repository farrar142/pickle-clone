// 대기 신청한 번호에 초대를 보낸다(명세 21 §16.28).
import { asc, eq, isNull, sql } from 'drizzle-orm';
import { hashInviteCode, invites, issueInvites, signupWaitlist, type Db } from '@pickle/db';
import { openVerifiedNumber, sendSms, type SmsSender } from '@pickle/events';
import { localize, type Locale } from '@pickle/protocol';

const admitText = (url: string) => `[Pickle] 이제 시작할 수 있어요. ${url}`;

/** 오래 기다린 순으로 [count] 명에게 초대 링크를 보낸다. 보낸 수를 돌려준다. */
export async function admitWaitlist(o: { db: Db; send: SmsSender; secret: string; publicBaseUrl: string; count: number; now: Date }): Promise<number> {
  const rows = await o.db.select().from(signupWaitlist).where(isNull(signupWaitlist.invitedAt)).orderBy(sql`${signupWaitlist.failedAt} asc nulls first`, asc(signupWaitlist.createdAt)).limit(o.count);
  let sent = 0;
  for (const row of rows) {
    const [code] = await issueInvites(o.db, 1, 'waitlist');
    const number = openVerifiedNumber({ secret: o.secret, userId: row.numberHash, sealed: row.record });
    const result = await sendSms(o.send, number, localize(row.locale as Locale, admitText(`${o.publicBaseUrl}/join/${code}`)));
    const mine = eq(invites.codeHash, hashInviteCode(code!));
    if (!result.ok) {
      await o.db.delete(invites).where(mine);
      await o.db.update(signupWaitlist).set({ failedAt: o.now }).where(eq(signupWaitlist.numberHash, row.numberHash));
      continue;
    }
    const [invite] = await o.db.select({ id: invites.id }).from(invites).where(mine);
    await o.db.update(signupWaitlist).set({ invitedAt: o.now, inviteId: invite!.id }).where(eq(signupWaitlist.numberHash, row.numberHash));
    sent++;
  }
  return sent;
}
