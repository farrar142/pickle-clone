// 상대와 말하는 피클의 휴대폰 연락처 읽기(명세 21 §16.10). 번호는 싣지 않는다.
import { eq } from 'drizzle-orm';
import { users, type Db } from '@pickle/db';
import { identityKey, safeName } from '@pickle/events';
import { maskPhoneNumbers } from '@pickle/protocol';
import { loadPhonebook, searchPhonebook } from '../base/phonebook.js';

const FOUND = 10;

export interface PeerContacts {
  shared(userId: string): Promise<boolean>;
  /** 이름으로 찾는다. 찾을 말 없이 목록을 주지 않는다. */
  find(userId: string, query: string): Promise<string[]>;
}

export function peerPhoneContacts(db: Db, secret: string): PeerContacts {
  const shared = async (userId: string) => {
    const [u] = await db.select({ share: users.phoneContactsShare }).from(users).where(eq(users.id, userId)).limit(1);
    return u?.share === 'by_level';
  };
  return {
    shared,
    async find(userId, query) {
      if (!query.trim() || !(await shared(userId))) return [];
      const name = (s: string, id: string) => (identityKey() ? safeName(s, id) : maskPhoneNumbers(s).replace(/\s+/g, ' ').trim());
      const found = searchPhonebook(await loadPhonebook(db, secret, userId), query);
      return found.slice(0, FOUND).map((p) => `- ${name(p.name, p.id)}${p.alias ? ` (별명 ${name(p.alias, p.id)})` : ''}`);
    },
  };
}
