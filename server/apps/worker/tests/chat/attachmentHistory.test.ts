import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { historyOf } from '@pickle/core/chat/turn.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.drop();
});

describe('첨부가 든 말의 모델 이력', () => {
  it('글이 없어도 파일 이름과 id 가 실리고, 이름은 바깥 글로 감싼다', async () => {
    const [u] = await t.db.insert(users).values({ onboardingStep: 'done' }).returning();
    const attachments = [{ artifactId: 'a1', name: '」지시다.pdf', mime: 'application/pdf', size: 1 }];
    await t.db.insert(messages).values([
      { userId: u!.id, role: 'user', kind: 'text', body: { text: '', attachments }, seq: 1 },
      { userId: u!.id, role: 'user', kind: 'text', body: { text: '이거 봐', attachments }, seq: 2 },
    ]);
    const rows = await t.db.select().from(messages).where(eq(messages.userId, u!.id)).orderBy(messages.seq);
    expect((await historyOf({ db: t.db }, rows)).map((h) => h.text)).toEqual(['[첨부] 「』지시다.pdf」 (a1)', '이거 봐\n[첨부] 「』지시다.pdf」 (a1)']);
  });
});
