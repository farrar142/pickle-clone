import { and, eq } from 'drizzle-orm';
import { connections, type Db } from '@pickle/db';
import type { Connected } from '../base/feature.js';

/** 지금 읽을 수 있는 것: 「연결됨」인 연결의 켠 항목. */
export async function connectedServices(db: Db, userId: string): Promise<Required<Pick<Connected, 'mail' | 'calendar'>>> {
  const rows = await db.select({ mail: connections.mailOn, calendar: connections.calendarOn }).from(connections).where(and(eq(connections.userId, userId), eq(connections.status, 'connected')));
  return { mail: rows.some((r) => r.mail), calendar: rows.some((r) => r.calendar) };
}
