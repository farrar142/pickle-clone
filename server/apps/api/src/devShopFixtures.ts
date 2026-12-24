import { createHmac } from 'node:crypto';

/**
 * 가짜 가게의 시험 계정과 카드. 전부 지어낸 고정 값이라 어디에도 통하지 않는다.
 * 2단계 인증은 계정으로 고른다: 없음 · TOTP · 문자 흉내.
 */
export const DEV_SHOP_PASSWORD = 'fake-password-not-real';

export const DEV_SHOP_ACCOUNTS = {
  'shopper@example.test': 'none',
  'totp@example.test': 'totp',
  'sms@example.test': 'sms',
} as const;

/** dev 모델이 주문 카드에 쓰는 물건 줄의 이름. 스테이징 확인(scripts/staging/check.mjs)이 이 이름으로 카드를 찾는다. */
export const DEV_ORDER_ITEM_LABEL = '상품';

/** base32. */
export const DEV_SHOP_TOTP_SECRET = 'PICKLEFAKETOTPSECRET';

export const DEV_SHOP_CARD = { number: '4111111111111111', expiry: '12/99', cvc: '000', holder: 'TEST HOLDER' } as const;

function base32(text: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const c of text) {
    value = (value << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

/** RFC 6238: SHA-1, 30초, 6자리. */
export function totpCode(secret: string, epochMs: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(epochMs / 30_000)));
  const mac = createHmac('sha1', base32(secret)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** 가짜 캡차의 글 넣는 칸에 넣을 글. */
export const DEV_SHOP_CAPTCHA_WORD = '피클';
