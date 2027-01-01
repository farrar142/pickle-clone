// 연결 id 로 읽기·보내기·바꾸기 어댑터를 연다(명세 06 §7·§12). 일 하나(묶음·look_up·실행)를 시작할 때 한 번 열고 끝나면 닫는다.
import { and, asc, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { gmailSink, gmailSource, googleCalendarSource } from './gmail.js';
import { ConnectionClosed, openGoogleAccess } from '@pickle/core/connect/google.js';
import { openNaverMail, openNaverPassword } from '@pickle/core/connect/imap.js';
import type { CalendarSource, MailSink, MailSource } from './mail.js';
import { naverSink, naverSource } from './naver.js';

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

export async function openMailSink(deps: SourceDeps, o: SourceRequest): Promise<MailSink> {
  if ((await providerOf(deps, o)) === 'naver') {
    return naverSink({ ...(await openNaverPassword(deps, o)), smtp: deps.connect.naverSmtp });
  }
  const { google, token } = await googleToken(deps, o);
  return gmailSink(google.gmailUrl, token);
}

/** 메일을 켠 연결. 먼저 연결한 것부터. `canWrite` 는 보낼 수 있는가(네이버 애플리케이션 비밀번호는 늘 된다). 네이버는 바꾸지 않는다. */
export async function mailConnections(deps: SourceDeps, userId: string) {
  if (!deps.connect.enabled) return [];
  const rows = await deps.db
    .select({ id: connections.id, provider: connections.provider, accountEmail: connections.accountEmail, granted: connections.granted, actions: connections.actions })
    .from(connections)
    .where(and(eq(connections.userId, userId), eq(connections.status, 'connected'), eq(connections.mailOn, true)))
    .orderBy(asc(connections.createdAt));
  return rows
    .filter((c) => c.provider === 'naver' || deps.connect.google)
    .map((c) => ({ ...c, canWrite: c.provider === 'naver' || (c.granted as { mailWrite?: boolean } | null)?.mailWrite === true }));
}
export type MailConnection = Awaited<ReturnType<typeof mailConnections>>[number];

/** [own] 이면 기본 캘린더만 읽는다. */
export async function openCalendarSource(deps: SourceDeps, o: SourceRequest, own = false): Promise<CalendarSource> {
  if ((await providerOf(deps, o)) !== 'google') throw new ConnectionClosed('error');
  const { google, token } = await googleToken(deps, o);
  return googleCalendarSource(google.calendarUrl, token, { own });
}
