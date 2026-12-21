import { and, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { artifacts } from '@pickle/db';
import type { WireArtifact } from '@pickle/protocol';
import type { ObjectStore } from '@pickle/storage';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';
import { RENDER_CSP, renderMarkdown } from '../render.js';

const DEFAULT_LIMIT = 30;
const MAX_LIMIT = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Row = typeof artifacts.$inferSelect;

export function toWireArtifact(r: Pick<Row, 'id' | 'taskId' | 'name' | 'mime' | 'size' | 'createdAt'>): WireArtifact {
  return { id: r.id, taskId: r.taskId, name: r.name, mime: r.mime, size: r.size, createdAt: r.createdAt.toISOString() };
}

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
          cursor ? sql`(${artifacts.createdAt}, ${artifacts.id}) < (${cursor.ts}::timestamptz, ${cursor.id}::uuid)` : undefined,
        ),
      )
      .orderBy(sql`${artifacts.createdAt} desc, ${artifacts.id} desc`)
      .limit(take + 1);
    const page = rows.slice(0, take);
    const last = page.at(-1);
    return { items: page.map((r) => toWireArtifact(r.row)), next: rows.length > take && last ? encodeCursor(last.ts, last.row.id) : null };
  });

  async function owned(userId: string, id: string): Promise<Row | null> {
    if (!UUID.test(id)) return null;
    const [r] = await db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.userId, userId))).limit(1);
    return r ?? null;
  }

  /** 소유 확인 뒤 원본 md 를 MinIO 에서 읽는다. 객체가 없으면 404. */
  async function load(store: ObjectStore, userId: string, id: string): Promise<{ row: Row; data: Uint8Array } | null> {
    const row = await owned(userId, id);
    if (!row) return null;
    const data = await store.get(row.objectKey);
    return data ? { row, data } : null;
  }

  app.get('/v1/artifacts/:id', auth, async (req, reply) => {
    const row = await owned(req.auth!.userId, (req.params as { id: string }).id);
    return row ? toWireArtifact(row) : notFound(reply);
  });

  app.get('/v1/artifacts/:id/render', auth, async (req, reply) => {
    if (!ctx.store) return storageDown(reply);
    const got = await load(ctx.store, req.auth!.userId, (req.params as { id: string }).id);
    if (!got) return notFound(reply);
    return reply
      .header('Content-Security-Policy', RENDER_CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .type('text/html; charset=utf-8')
      .send(renderMarkdown(Buffer.from(got.data).toString('utf8')));
  });

  app.get('/v1/artifacts/:id/download', auth, async (req, reply) => {
    if (!ctx.store) return storageDown(reply);
    const got = await load(ctx.store, req.auth!.userId, (req.params as { id: string }).id);
    if (!got) return notFound(reply);
    return reply
      .header('Content-Disposition', attachment(got.row.name))
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'private, no-store')
      .type(got.row.mime.includes('charset') ? got.row.mime : `${got.row.mime}; charset=utf-8`)
      .send(Buffer.from(got.data));
  });

}
