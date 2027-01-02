// 관리자 로그인의 쿠키와 세션(명세 24). 앱 세션(`sessions`)과 아무것도 나누지 않는다.
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, isNull, lt } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { adminSessions, authIdentities, mfaChallenges, users, type DbExecutor } from '@pickle/db';
import type { AppContext } from '../app.js';
import { CHALLENGE_TTL_MS, factorsOf } from '../mfa/gate.js';
import { lockUser } from '../password/cut.js';
import type { SessionMethod } from '../routes/issueSession.js';

const SESSION_SECONDS = 12 * 60 * 60;

// `__Host-` 는 다른 호스트 이름이 심은 값을 브라우저가 받지 않게 한다.
const SESSION_COOKIE = '__Host-pickle_admin';
/** 로그인을 시작한 브라우저를 가리는 값. */
const BROWSER_COOKIE = '__Host-pickle_admin_browser';
const NOTICE_COOKIE = '__Host-pickle_admin_notice';
const BROWSER_SECONDS = 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const digest = (s: string): string => createHash('sha256').update(s).digest('hex');

function cookieOf(req: FastifyRequest, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

const setCookie = (reply: FastifyReply, name: string, value: string, maxAge: number): void =>
  void reply.header('set-cookie', `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`);

export function browserOf(req: FastifyRequest): string | null {
  const value = cookieOf(req, BROWSER_COOKIE);
  return value && UUID_RE.test(value) ? value : null;
}

export const keepBrowser = (reply: FastifyReply, browser: string): void => setCookie(reply, BROWSER_COOKIE, browser, BROWSER_SECONDS);

/** 다음 화면에 한 번 보일 말. */
export const keepNotice = (reply: FastifyReply, notice: string): void => setCookie(reply, NOTICE_COOKIE, encodeURIComponent(notice), 60);

export function takeNotice(req: FastifyRequest, reply: FastifyReply): string | null {
  const raw = cookieOf(req, NOTICE_COOKIE);
  if (!raw) return null;
  setCookie(reply, NOTICE_COOKIE, '', 0);
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/** 지금 `ADMIN_USERS` 에 있고 정지·삭제되지 않았으며 지우는 중도 아닌 계정인가. */
export async function mayAdminister(db: DbExecutor, ctx: AppContext, userId: string): Promise<boolean> {
  if (!ctx.config.admins?.has(userId)) return false;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.id, userId), isNull(users.suspendedAt), isNull(users.deletedAt), isNull(users.deletingAt)))
    .limit(1);
  return !!row;
}

export async function newAdminSession(tx: DbExecutor, ctx: AppContext, userId: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const at = new Date(ctx.now());
  await tx.insert(adminSessions).values({ tokenHash: digest(token), userId, createdAt: at, expiresAt: new Date(at.getTime() + SESSION_SECONDS * 1000) });
  return token;
}

/** 로그인 수단을 통과한 뒤의 것: 새 세션의 쿠키 값, 또는 2단계를 켠 계정이면 2단계를 기다리는 진행. */
export type AdminEntry = { session: string } | { mfa: typeof mfaChallenges.$inferSelect };

/** 들어갈 수 없는 계정이면 null. 2단계 진행은 로그인을 시작한 브라우저(`browser`)만 마친다. 트랜잭션 안에서 부른다. */
export async function openAdminSession(tx: DbExecutor, ctx: AppContext, userId: string, from: { browser: string; method: SessionMethod }): Promise<AdminEntry | null> {
  await lockUser(tx, userId);
  if (!(await mayAdminister(tx, ctx, userId))) return null;
  if (!(await factorsOf(tx, userId)).defaultMethod) return { session: await newAdminSession(tx, ctx, userId) };
  const at = new Date(ctx.now());
  await tx.delete(mfaChallenges).where(and(eq(mfaChallenges.userId, userId), lt(mfaChallenges.expiresAt, at)));
  const [flow] = await tx
    .insert(mfaChallenges)
    .values({ userId, deviceId: from.browser, method: from.method, admin: true, createdAt: at, expiresAt: new Date(at.getTime() + CHALLENGE_TTL_MS) })
    .returning();
  return { mfa: flow! };
}

export const keepSession = (reply: FastifyReply, token: string): void => setCookie(reply, SESSION_COOKIE, token, SESSION_SECONDS);

export interface AdminUser {
  id: string;
  /** 머리에 보이는 이름: 계정의 이메일, 없으면 이름. */
  label: string;
}

/** 요청의 관리자. 세션이 없거나 끝났거나, 지금은 들어올 수 없는 계정이면 null. */
export async function adminOf(ctx: AppContext, req: FastifyRequest): Promise<AdminUser | null> {
  const token = cookieOf(req, SESSION_COOKIE);
  if (!token) return null;
  const [row] = await ctx.db
    .select({ userId: adminSessions.userId })
    .from(adminSessions)
    .where(and(eq(adminSessions.tokenHash, digest(token)), gt(adminSessions.expiresAt, new Date(ctx.now()))))
    .limit(1);
  if (!row || !(await mayAdminister(ctx.db, ctx, row.userId))) return null;
  const [found] = await ctx.db
    .select({ email: authIdentities.email, name: users.name })
    .from(users)
    .leftJoin(authIdentities, eq(authIdentities.userId, users.id))
    .where(eq(users.id, row.userId))
    .orderBy(authIdentities.email)
    .limit(1);
  return { id: row.userId, label: found?.email ?? found?.name ?? row.userId };
}

export async function closeAdminSession(ctx: AppContext, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const token = cookieOf(req, SESSION_COOKIE);
  if (token) await ctx.db.delete(adminSessions).where(eq(adminSessions.tokenHash, digest(token)));
  setCookie(reply, SESSION_COOKIE, '', 0);
}
