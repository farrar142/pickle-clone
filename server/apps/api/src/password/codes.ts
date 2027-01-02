import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { authCodes, generateInviteCode, hashInviteCode, recoveryCodes, trustedDevices, type DbExecutor } from '@pickle/db';
import { localize, type Locale } from '@pickle/protocol';
import type { Mail } from '../mail/sender.js';

export const CODE_TTL_MS = 10 * 60_000;
const CODE_ATTEMPTS = 5;
const RECOVERY_CODES = 10;
const OPERATOR_CODE_TTL_MS = 15 * 60_000;

export type CodePurpose = (typeof authCodes.$inferSelect)['purpose'];
export type CodeFlow = typeof authCodes.$inferSelect;

export const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
export const equalText = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** 메일 확인 코드(명세 09 §5). 용도·흐름·주소·기기에 묶은 HMAC 만 저장한다. */
export class AuthCodes {
  private readonly key: Buffer;

  constructor(
    secret: string,
    private readonly now: () => number,
  ) {
    this.key = createHmac('sha256', secret).update('pickle:auth-code').digest();
  }

  private hmac(...parts: string[]): string {
    return createHmac('sha256', this.key).update(parts.join('\n')).digest('base64url');
  }

  private codeHmac(flow: Pick<CodeFlow, 'purpose' | 'flowId' | 'email' | 'deviceId'>, code: string): string {
    return this.hmac('code', flow.purpose, flow.flowId, flow.email, flow.deviceId, code);
  }

  /**
   * 흐름을 만든다. `code` 를 메일로 보낼 때(`send`)는 같은 주소·용도의 앞 코드를 죽인다. 보내지 않는 흐름은
   * 어떤 입력도 맞지 않는 코드를 갖는다(복구 코드만 받거나, 있는 주소를 드러내지 않으려는 자리).
   */
  async create(
    db: DbExecutor,
    o: { purpose: CodePurpose; email: string; deviceId: string; inviteId?: string | null; userId?: string | null; send: boolean; replace: boolean },
  ): Promise<{ flowId: string; code: string }> {
    const at = new Date(this.now());
    await db.delete(authCodes).where(o.replace ? or(lt(authCodes.expiresAt, at), and(eq(authCodes.email, o.email), eq(authCodes.purpose, o.purpose))) : lt(authCodes.expiresAt, at));
    const flowId = randomUUID();
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    const flow = { purpose: o.purpose, flowId, email: o.email, deviceId: o.deviceId };
    await db.insert(authCodes).values({
      ...flow,
      codeHmac: o.send ? this.codeHmac(flow, code) : randomBytes(32).toString('base64url'),
      inviteId: o.inviteId ?? null,
      userId: o.userId ?? null,
      expiresAt: new Date(this.now() + CODE_TTL_MS),
    });
    return { flowId, code };
  }

  /** 살아 있는 흐름(용도·기기가 같고, 안 썼고, 만료 전). */
  async find(db: DbExecutor, flowId: string, purpose: CodePurpose, deviceId: string): Promise<CodeFlow | null> {
    const [flow] = await db.select().from(authCodes).where(this.alive(flowId, purpose, deviceId)).limit(1);
    return flow ?? null;
  }

  /** 시도를 한 번 쓴다. 다섯 번을 다 쓴 흐름은 null. 동시에 와도 조건부 UPDATE 라 다섯 번을 넘지 않는다. */
  async attempt(db: DbExecutor, flowId: string, purpose: CodePurpose, deviceId: string): Promise<CodeFlow | null> {
    const [flow] = await db
      .update(authCodes)
      .set({ attempts: sql`${authCodes.attempts} + 1` })
      .where(and(this.alive(flowId, purpose, deviceId), lt(authCodes.attempts, CODE_ATTEMPTS)))
      .returning();
    return flow ?? null;
  }

  matches(flow: CodeFlow, code: string): boolean {
    return equalText(flow.codeHmac, this.codeHmac(flow, code.replace(/\s/g, '')));
  }

  /** 흐름을 한 번만 쓴다. 가입은 비밀번호를 받을 때까지 다시 10분 산다. */
  async use(db: DbExecutor, flowId: string): Promise<boolean> {
    const rows = await db
      .update(authCodes)
      .set({ usedAt: new Date(this.now()), expiresAt: new Date(this.now() + CODE_TTL_MS) })
      .where(and(eq(authCodes.flowId, flowId), isNull(authCodes.usedAt)))
      .returning({ flowId: authCodes.flowId });
    return rows.length === 1;
  }

  /** 코드를 확인한 뒤의 가입 토큰. 서버만 만들 수 있다. */
  signupToken(flow: CodeFlow): string {
    return `${flow.flowId}.${this.hmac('signup', flow.flowId, flow.email, flow.deviceId)}`;
  }

  private alive(flowId: string, purpose: CodePurpose, deviceId: string) {
    return and(eq(authCodes.flowId, flowId), eq(authCodes.purpose, purpose), eq(authCodes.deviceId, deviceId), isNull(authCodes.usedAt), gt(authCodes.expiresAt, new Date(this.now())));
  }
}

/** 복구 코드 10개를 새로 만들고 앞의 것은 모두 버린다. 평문은 이 반환값으로만 나간다. */
export async function newRecoveryCodes(db: DbExecutor, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, generateInviteCode);
  await db.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
  await db.insert(recoveryCodes).values(codes.map((c) => ({ userId, codeHash: hashInviteCode(c) })));
  return codes;
}

/** 가지고 있던 복구 코드를 버린다. `account recover` 가 낸 것은 남긴다. */
export async function dropSavedRecoveryCodes(db: DbExecutor, userId: string): Promise<void> {
  await db.delete(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.expiresAt)));
}

/** 복구 코드를 한 번만 쓴다. */
export async function useRecoveryCode(db: DbExecutor, userId: string, code: string, now: Date): Promise<boolean> {
  const rows = await db
    .update(recoveryCodes)
    .set({ usedAt: now })
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashInviteCode(code)), isNull(recoveryCodes.usedAt), or(isNull(recoveryCodes.expiresAt), gt(recoveryCodes.expiresAt, now))))
    .returning({ id: recoveryCodes.id });
  return rows.length === 1;
}

/** 이 기기의 믿는 기기 토큰을 새로 준다. 서버에는 해시만 남는다. */
export async function trustDevice(db: DbExecutor, userId: string, deviceId: string, now: Date): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const row = { tokenHash: sha256(token), lastUsedAt: now };
  await db
    .insert(trustedDevices)
    .values({ userId, deviceId, ...row })
    .onConflictDoUpdate({ target: [trustedDevices.userId, trustedDevices.deviceId], set: row });
  return token;
}

/** 받는 사람의 말로 옮긴 메일. 요청의 `Accept-Language`([localeOf])를 넘긴다. */
export const mailIn = (locale: Locale, m: Mail): Mail => ({ ...m, subject: localize(locale, m.subject), text: localize(locale, m.text) });

const spaced = (code: string): string => `${code.slice(0, 4)} ${code.slice(4)}`;

export const codeMail = (to: string, code: string): Mail => ({
  to,
  subject: '피클 확인 코드',
  text: `확인 코드: ${spaced(code)}\n\n10분 안에 앱에 넣어 주세요. 요청한 적이 없다면 이 메일은 무시해 주세요.`,
});

/** 관리자 로그인의 코드(명세 24). 넣는 곳만 다르다. */
export const adminCodeMail = (to: string, code: string): Mail => ({
  ...codeMail(to, code),
  text: `확인 코드: ${spaced(code)}\n\n10분 안에 관리자 화면에 넣어 주세요. 요청한 적이 없다면 이 메일은 무시해 주세요.`,
});

export const existsMail = (to: string): Mail => ({
  to,
  subject: '이미 계정이 있어요',
  text: '이 주소로 가입하려는 요청이 있었어요. 이미 계정이 있으니 앱에서 로그인해 주세요. 비밀번호를 잊었다면 「비밀번호를 잊었어요」를 누르세요.\n\n요청한 적이 없다면 이 메일은 무시해 주세요.',
});

const noticeMail = (to: string, subject: string, what: string): Mail => ({
  to,
  subject,
  text: `${what}\n\n직접 한 것이 아니라면 앱에서 비밀번호를 새로 정해 주세요.`,
});

export const passwordChangedMail = (to: string): Mail => noticeMail(to, '비밀번호가 바뀌었어요', '피클 비밀번호를 새로 정했어요. 다른 기기는 다시 로그인해야 해요.');

export const addedMail = (to: string): Mail => noticeMail(to, '이메일 로그인을 더했어요', '피클 계정에 이 주소의 로그인을 더했어요.');

/** 계정에 원래 있던 주소에도 알린다: 더한 주소가 주인의 것이 아닐 수 있다. */
export const addedElsewhereMail = (to: string, added: string): Mail => ({
  to,
  subject: '이메일 로그인을 더했어요',
  text: `피클 계정에 ${added} 주소의 로그인을 더했어요.\n\n직접 한 것이 아니라면 서버 관리자에게 알려 주세요.`,
});

/** 운영자가 이메일 로그인을 지운 뒤 계정에 남은 주소로 보낸다. */
export const removedMail = (to: string, removed: string): Mail => ({
  to,
  subject: '이메일 로그인을 지웠어요',
  text: `서버 관리자가 피클 계정에서 ${removed} 주소의 로그인을 지웠어요. 다른 방법으로 계속 로그인할 수 있어요.\n\n요청한 적이 없다면 서버 관리자에게 알려 주세요.`,
});

/** 로그인 비밀번호를 바꿔도 가져간 키는 그대로라 `noticeMail` 의 꼬리를 쓰지 않는다. */
export const keyTakenMail = (to: string): Mail => ({
  to,
  subject: '새 기기가 보관함 키를 가져갔어요',
  text: '새 기기가 피클의 보관함 키를 가져갔어요. 그 기기에서 저장한 비밀번호·카드를 볼 수 있어요.\n\n직접 한 것이 아니라면 새 키를 만들고, 저장했던 비밀번호를 사이트에서 바꿔 주세요. 다른 세션을 끊으려면 비밀번호도 새로 정해 주세요.',
});

export const newDeviceMail = (to: string): Mail => ({
  to,
  subject: '새 기기에서 로그인했어요',
  text: '새 기기에서 피클에 로그인했어요. 직접 한 것이 아니라면 앱에서 비밀번호를 새로 정해 주세요.',
});

/** `account recover` 의 코드: 15분짜리 하나. 앞서 낸 것은 버린다. */
export async function newOperatorCode(db: DbExecutor, userId: string, now: Date): Promise<string> {
  const code = generateInviteCode();
  await db.delete(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNotNull(recoveryCodes.expiresAt)));
  await db.insert(recoveryCodes).values({ userId, codeHash: hashInviteCode(code), expiresAt: new Date(now.getTime() + OPERATOR_CODE_TTL_MS) });
  return code;
}

/** 쓸 수 있는 복구 코드인가(쓰지는 않는다). `operator` 면 `account recover` 가 낸 것. */
export async function findRecoveryCode(db: DbExecutor, userId: string, code: string, now: Date): Promise<'operator' | 'saved' | null> {
  const [row] = await db
    .select({ expiresAt: recoveryCodes.expiresAt })
    .from(recoveryCodes)
    .where(and(eq(recoveryCodes.userId, userId), eq(recoveryCodes.codeHash, hashInviteCode(code)), isNull(recoveryCodes.usedAt), or(isNull(recoveryCodes.expiresAt), gt(recoveryCodes.expiresAt, now))))
    .limit(1);
  return row ? (row.expiresAt ? 'operator' : 'saved') : null;
}

export async function countRecoveryCodes(db: DbExecutor, userId: string): Promise<number> {
  const rows = await db.select({ id: recoveryCodes.id }).from(recoveryCodes).where(and(eq(recoveryCodes.userId, userId), isNull(recoveryCodes.usedAt), isNull(recoveryCodes.expiresAt)));
  return rows.length;
}
