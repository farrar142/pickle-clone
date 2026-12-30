import { and, eq, inArray, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nextOutsideSql, appendEvent, messages, type Db, type DbExecutor } from '@pickle/db';
import { localizeDeep, type ReplyQuote, type WireMessage } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { userLocale } from './locale.js';

type MessageRow = typeof messages.$inferSelect;

/** 답장 말풍선에 붙는 한 줄의 길이. */
const QUOTE_LINE_MAX = 200;

/** 말풍선에서 답장의 인용이 되는 글. 파일 카드는 이름, 글 없이 첨부만 보낸 말은 첨부 이름이다. */
export function quoteText(body: unknown): string {
  const b = body as { text?: string; name?: string; attachments?: Array<{ name: string }> };
  return b.text || b.name || (b.attachments ?? []).map((a) => a.name).join(', ');
}

/** 답장한 줄의 id → 고른 말 한 줄. 고른 말이 감춰졌으면 `deleted` 다. */
export async function replyQuotes(db: DbExecutor, userId: string, rows: ReadonlyArray<Pick<MessageRow, 'id' | 'replyTo'>>): Promise<Map<string, ReplyQuote>> {
  const ids = [...new Set(rows.flatMap((r) => r.replyTo ?? []))];
  if (ids.length === 0) return new Map();
  // rewound-ok: 감춘 말은 「지운 메시지」로 낸다
  const found = await db.select({ id: messages.id, seq: messages.seq, body: messages.body, rewoundAt: messages.rewoundAt }).from(messages).where(and(eq(messages.userId, userId), inArray(messages.id, ids)));
  const byId = new Map(found.map((q) => [q.id, q]));
  return new Map(
    rows.flatMap((r) => {
      if (!r.replyTo) return [];
      const q = byId.get(r.replyTo);
      const quote: ReplyQuote = q && !q.rewoundAt ? { messageId: q.id, ...(q.seq != null ? { seq: q.seq } : {}), text: [...quoteText(q.body)].slice(0, QUOTE_LINE_MAX).join('') } : { messageId: r.replyTo, text: '', deleted: true };
      return [[r.id, quote] as const];
    }),
  );
}

export function toWireMessage(row: MessageRow, replyTo?: ReplyQuote): WireMessage {
  return {
    ...(replyTo ? { replyTo } : {}),
    id: row.id,
    ...(row.seq != null ? { seq: row.seq } : {}),
    role: row.role as WireMessage['role'],
    kind: row.kind as WireMessage['kind'],
    body: row.body as Record<string, unknown>,
    createdAt: row.createdAt.toISOString(),
  };
}

export interface NewMessage {
  userId: string;
  role: 'user' | 'pickle';
  kind: WireMessage['kind'];
  body: Record<string, unknown>;
  /** 앱이 만든 전송 식별자. 같은 값을 다시 보내면 새로 만들지 않는다. */
  clientId?: string;
  /** 명세 08 §10 의 표시. 모델 이력에 다시 실리면 그 일에 켠다. */
  tainted?: boolean;
  /** 실린 바깥 글을 읽은 때(ms, 명세 08 §10). 없으면 지금. */
  outsideAt?: number | SQL<number> | null;
  /** 답장한 말(명세 18 §5). 같은 사용자의 말인지는 부르는 쪽이 본다. */
  replyTo?: string;
}

export interface PostedMessage {
  message: WireMessage;
  /** false 면 같은 clientId 로 이미 있던 메시지다. */
  created: boolean;
}

export interface StagedMessage extends PostedMessage {
  /** 커밋 뒤에 발행할 것. 새로 만들지 않았으면 null. */
  env: Envelope | null;
}

/**
 * 말풍선을 저장하고 `message.created` 이벤트를 쓴다. 트랜잭션(`tx`)을 주면 그 안에서 하고, 발행은 부르는 쪽이 커밋 뒤에 한다.
 * 같은 사용자·같은 clientId 는 한 줄만 남고 같은 메시지를 돌려준다.
 */
export async function postMessageTx(tx: DbExecutor, m: NewMessage): Promise<StagedMessage> {
  return tx.transaction(async (t) => {
    const body = m.role === 'user' ? m.body : localizeDeep(await userLocale(t, m.userId), m.body);
    const [row] = await t
      .insert(messages)
      .values({ userId: m.userId, clientId: m.clientId ?? null, role: m.role, kind: m.kind, body, replyTo: m.replyTo ?? null, tainted: m.tainted ?? false, outsideAt: m.tainted || (m.body as { external?: unknown }).external ? (m.outsideAt ?? nextOutsideSql) : null })
      .onConflictDoNothing({ target: [messages.userId, messages.clientId] })
      .returning();
    if (!row) {
      // rewound-ok: 멱등 키 찾기: 되돌린 말도 같은 말이다
      const [existing] = await t.select().from(messages).where(and(eq(messages.userId, m.userId), eq(messages.clientId, m.clientId!))).limit(1);
      return { message: toWireMessage(existing!, (await replyQuotes(t, m.userId, [existing!])).get(existing!.id)), created: false, env: null };
    }
    // 이벤트 payload 에 seq 가 들어가야 하므로 번호가 잡힌 뒤 만들고, 메시지에도 같은 번호를 적는다.
    const quote = (await replyQuotes(t, m.userId, [row])).get(row.id);
    const ev = await appendEvent(t, m.userId, 'message.created', (seq) => ({ message: toWireMessage({ ...row, seq }, quote) }));
    const [withSeq] = await t.update(messages).set({ seq: ev.seq }).where(eq(messages.id, row.id)).returning();
    return { message: toWireMessage(withSeq!, quote), created: true, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } };
  });
}

/** [postMessageTx] 를 한 트랜잭션으로 쓰고 바로 발행한다. */
export async function postMessage(db: Db, redis: Redis, m: NewMessage): Promise<PostedMessage> {
  const { env, message, created } = await postMessageTx(db, m);
  if (env) await publishEnvelope(redis, m.userId, env);
  return { message, created };
}
