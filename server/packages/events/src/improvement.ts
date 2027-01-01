import { and, desc, eq, lt } from 'drizzle-orm';
import { improvementSamples, messages, users, type Db } from '@pickle/db';
import { asksSecret, maskPrivate } from '@pickle/protocol';

/**
 * 「피클 개선에 함께하기」를 켠 사람의 글을 비밀을 가려 담는다. 담아도 되는 글인지는 부르는 쪽이 정한다.
 * 끄기와는 사용자 행 잠금으로 차례를 선다.
 */
export async function keepSample(db: Db, userId: string, messageId: string, text: string, from: 'user' | 'pickle'): Promise<void> {
  await db.transaction(async (tx) => {
    const [u] = await tx.select({ on: users.improveOptIn }).from(users).where(eq(users.id, userId)).for('share');
    if (!u?.on) return;
    let asked = false;
    if (from === 'user') {
      const [mine] = await tx.select({ seq: messages.seq }).from(messages).where(eq(messages.id, messageId)); // rewound-ok: 방금 저장한 말이다
      // rewound-ok: 바로 앞에 무엇을 물었는지만 본다
      const [before] = await tx.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), lt(messages.seq, mine!.seq!))).orderBy(desc(messages.seq)).limit(1);
      asked = asksSecret((before?.body as { text?: string } | undefined)?.text ?? '');
    }
    await tx.insert(improvementSamples).values({ messageId, userId, text: maskPrivate(text, asked) }).onConflictDoNothing();
  });
}
