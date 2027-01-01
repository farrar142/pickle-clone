// 인증 앱 코드(RFC 6238, SHA-1·6자리·30초)와 비밀 키의 글꼴·봉인.
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

export function base32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + ALPHABET[(value << (5 - bits)) & 31] : out;
}

export function unbase32(text: string): Buffer {
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of text) {
    value = ((value << 5) | ALPHABET.indexOf(c)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newTotpSecret = (): string => base32(randomBytes(20));

export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', unbase32(secret)).update(counter).digest();
  const at = mac[mac.length - 1]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

export const totpStep = (now: number): number => Math.floor(now / 1000 / STEP_SECONDS);

/** 맞으면 그 시간 칸, 아니면 null. 앞뒤 한 칸의 시계 차이를 받고, `after` 이하의 칸은 이미 쓴 것이다. */
export function matchTotp(secret: string, code: string, now: number, after: number): number | null {
  const given = Buffer.from(code.replace(/\s/g, ''));
  const current = totpStep(now);
  for (const step of [current - 1, current, current + 1]) {
    if (step > after && given.length === 6 && timingSafeEqual(given, Buffer.from(totpAt(secret, step)))) return step;
  }
  return null;
}

export const totpUri = (secret: string, account: string): string =>
  `otpauth://totp/Pickle:${encodeURIComponent(account)}?secret=${secret}&issuer=Pickle`;

const sealKey = (serverSecret: string): Buffer => createHmac('sha256', serverSecret).update('pickle:mfa').digest();

export function seal(serverSecret: string, userId: string, text: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', sealKey(serverSecret), iv).setAAD(Buffer.from(userId));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

export function unseal(serverSecret: string, userId: string, sealed: string): string {
  const raw = Buffer.from(sealed, 'base64url');
  const decipher = createDecipheriv('aes-256-gcm', sealKey(serverSecret), raw.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(userId));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}
