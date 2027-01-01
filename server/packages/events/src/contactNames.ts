// 연락처의 이름을 읽는 한 곳(명세 17 §7). 이어진 주소록 이름, 「뒤 4자」, 모델에 줄 때의 가림.
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { contacts, phonebookEntries, phonebookLinks, users, type DbExecutor } from '@pickle/db';
import { DELETED_USER_NAME, maskPhoneNumbers, phoneIdentityOn } from '@pickle/protocol';
import { openPhonebookText } from './phonebook.js';

/** 번호 인증을 켠 서버의 `PHONEBOOK_KEY`. 꺼진 서버는 null 이고 이름은 저장한 별명 그대로다. */
export const identityKey = (env: Record<string, string | undefined> = process.env): string | null => (phoneIdentityOn(env) ? env.PHONEBOOK_KEY!.trim() : null);

/** `maskPhoneNumbers` 가 못 잡는 꼴(외국 번호, 띄어 쓴 번호)까지 지운다. */
const DIGIT_RUN = /\+?\d(?:[\s().·-]*\d){6,}/g;

/** 모델에 주는 이름: 번호를 가리고 허용 글자만 남겨 20자. 남는 것이 없으면 「연락처」+끝 4자. */
export function safeName(name: string, id: string): string {
  const kept = maskPhoneNumbers(name.normalize('NFKC'))
    .replace(DIGIT_RUN, '')
    .replace(/[^\p{L}\p{M}\p{N} ·(),&'-]/gu, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return [...kept].slice(0, 20).join('').trim() || `연락처${id.slice(-4)}`;
}

export interface ContactName {
  peerUserId: string;
  /** 서버가 만드는 글(안내문·도구 결과·카드·알림)에 쓰는 이름. */
  name: string;
  /** 같은 [name] 이 둘 이상이면 뒤 4자를 붙인다. */
  label: string;
  /** 주인의 앱 연락처에 보이는 이름. 같으면 뒤 4자를 붙인다. */
  display: string;
  /** 주인이 이 사람을 부를 수 있는 이름: 주소록 이름·별명, 연락처 별명. */
  called: string[];
  /** 이어진 주소록 항목. */
  entryIds: string[];
}

const suffixed = (name: string, id: string, all: string[]) => (all.filter((n) => n === name).length > 1 ? `${name} ${id.slice(-4)}` : name);

/** 연락처 id 로 준다. 주소록에서 온 연락처는 이어진 항목의 이름이고, 직접 추가했거나 별명을 고친 연락처는 별명이다. */
export async function contactNames(db: DbExecutor, userId: string, secret: string | null = identityKey()): Promise<Map<string, ContactName>> {
  const rows = await db
    .select({ id: contacts.id, peerUserId: contacts.peerUserId, alias: contacts.alias, fromPhonebook: contacts.fromPhonebook, deletedAt: users.deletedAt })
    .from(contacts)
    .innerJoin(users, eq(users.id, contacts.peerUserId))
    .where(eq(contacts.userId, userId));
  const linked = secret
    ? await db
        .select({ peer: phonebookLinks.peerUserId, id: phonebookEntries.id, name: phonebookEntries.name, alias: phonebookEntries.alias })
        .from(phonebookLinks)
        .innerJoin(phonebookEntries, eq(phonebookEntries.id, phonebookLinks.entryId))
        .where(and(eq(phonebookEntries.userId, userId), eq(phonebookLinks.state, 'linked')))
        .orderBy(asc(phonebookEntries.createdAt), asc(phonebookEntries.id))
    : [];
  const read = rows.map((r) => {
    const entries = linked
      .filter((l) => l.peer === r.peerUserId)
      .map((l) => ({
        id: l.id,
        name: openPhonebookText({ secret: secret!, userId, field: 'name', sealed: l.name }),
        alias: l.alias === null ? null : openPhonebookText({ secret: secret!, userId, field: 'alias', sealed: l.alias }),
      }));
    // 탈퇴한 상대는 내가 붙인 별명이 있어도 「탈퇴한 사용자」다.
    const shown = r.deletedAt ? DELETED_USER_NAME : r.fromPhonebook && entries[0] ? entries[0].name : r.alias;
    const called = [...new Set([...entries.flatMap((e) => [e.name, ...(e.alias ? [e.alias] : [])]), r.alias])];
    return { id: r.id, peerUserId: r.peerUserId, shown, name: secret ? safeName(shown, r.id) : shown, called, entryIds: entries.map((e) => e.id) };
  });
  const names = read.map((r) => r.name);
  const shown = read.map((r) => r.shown);
  return new Map(
    read.map((r) => [r.id, { peerUserId: r.peerUserId, name: r.name, label: suffixed(r.name, r.id, names), display: suffixed(r.shown, r.id, shown), called: r.called, entryIds: r.entryIds }]),
  );
}

/** 상대 id 로 찾는 이름. 번호 인증을 끈 서버는 탈퇴한 상대만 준다(나머지는 저장한 별명을 그대로 쓴다). */
export async function peerLabels(db: DbExecutor, userId: string): Promise<Map<string, string>> {
  if (identityKey()) return new Map([...(await contactNames(db, userId)).values()].map((c) => [c.peerUserId, c.label]));
  const gone = await db
    .select({ peer: contacts.peerUserId })
    .from(contacts)
    .innerJoin(users, eq(users.id, contacts.peerUserId))
    .where(and(eq(contacts.userId, userId), isNotNull(users.deletedAt)));
  return new Map(gone.map((r) => [r.peer, DELETED_USER_NAME]));
}
