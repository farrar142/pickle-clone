// 연결 id 로 읽기 어댑터를 연다(명세 06 §7·§12). 일 하나(묶음·look_up·실행)를 시작할 때 한 번 열고 끝나면 닫는다.
import { and, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { FeatureDeps } from '../feature.js';
import { ConnectionClosed } from './google.js';
import type { CalendarSource, MailSource } from './mail.js';

export type SourceDeps = Pick<FeatureDeps, 'db' | 'redis' | 'push' | 'connect' | 'vault'>;
export interface SourceRequest {
  userId: string;
  connectionId: string;
  /** 비밀 보관의 접근 기록에 남는 말. */
  context: string;
}

async function providerOf(deps: SourceDeps, o: SourceRequest) {
  const [row] = await deps.db.select({ provider: connections.provider }).from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId))).limit(1);
  if (!row) throw new ConnectionClosed('gone');
  return row.provider;
}

export async function openMailSource(deps: SourceDeps, o: SourceRequest): Promise<MailSource> {
  switch (await providerOf(deps, o)) {
    case 'google': // #473
    case 'naver': // #471
      throw new ConnectionClosed('error');
  }
}

export async function openCalendarSource(deps: SourceDeps, o: SourceRequest): Promise<CalendarSource> {
  await providerOf(deps, o);
  throw new ConnectionClosed('error'); // #473
}
