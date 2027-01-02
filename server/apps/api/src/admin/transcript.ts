// 관리자의 대화 열람(명세 21 §16.24, 24). 열람 기록을 남긴 뒤에만 내용을 보이고, 비밀번호·카드 번호·인증번호는 가린다.
import { and, desc, eq } from 'drizzle-orm';
import { messages, notRewound, staffAccessLogs, type Db } from '@pickle/db';
import { asksSecret, maskPrivate } from '@pickle/protocol';

const SHOWN = 200;
export const REASON_MAX = 200;

export interface Bubble {
  /** `user` 면 사용자, 아니면 피클. */
  role: string;
  text: string;
  at: Date;
}

/** 오래된 것부터 넣는다. 피클이 비밀값을 물은 바로 뒤의 사용자 말은 통째로 가린다. */
export function maskBubbles<T extends { role: string; text: string }>(rows: T[]): T[] {
  let secretAsked = false;
  return rows.map((r) => {
    const text = maskPrivate(r.text, r.role === 'user' && secretAsked);
    secretAsked = r.role !== 'user' && asksSecret(r.text);
    return { ...r, text };
  });
}

/** 최근 200개. 까닭이 비면 기록도 남기지 않고 null. 기록을 남기지 못하면 던지고 내용을 읽지 않는다. */
export async function openTranscript(db: Db, o: { by: string; userId: string; reason: string; at: Date }): Promise<Bubble[] | null> {
  const reason = o.reason.trim().slice(0, REASON_MAX);
  if (!reason) return null;
  await db.insert(staffAccessLogs).values({ staff: o.by, targetUserId: o.userId, reason, createdAt: o.at });
  const rows = await db
    .select({ role: messages.role, body: messages.body, at: messages.createdAt })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, o.userId), eq(messages.kind, 'text')))
    .orderBy(desc(messages.seq))
    .limit(SHOWN);
  return maskBubbles(rows.reverse().map((r) => ({ role: r.role, text: String((r.body as { text?: unknown }).text ?? ''), at: r.at })));
}
