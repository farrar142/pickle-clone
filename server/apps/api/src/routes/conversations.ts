// 추가 대화 `/v1/conversations`(§9): 피클끼리 용건과 전화 기록을 최신 순 한 목록으로. 이름·넣어두기·삭제는 내 쪽만 바뀐다.
// 전화 기록의 이름·넣어두기·삭제는 `/v1/phone-calls` 가 받는다.
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { peerErrands } from '@pickle/db';
import { peerLabels, peerNameOf, publishEvent } from '@pickle/events';
import { CONVERSATION_TITLE_MAX, CONVERSATIONS_PAGE, type ConversationDto, type ConversationOutcome, type ConversationsResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR = /^(\d{1,15}):([0-9a-f-]{36})$/;

const notFound = (reply: FastifyReply) => sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
const invalid = (reply: FastifyReply) => sendError(reply, new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.'));

interface Row extends Record<string, unknown> {
  kind: 'peer' | 'phone';
  id: string;
  at: Date | string;
  name: string | null;
  title: string | null;
  archived: boolean;
  active: boolean;
  inbound: boolean;
  other: string | null;
  outcome: ConversationOutcome | null;
}

export function registerConversationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const auth = { preHandler: requireAuth(ctx) };

  app.get('/v1/conversations', auth, async (req, reply) => {
    const { archived, before } = req.query as { archived?: string; before?: string };
    const after = before === undefined ? null : CURSOR.exec(before);
    if (before !== undefined && !after) return invalid(reply);
    const userId = req.auth!.userId;
    const me = sql`${userId}::uuid`;
    const stored = archived === 'true';
    const mine = (requester: string, responder: string) => sql`CASE WHEN e.requester_id = ${me} THEN ${sql.raw(requester)} ELSE ${sql.raw(responder)} END`;
    // 시각은 ms 로 자른다: 커서(JS 시각)와 비교가 어긋나지 않게.
    const errands = sql`SELECT 'peer' AS kind, e.id, date_trunc('milliseconds', coalesce((SELECT max(m.created_at) FROM peer_messages m WHERE m.errand_id = e.id), e.created_at)) AS at,
        c.alias AS name,
        coalesce(${mine('e.requester_title', 'e.responder_title')}, CASE WHEN e.requester_id = ${me} THEN e.quote ELSE (SELECT f.text FROM peer_messages f WHERE f.errand_id = e.id ORDER BY f.n LIMIT 1) END) AS title,
        ${mine('e.requester_archived_at', 'e.responder_archived_at')} IS NOT NULL AS archived, e.state <> 'closed' AS active, false AS inbound,
        CASE WHEN e.requester_id = ${me} THEN e.responder_id ELSE e.requester_id END AS other, NULL::text AS outcome
      FROM peer_errands e
      LEFT JOIN contacts c ON c.user_id = ${me} AND c.peer_user_id = CASE WHEN e.requester_id = ${me} THEN e.responder_id ELSE e.requester_id END
      WHERE (e.requester_id = ${me} OR (e.responder_id = ${me} AND NOT e.no_redeliver)) AND ${mine('e.requester_deleted_at', 'e.responder_deleted_at')} IS NULL`;
    // 전화 기록 목록과 같은 것.
    const outgoing = sql`SELECT 'phone', p.id, date_trunc('milliseconds', coalesce(p.called_at, p.created_at)), p.label, coalesce(p.title, p.terms->>'shown', p.purpose),
        p.archived_at IS NOT NULL, p.status IN ('calling', 'dialing', 'active', 'waiting_owner'), false, NULL::uuid,
        CASE WHEN p.status = 'no_answer' THEN 'no_answer' WHEN p.status = 'declined' OR (p.status = 'completed' AND p.result->>'outcome' = 'refused') THEN 'declined'
          WHEN p.status = 'failed' AND p.answered_at IS NULL THEN 'failed' WHEN p.status IN ('completed', 'failed') THEN 'done' WHEN p.status = 'cancelled' THEN 'cancelled' END
      FROM phone_calls p WHERE p.user_id = ${me} AND p.deleted_at IS NULL AND p.status <> 'awaiting_approval' AND (p.status <> 'cancelled' OR p.called_at IS NOT NULL)`;
    const incoming = sql`SELECT 'phone', i.id, date_trunc('milliseconds', i.started_at), p.label, '', false, false, true, NULL::uuid, 'done'
      FROM phone_inbound i LEFT JOIN phone_calls p ON p.id = i.phone_call_id AND p.deleted_at IS NULL WHERE i.user_id = ${me} AND i.ended_at IS NOT NULL`;
    const older = after ? sql`AND (at, id) < (${new Date(Number(after[1])).toISOString()}::timestamptz, ${after[2]!}::uuid)` : sql``;
    const { rows } = await db.execute<Row>(
      sql`SELECT * FROM (${errands} UNION ALL ${outgoing} UNION ALL ${incoming}) t WHERE archived = ${stored} ${older} ORDER BY at DESC, id DESC LIMIT ${CONVERSATIONS_PAGE + 1}`,
    );
    const page = rows.slice(0, CONVERSATIONS_PAGE);
    // 연락처에 없는 상대의 이름.
    const names = new Map<string, string>();
    for (const r of page) if (r.other && !r.name && !names.has(r.other)) names.set(r.other, await peerNameOf(db, userId, r.other));
    const labels = await peerLabels(db, userId);
    const items = page.map((r): ConversationDto => ({
      kind: r.kind,
      id: r.id,
      name: (r.other && labels.get(r.other)) || (r.name ?? (r.other ? names.get(r.other)! : '')),
      title: r.title ?? '',
      at: new Date(r.at).toISOString(),
      archived: r.archived,
      active: r.active,
      ...(r.inbound ? { inbound: true as const } : {}),
      ...(r.outcome ? { outcome: r.outcome } : {}),
    }));
    const last = page.at(-1);
    const out: ConversationsResponse = { items, next: rows.length > CONVERSATIONS_PAGE && last ? `${new Date(last.at).getTime()}:${last.id}` : null };
    return out;
  });

  /** 내가 볼 수 있고 지우지 않은 용건과 내 쪽. 남의 것·없는 것은 null. */
  async function mySide(id: string, userId: string) {
    const [e] = UUID.test(id) ? await db.select().from(peerErrands).where(eq(peerErrands.id, id)) : [];
    if (!e) return null;
    const side = e.requesterId === userId ? 'requester' : e.responderId === userId && !e.noRedeliver ? 'responder' : null;
    if (!side || (side === 'requester' ? e.requesterDeletedAt : e.responderDeletedAt)) return null;
    return { errand: e, side };
  }

  app.patch('/v1/conversations/:id', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    const userId = req.auth!.userId;
    const { title: rawTitle, archived } = (req.body ?? {}) as { title?: unknown; archived?: unknown };
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : rawTitle;
    if (title !== undefined && title !== null && (typeof title !== 'string' || [...title].length > CONVERSATION_TITLE_MAX || title.includes('\0'))) return invalid(reply);
    if (archived !== undefined && typeof archived !== 'boolean') return invalid(reply);
    if (title === undefined && archived === undefined) return invalid(reply);
    const found = await mySide(id, userId);
    if (!found) return notFound(reply);
    const at = archived ? new Date(now()) : null;
    await db
      .update(peerErrands)
      .set(
        found.side === 'requester'
          ? { ...(title !== undefined ? { requesterTitle: title || null } : {}), ...(archived !== undefined ? { requesterArchivedAt: at } : {}) }
          : { ...(title !== undefined ? { responderTitle: title || null } : {}), ...(archived !== undefined ? { responderArchivedAt: at } : {}) },
      )
      .where(eq(peerErrands.id, id));
    await publishEvent(db, redis, userId, 'peer.changed', { errandId: id });
    return reply.status(204).send();
  });

  app.delete('/v1/conversations/:id', auth, async (req, reply) => {
    const { id } = req.params as { id: string };
    const userId = req.auth!.userId;
    const found = await mySide(id, userId);
    if (!found) return notFound(reply);
    if (found.errand.state !== 'closed') return sendError(reply, new ApiError(409, 'errand_active', '그만둔 뒤 지울 수 있어요.'));
    const at = new Date(now());
    await db
      .update(peerErrands)
      .set(found.side === 'requester' ? { requesterDeletedAt: at } : { responderDeletedAt: at })
      .where(eq(peerErrands.id, id));
    await publishEvent(db, redis, userId, 'peer.changed', { errandId: id });
    return reply.status(204).send();
  });
}
