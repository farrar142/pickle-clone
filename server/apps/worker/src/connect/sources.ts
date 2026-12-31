// 연결 id 로 읽기 어댑터를 연다(명세 06 §7·§12). 일 하나(묶음·look_up·실행)를 시작할 때 한 번 열고 끝나면 닫는다.
import { and, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { gmailSink, gmailSource, googleCalendarSource } from './gmail.js';
import { ConnectionClosed, openGoogleAccess } from '@pickle/core/connect/google.js';
import { openNaverMail } from '@pickle/core/connect/imap.js';
import type { CalendarSource, MailSink, MailSource } from './mail.js';
import { naverSource } from './naver.js';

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

async function googleToken(deps: SourceDeps, o: SourceRequest) {
  if (!deps.connect.google) throw new ConnectionClosed('error');
  return { google: deps.connect.google, token: await openGoogleAccess(deps, o) };
}

export async function openMailSource(deps: SourceDeps, o: SourceRequest): Promise<MailSource> {
  switch (await providerOf(deps, o)) {
    case 'google': {
      const { google, token } = await googleToken(deps, o);
      return gmailSource(google.gmailUrl, token);
    }
    case 'naver':
      return naverSource(await openNaverMail(deps, o));
  }
}

/** 구글만. 네이버의 바꾸기는 아직 없다. */
export async function openMailSink(deps: SourceDeps, o: SourceRequest): Promise<MailSink> {
  if ((await providerOf(deps, o)) !== 'google') throw new ConnectionClosed('error');
  const { google, token } = await googleToken(deps, o);
  return gmailSink(google.gmailUrl, token);
}

/** [own] 이면 기본 캘린더만 읽는다. */
export async function openCalendarSource(deps: SourceDeps, o: SourceRequest, own = false): Promise<CalendarSource> {
  if ((await providerOf(deps, o)) !== 'google') throw new ConnectionClosed('error');
  const { google, token } = await googleToken(deps, o);
  return googleCalendarSource(google.calendarUrl, token, { own });
}
