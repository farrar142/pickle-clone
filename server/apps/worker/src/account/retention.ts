// 관리자 화면이 남기는 것의 보관 기한(명세 21 §16.24, 24): 열람 기록과 `admin_actions` 는 1년, 끝난 세션과 지난 2단계 진행은 바로.
import { and, eq, lt, lte } from 'drizzle-orm';
import { adminActions, adminSessions, mfaChallenges, staffAccessLogs, type Db } from '@pickle/db';

const YEAR_MS = 365 * 24 * 60 * 60_000;

export async function sweepAdminRecords(db: Db, now: Date): Promise<void> {
  const old = new Date(now.getTime() - YEAR_MS);
  await db.delete(staffAccessLogs).where(lt(staffAccessLogs.createdAt, old));
  await db.delete(adminActions).where(lt(adminActions.createdAt, old));
  await db.delete(adminSessions).where(lte(adminSessions.expiresAt, now));
  await db.delete(mfaChallenges).where(and(eq(mfaChallenges.admin, true), lte(mfaChallenges.expiresAt, now)));
}
