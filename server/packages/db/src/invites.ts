import { createHash, randomInt } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { DbExecutor } from './client.js';
import { invites, sessions, signupWaitlist } from './schema.js';

/** 안 썼고, 취소하지 않았고, 만료 전인 초대. */
export function usableInvite(now: Date) {
  return and(isNull(invites.usedAt), isNull(invites.revokedAt), or(isNull(invites.expiresAt), gt(invites.expiresAt, now)));
}

/** 가입은 만들어졌지만 그 계정이 한 번도 세션을 받지 못했다(로그인을 끝내지 못했다). */
const unfinishedSignup = and(isNotNull(invites.usedBy), sql`NOT EXISTS (SELECT 1 FROM ${sessions} WHERE ${sessions.userId} = ${invites.usedBy})`);

/**
 * 로그인을 시작할 수 있는 초대: 쓸 수 있거나, 그 초대의 가입이 아직 안 끝났다.
 * 끝나지 않은 초대는 다시 소모되지 않아(`consumeInvite`) 그 계정만 들어온다.
 */
export function enterableInvite(now: Date) {
  return or(usableInvite(now), unfinishedSignup);
}

/** 초대 코드를 한 번만 쓴다. 조건부 UPDATE 라 동시에 불러도 하나만 true 다. 만료·취소한 초대는 false. */
export async function consumeInvite(db: DbExecutor, inviteId: string, userId: string, now = new Date()): Promise<boolean> {
  const rows = await db
    .update(invites)
    .set({ usedBy: userId, usedAt: now })
    .where(and(eq(invites.id, inviteId), usableInvite(now)))
    .returning({ id: invites.id });
  if (rows.length !== 1) return false;
  await db.delete(signupWaitlist).where(eq(signupWaitlist.inviteId, inviteId));
  return true;
}

// 헷갈리는 글자(0 O 1 I)를 뺀 32자. 12자 = 60비트.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 12;

/** 입력을 비교 가능한 꼴로 맞춘다: 공백·하이픈 제거, 대문자. */
export function normalizeInviteCode(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}

export function hashInviteCode(code: string): string {
  return createHash('sha256').update(normalizeInviteCode(code)).digest('hex');
}

/** 무작위 초대 코드(`XXXX-XXXX-XXXX`). */
export function generateInviteCode(): string {
  let out = '';
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += ALPHABET[randomInt(ALPHABET.length)];
    if (i % 4 === 3 && i < CODE_LENGTH - 1) out += '-';
  }
  return out;
}

/** 초대 코드를 발급한다. 평문은 이 반환값으로만 나가고 DB 에는 해시만 남는다. */
export async function issueInvites(db: DbExecutor, count: number, createdBy: string | null): Promise<string[]> {
  const codes = Array.from({ length: count }, generateInviteCode);
  await db.insert(invites).values(codes.map((c) => ({ codeHash: hashInviteCode(c), createdBy })));
  return codes;
}

export type InviteLookup = { status: 'ok'; id: string; inviterUserId: string | null } | { status: 'unknown' | 'used' | 'closed' };

/** 로그인을 시작할 수 있는(`enterableInvite`) 초대 코드의 id. 틀린 코드는 `unknown`, 가입이 끝난 코드는 `used`, 만료·취소는 `closed`. */
export async function lookupInvite(db: DbExecutor, code: string, now = new Date()): Promise<InviteLookup> {
  const [row] = await db.select().from(invites).where(eq(invites.codeHash, hashInviteCode(code))).limit(1);
  if (!row) return { status: 'unknown' };
  if (row.usedAt) {
    const [open] = await db.select({ id: invites.id }).from(invites).where(and(eq(invites.id, row.id), unfinishedSignup));
    if (!open) return { status: 'used' };
  } else if (row.revokedAt || (row.expiresAt && row.expiresAt <= now)) return { status: 'closed' };
  return { status: 'ok', id: row.id, inviterUserId: row.inviterUserId };
}
