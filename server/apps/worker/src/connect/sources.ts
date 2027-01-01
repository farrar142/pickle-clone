// 연결 id 로 읽기·보내기·바꾸기 어댑터를 연다(명세 06 §7·§12). 일 하나(묶음·look_up·실행)를 시작할 때 한 번 열고 끝나면 닫는다.
import { and, asc, eq } from 'drizzle-orm';
import { connections } from '@pickle/db';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { gmailSink, gmailSource, googleCalendarSource } from './gmail.js';
import { ConnectionClosed, openOAuth } from '@pickle/core/connect/google.js';
import { openNaverMail, openNaverPassword, openNodeNaver } from '@pickle/core/connect/imap.js';
import type { CalendarSource, MailSink, MailSource } from './mail.js';
import { outlookCalendarSource, outlookSink, outlookSource } from './outlook.js';
import { naverSink, naverSource, nodeSubmit, smtpSubmit } from './naver.js';

export type SourceDeps = Pick<FeatureDeps, 'db' | 'redis' | 'push' | 'connect' | 'vault'>;
export interface SourceRequest {
  userId: string;
  connectionId: string;
  /** 비밀 보관의 접근 기록에 남는 말. */
  context: string;
}

export async function providerOf(deps: SourceDeps, o: SourceRequest) {
  const [row] = await deps.db.select({ provider: connections.provider }).from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId))).limit(1);
  if (!row) throw new ConnectionClosed('gone');
  return row.provider;
}

async function googleCall(deps: SourceDeps, o: SourceRequest) {
  if (!deps.connect.google) throw new ConnectionClosed('error');
  return { google: deps.connect.google, call: await openOAuth(deps, o) };
}

async function microsoftCall(deps: SourceDeps, o: SourceRequest) {
  if (!deps.connect.microsoft) throw new ConnectionClosed('error');
  return { url: deps.connect.microsoft.graphUrl, call: await openOAuth(deps, o) };
}

export async function openMailSource(deps: SourceDeps, o: SourceRequest): Promise<MailSource> {
  switch (await providerOf(deps, o)) {
    case 'google': {
      const { google, call } = await googleCall(deps, o);
      return gmailSource(google.gmailUrl, call);
    }
    case 'microsoft': {
      const { url, call } = await microsoftCall(deps, o);
      return outlookSource(url, call);
    }
    case 'naver':
      return naverSource(await openNaverMail(deps, o));
  }
}

export async function openMailSink(deps: SourceDeps, o: SourceRequest): Promise<MailSink> {
  const provider = await providerOf(deps, o);
  if (provider === 'microsoft') {
    const { url, call } = await microsoftCall(deps, o);
    return outlookSink(url, call);
  }
  if (provider === 'naver') {
    const node = await openNodeNaver(deps, o);
    if (!node) {
      const { email, password } = await openNaverPassword(deps, o);
      return naverSink({ email, submit: smtpSubmit(deps.connect.naverSmtp, email, password) });
    }
    const [row] = await deps.db.select({ email: connections.accountEmail }).from(connections).where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId))).limit(1);
    if (!row) throw new ConnectionClosed('gone');
    return naverSink({ email: row.email, submit: nodeSubmit(node) });
  }
  const { google, call } = await googleCall(deps, o);
  return gmailSink(google.gmailUrl, call);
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
    .filter((c) => c.provider === 'naver' || (c.provider === 'google' ? deps.connect.google : deps.connect.microsoft))
    .map((c) => ({ ...c, canWrite: c.provider === 'naver' || (c.granted as { mailWrite?: boolean } | null)?.mailWrite === true }));
}
export type MailConnection = Awaited<ReturnType<typeof mailConnections>>[number];

/** [own] 이면 기본 캘린더만 읽는다. */
export async function openCalendarSource(deps: SourceDeps, o: SourceRequest, own = false): Promise<CalendarSource> {
  const provider = await providerOf(deps, o);
  if (provider === 'microsoft') {
    const { url, call } = await microsoftCall(deps, o);
    return outlookCalendarSource(url, call, { own });
  }
  if (provider !== 'google') throw new ConnectionClosed('error');
  const { google, call } = await googleCall(deps, o);
  return googleCalendarSource(google.calendarUrl, call, { own });
}
