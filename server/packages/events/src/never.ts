import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { contacts, neverItems, type DbExecutor } from '@pickle/db';
import { isText, localize, NEVER_DEFAULT, type Locale, type NeverItemDto } from '@pickle/protocol';
import { userLocale } from './locale.js';

/** 새 사용자의 기본 줄. 이미 있으면 그대로 둔다. */
export async function addBuiltinNever(db: DbExecutor, userId: string): Promise<void> {
  await db.insert(neverItems).values({ userId, text: NEVER_DEFAULT, builtin: true }).onConflictDoNothing();
}

/** 어느 화면 언어로든 기본 줄의 글인지. 지운 줄을 글로 다시 적으면(「되돌리기」) 기본 줄로 되살린다. */
export const isBuiltinNever = (text: string): boolean => isText(text, NEVER_DEFAULT);

/** 「말하지 않는 것」. 기본 줄이 맨 앞이고 `locale`(없으면 사용자의 화면 언어)로 옮긴다. */
export async function neverList(db: DbExecutor, userId: string, locale?: Locale): Promise<NeverItemDto[]> {
  const rows = await db
    .select({ id: neverItems.id, text: neverItems.text, builtin: neverItems.builtin })
    .from(neverItems)
    .where(and(eq(neverItems.userId, userId), isNull(neverItems.contactId)))
    .orderBy(desc(neverItems.builtin), asc(neverItems.createdAt), asc(neverItems.id));
  const shown = rows.some((r) => r.builtin) ? (locale ?? (await userLocale(db, userId))) : 'ko';
  return rows.map((r) => ({ id: r.id, text: r.builtin ? localize(shown, r.text) : r.text }));
}

/** 이 사람에게만 말하지 않는 줄. */
export const contactNeverList = async (db: DbExecutor, userId: string, contactId: string): Promise<NeverItemDto[]> =>
  (await db.select({ id: neverItems.id, text: neverItems.text }).from(neverItems).where(and(eq(neverItems.userId, userId), eq(neverItems.contactId, contactId))).orderBy(asc(neverItems.createdAt), asc(neverItems.id))).map((r) => ({ ...r, builtin: false }));

/**
 * 나가는 말을 거를 때 쓰는 글(모델에도 이 글을 준다). 말이 나가는 모든 길이 이 목록을 쓴다.
 * `to` 가 상대의 id 면 그 사람에게만 말하지 않는 줄도 든다. 누구에게 갈지 모르면 `anyone` 이고 모든 연락처의 줄이 든다.
 */
export async function neverTexts(db: DbExecutor, userId: string, to?: string): Promise<string[]> {
  const all = (await neverList(db, userId)).map((r) => r.text);
  if (!to) return all;
  const own = await db
    .select({ text: neverItems.text })
    .from(neverItems)
    .innerJoin(contacts, eq(contacts.id, neverItems.contactId))
    .where(and(eq(neverItems.userId, userId), ...(to === 'anyone' ? [] : [eq(contacts.peerUserId, to)])));
  return [...all, ...own.map((r) => r.text)];
}
