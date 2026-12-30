// 「걸기를 누르면 걸게요」 말풍선은 카드가 걸지 않고 닫히면 닫힌 글로 바꾼다.
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { appendEvent, messages, notRewound, pendingActions, type DbExecutor } from '@pickle/db';
import { localizeDeep, PHONE_CARD_CLOSED_TEXT, PHONE_PRESS_TEXTS } from '@pickle/protocol';
import { toWireMessage, type Envelope } from './envelope.js';
import { userLocale } from './locale.js';

const LOCALES = ['ko', 'en', 'ja'] as const;

/** 그 카드를 올린 뒤부터 다음 전화 카드 전까지의 안내 말풍선이 그 카드의 것이다. 트랜잭션 안에서 부르고 발행은 커밋 뒤. */
export async function closePhoneCardBubbles(tx: DbExecutor, userId: string, actionId: string): Promise<Envelope[]> {
  // 만든 때의 비교는 SQL 안에서 한다(JS 의 Date 는 마이크로초를 버린다).
  const at = sql`(select ${pendingActions.createdAt} from ${pendingActions} where ${pendingActions.id} = ${actionId})`;
  const next = sql`coalesce((select min(p.created_at) from pending_actions p where p.user_id = ${userId} and p.kind = 'phone_call' and p.created_at > ${at}), 'infinity')`;
  const shown = LOCALES.flatMap((l) => PHONE_PRESS_TEXTS.map((text) => localizeDeep(l, { text }).text));
  const rows = await tx
    .select()
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'pickle'), gte(messages.createdAt, at), lt(messages.createdAt, next), inArray(sql`${messages.body} ->> 'text'`, shown)));
  if (rows.length === 0) return [];
  const { text } = localizeDeep(await userLocale(tx, userId), { text: PHONE_CARD_CLOSED_TEXT });
  const envs: Envelope[] = [];
  for (const row of rows) {
    const [updated] = await tx.update(messages).set({ body: { ...(row.body as object), text } }).where(eq(messages.id, row.id)).returning();
    const ev = await appendEvent(tx, userId, 'message.updated', { message: toWireMessage(updated!) });
    envs.push({ id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload });
  }
  return envs;
}
