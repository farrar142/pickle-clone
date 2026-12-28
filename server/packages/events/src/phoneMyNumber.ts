// 사용자의 「내 전화번호」(명세 14 §14). api 가 쓰고, 거는 쪽이 「알려 줘도 돼요」를 켠 전화에서 읽는다.
// 열쇠는 번호 해시 키에서 따로 끌어낸다 — 새 환경값을 두지 않는다.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { userPhone, type DbExecutor } from '@pickle/db';

const KEY_ID = 'phone-number-hash-v1';

interface SealedNumber {
  iv: string;
  data: string;
  tag: string;
}

const keyFrom = (secret: string): Buffer => Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), 'pickle.phone.my-number.v1', 32));

export async function saveMyPhoneNumber(db: DbExecutor, o: { userId: string; number: string; secret: string; now: Date }): Promise<void> {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(o.secret), iv);
  cipher.setAAD(Buffer.from(o.userId));
  const data = Buffer.concat([cipher.update(o.number, 'utf8'), cipher.final()]);
  const record: SealedNumber = { iv: iv.toString('base64'), data: data.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
  const row = { keyId: KEY_ID, record, updatedAt: o.now };
  await db.insert(userPhone).values({ userId: o.userId, ...row }).onConflictDoUpdate({ target: userPhone.userId, set: row });
}

/** 저장한 번호(숫자만). 없으면 null. */
export async function readMyPhoneNumber(db: DbExecutor, o: { userId: string; secret: string }): Promise<string | null> {
  const [row] = await db.select().from(userPhone).where(eq(userPhone.userId, o.userId)).limit(1);
  if (!row) return null;
  const sealed = row.record as SealedNumber;
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(o.secret), Buffer.from(sealed.iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(o.userId));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8');
}

export async function deleteMyPhoneNumber(db: DbExecutor, userId: string): Promise<void> {
  await db.delete(userPhone).where(eq(userPhone.userId, userId));
}
