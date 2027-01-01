// 도구가 돌려준 글에 나온 주소. 링크 미리보기를 받을 수 있는 주소를 가린다(명세 21 §16.3). 주소는 해시만 둔다.
import { createHash } from 'node:crypto';
import { seenUrls, type Db } from '@pickle/db';
import { and, eq } from 'drizzle-orm';
import { extractUrls } from './links.js';

const MAX_PER_CALL = 500;

const hashOf = (url: string) => createHash('sha256').update(url).digest('hex');

/** `authored` 는 피클이 지은 것(모델의 지난 말과 도구 입력)이다. 거기 먼저 나온 주소는 적지 않는다. */
export async function rememberUrls(db: Db, userId: string, results: string[], authored: unknown): Promise<void> {
  const found = results.flatMap(extractUrls);
  if (found.length === 0) return;
  const own = new Set(extractUrls(JSON.stringify(authored) ?? ''));
  const fresh = [...new Set(found)].filter((url) => !own.has(url)).slice(0, MAX_PER_CALL);
  if (fresh.length === 0) return;
  // 미리보기 때문에 하던 일이 실패하지 않는다.
  await db
    .insert(seenUrls)
    .values(fresh.map((url) => ({ userId, urlHash: hashOf(url) })))
    .onConflictDoNothing()
    .catch((e) => console.warn('seen urls not saved', e instanceof Error ? e.name : 'unknown'));
}

export async function wasSeenUrl(db: Db, userId: string, url: string): Promise<boolean> {
  const [row] = await db.select({ userId: seenUrls.userId }).from(seenUrls).where(and(eq(seenUrls.userId, userId), eq(seenUrls.urlHash, hashOf(url)))).limit(1);
  return !!row;
}

/** 모델 이력에서 모델이 지은 부분. */
export const authoredBy = (messages: ReadonlyArray<{ role: string; content: unknown }>) => messages.filter((m) => m.role === 'assistant').map((m) => m.content);
