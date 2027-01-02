// 대기 신청한 번호에 초대를 보낸다(명세 21 §16.28).
import { asc, eq, isNull, sql } from 'drizzle-orm';
import { hashInviteCode, invites, issueInvites, signupWaitlist, withConnection, type Db } from '@pickle/db';
import { openVerifiedNumber, sendSms, type SmsSender } from '@pickle/events';
import { localize } from '@pickle/protocol';

const admitText = (url: string) => `[Pickle] 이제 시작할 수 있어요. ${url}`;

export interface Admitted {
  sent: number;
  failed: number;
}

export interface AdmitOptions {
  db: Db;
  send: SmsSender;
  secret: string;
  publicBaseUrl: string;
  count: number;
  now: Date;
}

const LOCK = "hashtext('pickle:waitlist')";

/**
 * 오래 기다린 순으로 [count] 명에게 초대 링크를 보낸다. 관리자 화면과 `waitlist` 명령이 함께 쓴다.
 * 다른 곳에서 보내는 중이면 아무것도 하지 않고 null. 잠금은 DB 연결에 묶여 있어 보내던 프로세스가 죽으면 풀리고,
 * 읽고 적는 것도 그 연결로 해서 연결을 잃으면 더 보내지 않는다.
 */
export function admitWaitlist(o: AdmitOptions): Promise<Admitted | null> {
  return withConnection(o.db, async (db, client) => {
    // 문자를 기다리는 사이에 연결이 끊기면 다음 질의가 던진다. 듣는 곳이 없으면 프로세스가 죽는다.
    const lost = () => {};
    client.on('error', lost);
    try {
      const { rows } = await client.query<{ locked: boolean }>(`SELECT pg_try_advisory_lock(${LOCK}) AS locked`);
      if (!rows[0]!.locked) return null;
      try {
        return await admit({ ...o, db });
      } finally {
        await client.query(`SELECT pg_advisory_unlock(${LOCK})`);
      }
    } finally {
      client.off('error', lost);
    }
  });
}

async function admit(o: AdmitOptions): Promise<Admitted> {
  const rows = await o.db.select().from(signupWaitlist).where(isNull(signupWaitlist.invitedAt)).orderBy(sql`${signupWaitlist.failedAt} asc nulls first`, asc(signupWaitlist.createdAt)).limit(o.count);
  let sent = 0;
  for (const row of rows) {
    const [code] = await issueInvites(o.db, 1, 'waitlist');
    const number = openVerifiedNumber({ secret: o.secret, userId: row.numberHash, sealed: row.record });
    const result = await sendSms(o.send, number, localize(row.locale, admitText(`${o.publicBaseUrl}/join/${code}`)));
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
  return { sent, failed: rows.length - sent };
}
