import { asc, desc, eq } from 'drizzle-orm';
import { neverItems, type DbExecutor } from '@pickle/db';
import { localize, NEVER_DEFAULT, type Locale, type NeverItemDto } from '@pickle/protocol';
import { userLocale } from './locale.js';

/** 새 사용자의 기본 줄. 이미 있으면 그대로 둔다. */
export async function addBuiltinNever(db: DbExecutor, userId: string): Promise<void> {
  await db.insert(neverItems).values({ userId, text: NEVER_DEFAULT, builtin: true }).onConflictDoNothing();
}

/** 「말하지 않는 것」. 기본 줄이 맨 앞이고 `locale`(없으면 사용자의 화면 언어)로 옮긴다. */
export async function neverList(db: DbExecutor, userId: string, locale?: Locale): Promise<NeverItemDto[]> {
  const rows = await db
    .select({ id: neverItems.id, text: neverItems.text, builtin: neverItems.builtin })
    .from(neverItems)
    .where(eq(neverItems.userId, userId))
    .orderBy(desc(neverItems.builtin), asc(neverItems.createdAt), asc(neverItems.id));
  if (!rows.some((r) => r.builtin)) return rows;
  const shown = locale ?? (await userLocale(db, userId));
  return rows.map((r) => (r.builtin ? { ...r, text: localize(shown, r.text) } : r));
}

/** 나가는 말을 거를 때 쓰는 글(모델에도 이 글을 준다). */
export const neverTexts = async (db: DbExecutor, userId: string): Promise<string[]> => (await neverList(db, userId)).map((r) => r.text);
