// 인증한 번호(명세 17 §5·§8). 번호는 잠가 두고, 찾을 때는 맞추기 해시를 쓴다. 키는 `PHONEBOOK_KEY` 에서 따로 끌어낸다.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { and, eq, gt, lt, isNotNull } from 'drizzle-orm';
import { phoneCodes, signupWaitlist, smsSends, verifiedPhones, type DbExecutor, mfaBackupCodes, mfaChallenges, mfaSettings } from '@pickle/db';
import { deleteMyPhoneNumber } from './phoneMyNumber.js';

type Use = 'identity' | 'match' | 'code';
const INFO: Record<Use, string> = { identity: 'pickle.phone.identity.v1', match: 'pickle.phonebook.match.v1', code: 'pickle.phone.code.v1' };

const derived = new Map<string, Buffer>();
function keyFrom(secret: string, use: Use): Buffer {
  const id = `${use}\0${secret}`;
  let key = derived.get(id);
  if (!key) derived.set(id, (key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), INFO[use], 32))));
  return key;
}

const hmac = (secret: string, use: Use, parts: string[]) => createHmac('sha256', keyFrom(secret, use)).update(JSON.stringify(parts)).digest('hex');

/** 같은 번호면 같은 값. 인증한 번호와 주소록 번호를 이것으로 맞춘다. `number` 는 `01012345678` 꼴이다. */
export const phoneMatchHash = (secret: string, number: string) => hmac(secret, 'match', [number]);
export const phoneCodeHmac = (o: { secret: string; userId: string; numberHash: string; code: string }) => hmac(o.secret, 'code', [o.userId, o.numberHash, o.code]);
/** 발송 기록에 남기는 IP. */
export const phoneIpHash = (secret: string, ip: string) => hmac(secret, 'code', ['ip', ip]);

export function sealVerifiedNumber(o: { secret: string; userId: string; number: string }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(o.secret, 'identity'), iv);
  cipher.setAAD(Buffer.from(o.userId));
  const data = Buffer.concat([cipher.update(o.number, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function openVerifiedNumber(o: { secret: string; userId: string; sealed: string }): string {
  const raw = Buffer.from(o.sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(o.secret, 'identity'), raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(o.userId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** 번호로 받던 2단계를 끈다. 남는 수단이 없으면 복구 코드와 기다리던 로그인도 버린다. */
async function dropSmsFactor(db: DbExecutor, userId: string): Promise<void> {
  const [off] = await db
    .update(mfaSettings)
    .set({ smsEnabledAt: null, defaultMethod: null })
    .where(and(eq(mfaSettings.userId, userId), isNotNull(mfaSettings.smsEnabledAt)))
    .returning({ totp: mfaSettings.totpSecret });
  if (!off || off.totp) return;
  await db.delete(mfaBackupCodes).where(eq(mfaBackupCodes.userId, userId));
  await db.delete(mfaChallenges).where(eq(mfaChallenges.userId, userId));
}

/** 그 계정의 인증한 번호와 「내 전화번호」를 지우고 문자 2단계를 끄고 남은 코드를 만료시킨다. 틀린 횟수가 남도록 코드 행은 둔다. */
export async function removeVerifiedPhone(db: DbExecutor, userId: string, now: Date): Promise<void> {
  await db.delete(verifiedPhones).where(eq(verifiedPhones.userId, userId));
  await db.update(phoneCodes).set({ expiresAt: now }).where(and(eq(phoneCodes.userId, userId), gt(phoneCodes.expiresAt, now)));
  await deleteMyPhoneNumber(db, userId);
  await dropSmsFactor(db, userId);
  // 그 번호로 들어와 2단계를 기다리던 로그인.
  await db.delete(mfaChallenges).where(and(eq(mfaChallenges.userId, userId), eq(mfaChallenges.method, 'phone')));
}

const DAY_MS = 24 * 3600_000;

/** 30일 지난 발송 기록과 하루 지난 코드를 지운다. */
export async function sweepPhoneRecords(db: DbExecutor, now: Date, waitlistDays = 180): Promise<void> {
  await db.delete(signupWaitlist).where(lt(signupWaitlist.createdAt, new Date(now.getTime() - waitlistDays * DAY_MS)));
  await db.delete(smsSends).where(lt(smsSends.at, new Date(now.getTime() - 30 * DAY_MS)));
  await db.delete(phoneCodes).where(lt(phoneCodes.expiresAt, new Date(now.getTime() - DAY_MS)));
}
