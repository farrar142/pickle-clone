import { and, eq, type SQL } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { nextOutsideSql, appendEvent, messages, type Db, type DbExecutor } from '@pickle/db';
import { localizeDeep, type WireMessage } from '@pickle/protocol';
import { publishEnvelope, type Envelope } from './bus.js';
import { userLocale } from './locale.js';

type MessageRow = typeof messages.$inferSelect;

export function toWireMessage(row: MessageRow): WireMessage {
  return {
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
      return { message: toWireMessage(existing!), created: false, env: null };
    }
    // 이벤트 payload 에 seq 가 들어가야 하므로 번호가 잡힌 뒤 만들고, 메시지에도 같은 번호를 적는다.
    const ev = await appendEvent(t, m.userId, 'message.created', (seq) => ({ message: toWireMessage({ ...row, seq }) }));
    const [withSeq] = await t.update(messages).set({ seq: ev.seq }).where(eq(messages.id, row.id)).returning();
    return { message: toWireMessage(withSeq!), created: true, env: { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload } };
  });
}

/** [postMessageTx] 를 한 트랜잭션으로 쓰고 바로 발행한다. */
export async function postMessage(db: Db, redis: Redis, m: NewMessage): Promise<PostedMessage> {
  const { env, message, created } = await postMessageTx(db, m);
  if (env) await publishEnvelope(redis, m.userId, env);
  return { message, created };
}
