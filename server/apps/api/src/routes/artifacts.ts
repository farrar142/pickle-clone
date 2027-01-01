import { and, eq, inArray, isNotNull, isNull, not, or, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { artifacts, messages, notRewound } from '@pickle/db';
import { toWireArtifact } from '@pickle/events';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RENDER_CSP, renderMarkdown, renderPage } from '../render.js';
import { deletedFile } from './attachments.js';

const DEFAULT_LIMIT = 30;
const flaggedFile = () => new ApiError(403, 'file_flagged', '위험한 파일로 보여 열 수 없어요.');
const MAX_LIMIT = 100;
/** 보관함에서 글로 펴 보이는 상한(명세 15 §3.3). 넘으면 내려받기만 한다. */
const RENDER_MAX_BYTES = 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = typeof artifacts.$inferSelect;

/** 커서: 마지막 항목의 (생성 시각, id). 시각은 DB 가 준 마이크로초 문자열을 그대로 쓴다(JS Date 로 거치면 잘린다). */
function encodeCursor(ts: string, id: string): string {
  return Buffer.from(JSON.stringify([ts, id])).toString('base64url');
}

function decodeCursor(raw: string): { ts: string; id: string } | null {
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as unknown;
    if (Array.isArray(v) && typeof v[0] === 'string' && typeof v[1] === 'string' && UUID.test(v[1]) && !Number.isNaN(Date.parse(v[0]))) return { ts: v[0], id: v[1] };
  } catch {
    // 아래에서 400
  }
  return null;
}

const storageDown = (reply: FastifyReply) => sendError(reply, new ApiError(503, 'storage_unavailable', '보관함을 지금 쓸 수 없어요.'));
const notFound = (reply: FastifyReply) => sendError(reply, new ApiError(404, 'not_found', '문서를 찾을 수 없어요.'));

/** `Content-Disposition: attachment` — 한글 이름은 RFC 5987 로. */
function attachment(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export function registerArtifactRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db } = ctx;
  const auth = { preHandler: requireAuth(ctx) };

  app.get('/v1/artifacts', auth, async (req, reply) => {
    const q = req.query as { cursor?: string; limit?: string };
    const limit = q.limit === undefined ? DEFAULT_LIMIT : Number(q.limit);
    const cursor = q.cursor === undefined ? null : decodeCursor(q.cursor);
    if (!Number.isSafeInteger(limit) || limit < 1 || (q.cursor !== undefined && !cursor)) {
      return sendError(reply, new ApiError(400, 'invalid_request', 'cursor 또는 limit 이 올바르지 않아요.'));
    }
    const take = Math.min(limit, MAX_LIMIT);
    const rows = await db
      .select({ row: artifacts, ts: sql<string>`${artifacts.createdAt}::text` })
      .from(artifacts)
      .where(
        and(
          eq(artifacts.userId, req.auth!.userId),
          isNull(artifacts.deletedAt),
          // 올리고 아직 보내지 않은 첨부는 보이지 않는다.
          not(and(isNotNull(artifacts.clientId), isNull(artifacts.messageId))!),
          cursor ? sql`(${artifacts.createdAt}, ${artifacts.id}) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)` : undefined,
        ),
      )
      .orderBy(sql`${artifacts.createdAt} desc, ${artifacts.id} desc`)
      .limit(take + 1);
    const page = rows.slice(0, take);
    const last = page.at(-1);
    const seqs = await messageSeqs(req.auth!.userId, page.map((r) => r.row));
    const items = page.map((r) => ({ ...toWireArtifact(r.row), ...(seqs.has(r.row.id) ? { messageSeq: seqs.get(r.row.id)! } : {}) }));
    return { items, next: rows.length > take && last ? encodeCursor(last.ts, last.row.id) : null };
  });

  /** 「채팅에서 보기」가 찾아갈 말: 첨부는 붙은 말, 피클이 만든 파일은 그 파일 카드. */
  async function messageSeqs(userId: string, rows: Row[]): Promise<Map<string, number>> {
    if (rows.length === 0) return new Map();
    const card = sql<string | null>`case when ${messages.kind} = 'file' then ${messages.body} ->> 'artifactId' end`;
    const said = rows.flatMap((r) => (r.messageId ? [r.messageId] : []));
    const found = await db
      .select({ id: messages.id, seq: messages.seq, card })
      .from(messages)
      .where(and(notRewound, eq(messages.userId, userId), or(said.length > 0 ? inArray(messages.id, said) : undefined, inArray(card, rows.map((r) => r.id)))));
    const bySaid = new Map(found.map((m) => [m.id, m.seq]));
    const byCard = new Map(found.flatMap((m) => (m.card ? [[m.card, m.seq] as const] : [])));
    return new Map(rows.flatMap((r) => {
      const seq = r.messageId ? bySaid.get(r.messageId) : byCard.get(r.id);
      return seq == null ? [] : [[r.id, seq] as const];
    }));
  }

  async function owned(userId: string, id: string): Promise<Row | null> {
    if (!UUID.test(id)) return null;
    const [r] = await db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.userId, userId))).limit(1);
    return r ?? null;
  }

  /** 주인의 파일. 없으면 404, 지운 것은 410 으로 답하고 `null`. */
  async function live(req: { auth?: { userId: string } | null; params: unknown }, reply: FastifyReply): Promise<Row | null> {
    const row = await owned(req.auth!.userId, (req.params as { id: string }).id);
    if (row && !row.deletedAt) return row;
    void (row ? sendError(reply, deletedFile()) : notFound(reply));
    return null;
  }

  app.get('/v1/artifacts/:id', auth, async (req, reply) => {
    const row = await live(req, reply);
    return row ? toWireArtifact(row) : reply;
  });

  app.get('/v1/artifacts/:id/render', auth, async (req, reply) => {
    if (!ctx.store) return storageDown(reply);
    const row = await live(req, reply);
    if (!row) return reply;
    // PC·첨부에서 온 파일은 글이 아닐 수 있다: 이름만 보인다.
    const readable = row.mime.startsWith('text/') && row.size <= RENDER_MAX_BYTES;
    if (row.scan === 'flagged') return sendError(reply, flaggedFile());
    const data = readable ? await ctx.store.get(row.objectKey) : null;
    if (readable && !data) return notFound(reply);
    const source = data ? Buffer.from(data).toString('utf8') : `# ${row.name}`;
    return reply
      .header('Content-Security-Policy', RENDER_CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .type('text/html; charset=utf-8')
      .send(data && row.mime.startsWith('text/html') ? renderPage(source) : renderMarkdown(source));
  });

  app.get('/v1/artifacts/:id/download', auth, async (req, reply) => {
    if (!ctx.store) return storageDown(reply);
    const row = await live(req, reply);
    if (!row) return reply;
    if (row.scan === 'flagged') return sendError(reply, flaggedFile());
    const data = await ctx.store.getStream(row.objectKey);
    if (!data) return notFound(reply);
    return reply
      .header('Content-Disposition', attachment(row.name))
      .header('Content-Length', row.size)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .type(!row.mime.startsWith('text/') || row.mime.includes('charset') ? row.mime : `${row.mime}; charset=utf-8`)
      .send(data);
  });

}
