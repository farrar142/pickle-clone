// 번호 연락처의 이름·번호·별명(명세 15 §6.1). api 가 쓰고, 전화를 거는 쪽이 읽는다. 키는 `PHONEBOOK_KEY` 다.
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export type PhonebookField = 'name' | 'numbers' | 'alias';

export interface PhonebookNumber {
  number: string;
  label: 'mobile' | 'work' | 'home';
}

/** `numbers` 칸에 잠그는 것. */
export interface PhonebookNumbers {
  region: string | null;
  items: PhonebookNumber[];
}

const derived = new Map<string, Buffer>();
function keyFrom(secret: string, use: 'data' | 'deleted'): Buffer {
  const id = `${use}\0${secret}`;
  let key = derived.get(id);
  if (!key) derived.set(id, (key = Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `pickle.phonebook.${use}.v1`, 32))));
  return key;
}

const aad = (userId: string, field: PhonebookField) => Buffer.from(`${userId}:${field}`);

export function sealPhonebookText(o: { secret: string; userId: string; field: PhonebookField; text: string }): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(o.secret, 'data'), iv);
  cipher.setAAD(aad(o.userId, o.field));
  const data = Buffer.concat([cipher.update(o.text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64');
}

export function openPhonebookText(o: { secret: string; userId: string; field: PhonebookField; sealed: string }): string {
  const raw = Buffer.from(o.sealed, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', keyFrom(o.secret, 'data'), raw.subarray(0, 12), { authTagLength: 16 });
  decipher.setAAD(aad(o.userId, o.field));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** 같은 번호인지 가릴 때 쓰는 모양: 숫자와 맨 앞의 `+` 만. */
export const phonebookDigits = (number: string) => `${number.trim().startsWith('+') ? '+' : ''}${number.replace(/\D/g, '')}`;

/** 앱에서 지운 사람을 알아보는 값. 이름·번호 쌍 하나에 하나다. */
export const phonebookDeletedHash = (o: { secret: string; userId: string; name: string; number: string }) =>
  createHmac('sha256', keyFrom(o.secret, 'deleted')).update(JSON.stringify([o.userId, o.name, phonebookDigits(o.number)])).digest('hex');

export interface PhonebookPerson {
  id: string;
  name: string;
  numbers: PhonebookNumbers;
  alias: string | null;
  deviceId: string | null;
}

export function openPhonebookPerson(secret: string, row: { id: string; userId: string; name: string; numbers: string; alias: string | null; deviceId: string | null }): PhonebookPerson {
  const open = (field: PhonebookField, sealed: string) => openPhonebookText({ secret, userId: row.userId, field, sealed });
  return {
    id: row.id,
    name: open('name', row.name),
    numbers: JSON.parse(open('numbers', row.numbers)) as PhonebookNumbers,
    alias: row.alias === null ? null : open('alias', row.alias),
    deviceId: row.deviceId,
  };
}

/** 이름과 번호가 같으면 한 사람이다. */
export const samePersonKey = (p: PhonebookPerson) => JSON.stringify([p.name, [...new Set(p.numbers.items.map((n) => phonebookDigits(n.number)))].sort()]);

/** 같은 사람을 하나로. 직접 추가한 것의 id 를 앞세운다. 이름 순이다. */
export function mergePhonebook(people: readonly PhonebookPerson[]): PhonebookPerson[] {
  const by = new Map<string, PhonebookPerson>();
  for (const p of people) {
    const k = samePersonKey(p);
    const had = by.get(k);
    if (!had) by.set(k, p);
    else by.set(k, { ...(had.deviceId !== null && p.deviceId === null ? p : had), alias: had.alias ?? p.alias });
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
}
