import { createHash, randomInt } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { DbExecutor } from './client.js';
import { invites } from './schema.js';

/** 초대 코드를 한 번만 쓴다. 조건부 UPDATE 라 동시에 불러도 하나만 true 다. */
export async function consumeInvite(db: DbExecutor, inviteId: string, userId: string): Promise<boolean> {
  const rows = await db
    .update(invites)
    .set({ usedBy: userId, usedAt: new Date() })
    .where(and(eq(invites.id, inviteId), isNull(invites.usedBy)))
    .returning({ id: invites.id });
  return rows.length === 1;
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

/** 아직 안 쓴 초대 코드의 id. 틀린 코드는 `unknown`, 이미 쓴 코드는 `used`. */
export async function lookupInvite(db: DbExecutor, code: string): Promise<{ status: 'ok'; id: string } | { status: 'unknown' | 'used' }> {
  const [row] = await db.select({ id: invites.id, usedBy: invites.usedBy }).from(invites).where(eq(invites.codeHash, hashInviteCode(code))).limit(1);
  if (!row) return { status: 'unknown' };
  return row.usedBy ? { status: 'used' } : { status: 'ok', id: row.id };
}
