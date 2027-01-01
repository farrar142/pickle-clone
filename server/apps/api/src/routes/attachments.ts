// 첨부 올리기·작은 그림·정책과 `DELETE /v1/artifacts/{id}`(명세 15 §3, §9).
import { statfs } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { and, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { artifacts, uploadReservations } from '@pickle/db';
import { deleteArtifact, fileScanner, scanFile, RESERVATION_BEAT_MS, RESERVATION_STALE_MS, toWireArtifact } from '@pickle/events';
import type { ObjectStore } from '@pickle/storage';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { HEAD_BYTES, sniff, type Sniffed } from '../attachments/sniff.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 바이트가 이만큼 오지 않으면 올리기를 끊는다. */
const IDLE_MS = 60_000;
const MAX_NAME = 200;

export const deletedFile = () => new ApiError(410, 'deleted', '지운 파일이에요.');
const notFound = () => new ApiError(404, 'not_found', '파일을 찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');
const tooLarge = () => new ApiError(413, 'file_too_large', '100MB 까지 보낼 수 있어요.');
const quota = () => new ApiError(409, 'storage_quota', '보관함이 가득 찼어요. 첨부를 지우고 다시 보내 주세요.');
const serverFull = () => new ApiError(507, 'server_full', '지금은 파일을 받을 수 없어요.');
const busy = () => new ApiError(429, 'too_many_uploads', '올리는 중인 파일이 있어요.', {}, { 'retry-after': '2' });
const broken = () => new ApiError(400, 'upload_incomplete', '올리지 못했어요.');

type Row = typeof artifacts.$inferSelect;

/** 앞부분을 모은다. 남은 것은 같은 흐름에서 이어 읽는다. */
async function readHead(source: AsyncIterator<Buffer>, want: number): Promise<{ head: Buffer; done: boolean }> {
  const chunks: Buffer[] = [];
  let size = 0;
  while (size < want) {
    const next = await source.next();
    if (next.done) return { head: Buffer.concat(chunks), done: true };
    chunks.push(next.value);
    size += next.value.length;
  }
  return { head: Buffer.concat(chunks), done: false };
}

async function* whole(head: Buffer, rest: AsyncIterator<Buffer>, done: boolean, onChunk: () => void): AsyncGenerator<Buffer> {
  yield head;
  if (done) return;
  for (;;) {
    const next = await rest.next();
    if (next.done) return;
    onChunk();
    yield next.value;
  }
}

/** 올리는 동안만 소켓의 잠잠한 시간을 잰다(`inject` 시험의 소켓에는 시간 제한이 없다). */
async function whileAlive<T>(socket: Socket, run: () => Promise<T>): Promise<T> {
  if (typeof socket.setTimeout !== 'function') return run();
  const drop = () => socket.destroy();
  socket.setTimeout(IDLE_MS);
  socket.once('timeout', drop);
  try {
    return await run();
  } finally {
    socket.removeListener('timeout', drop);
    socket.setTimeout(0);
  }
}

export function registerAttachmentRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now } = ctx;
  const limits = ctx.config.attachments;
  const auth = { preHandler: requireAuth(ctx) };

  const mine = async (userId: string, clientId: string): Promise<Row | null> =>
    (await db.select().from(artifacts).where(and(eq(artifacts.userId, userId), eq(artifacts.clientId, clientId))).limit(1))[0] ?? null;

  /** 올린 첨부만(피클이 만든 파일에는 작은 그림을 달지 않는다). */
  async function upload(userId: string, id: string): Promise<Row> {
    const [row] = UUID.test(id) ? await db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.userId, userId), isNotNull(artifacts.clientId))).limit(1) : [];
    if (!row) throw notFound();
    if (row.deletedAt) throw deletedFile();
    return row;
  }

  /**
   * 총량과 동시 올리기 자리를 잡는다. 한 번에 하나씩 세어(트랜잭션 잠금) 함께 올려도 넘지 않는다.
   * 같은 `clientId` 의 앞선 예약은 버린다: 응답을 잃고 다시 올린 것이라 앞의 것은 끝에서 물러난다.
   */
  async function reserve(userId: string, clientId: string, size: number): Promise<{ id: string; objectKey: string }> {
    const id = randomUUID();
    const objectKey = `users/${userId}/uploads/${id}`;
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pickle:attachments'))`);
      await tx.delete(uploadReservations).where(and(eq(uploadReservations.userId, userId), eq(uploadReservations.clientId, clientId)));
      const alive = sql`${uploadReservations.createdAt} > now() - make_interval(secs => ${RESERVATION_STALE_MS / 1000})`;
      const [held] = await tx
        .select({
          count: sql<number>`count(*)::int`,
          own: sql<number>`count(*) filter (where ${uploadReservations.userId} = ${userId})::int`,
          bytes: sql<number>`coalesce(sum(${uploadReservations.size}), 0)::float8`,
          ownBytes: sql<number>`coalesce(sum(${uploadReservations.size}) filter (where ${uploadReservations.userId} = ${userId}), 0)::float8`,
        })
        .from(uploadReservations)
        .where(alive);
      if (held!.own >= limits.userConcurrent || held!.count >= limits.serverConcurrent) throw busy();
      // 원본과 작은 그림(상한으로 센다), 뽑은 글. 피클이 만든 파일은 세지 않는다.
      const [used] = await tx
        .select({
          total: sql<number>`coalesce(sum(${artifacts.size} + ${artifacts.extractedBytes} + case when ${artifacts.thumbnailKey} is null then 0 else ${limits.thumbnailMaxBytes} end), 0)::float8`,
          own: sql<number>`coalesce(sum(${artifacts.size} + ${artifacts.extractedBytes} + case when ${artifacts.thumbnailKey} is null then 0 else ${limits.thumbnailMaxBytes} end) filter (where ${artifacts.userId} = ${userId}), 0)::float8`,
        })
        .from(artifacts)
        .where(and(isNotNull(artifacts.clientId), isNull(artifacts.deletedAt)));
      if (used!.own + held!.ownBytes + size > limits.userTotalBytes) throw quota();
      if (used!.total + held!.bytes + size > limits.serverTotalBytes) throw serverFull();
      if (limits.diskPath) {
        const disk = await statfs(limits.diskPath);
        if (disk.bavail * disk.bsize - held!.bytes - size < limits.diskFloorBytes) throw serverFull();
      }
      await tx.insert(uploadReservations).values({ id, userId, clientId, size, objectKey });
    });
    return { id, objectKey };
  }

  async function receive(store: ObjectStore, userId: string, clientId: string, name: string, size: number, body: Readable): Promise<Row> {
    const reservation = await reserve(userId, clientId, size);
    const release = () => db.delete(uploadReservations).where(eq(uploadReservations.id, reservation.id)).returning({ id: uploadReservations.id });
    let beatAt = now();
    const beat = () => {
      if (now() - beatAt < RESERVATION_BEAT_MS) return;
      beatAt = now();
      void db.update(uploadReservations).set({ createdAt: sql`now()` }).where(eq(uploadReservations.id, reservation.id)).catch(() => undefined);
    };
    let found: Sniffed;
    const through = new PassThrough();
    try {
      // 요청 본문의 오류·끊김이 `through` 로 넘어온다.
      const piped = pipeline(body, through);
      piped.catch(() => undefined);
      const source = through[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
      const { head, done } = await readHead(source, Math.min(size, HEAD_BYTES));
      found = sniff(head, name);
      if (found.mime.startsWith('video/')) {
        if (!limits.video) throw new ApiError(415, 'video_not_supported', '동영상은 아직 보낼 수 없어요.');
        if (size > limits.video.maxBytes) throw new ApiError(413, 'file_too_large', '이 동영상은 너무 길어서 보낼 수 없어요');
      }
      if (found.pixels !== null && found.pixels > limits.maxImagePixels) throw new ApiError(422, 'image_too_large', '사진이 너무 커서 보낼 수 없어요.');
      if (done && head.length !== size) throw broken();
      await store.putStream(reservation.objectKey, Readable.from(whole(head, source, done, beat), { objectMode: false }), size, found.mime);
    } catch (e) {
      through.destroy();
      await release();
      await store.delete(reservation.objectKey).catch(() => undefined);
      if (e instanceof ApiError) throw e;
      if (body.destroyed || (e as { code?: string }).code === 'ERR_STREAM_PREMATURE_CLOSE') throw broken();
      throw e;
    }
    const scanner = fileScanner();
    const stored = scanner ? await store.get(reservation.objectKey) : null;
    const scan = stored ? await scanFile(stored, name, scanner) : null;
    const row = await db.transaction(async (tx) => {
      const [held] = await tx.delete(uploadReservations).where(eq(uploadReservations.id, reservation.id)).returning({ id: uploadReservations.id });
      if (!held) return null;
      const [created] = await tx
        .insert(artifacts)
        .values({ userId, clientId, name, mime: found.mime, size, objectKey: reservation.objectKey, scan })
        .onConflictDoNothing()
        .returning();
      return created ?? null;
    });
    if (row) return row;
    // 같은 올리기가 다시 와 이 예약을 가져갔거나 먼저 끝났다.
    await store.delete(reservation.objectKey).catch(() => undefined);
    const other = await mine(userId, clientId);
    if (!other) throw busy();
    return other;
  }

  app.get('/v1/attachments/policy', auth, async () => ({
    maxBytes: limits.maxBytes,
    maxPerMessage: limits.maxPerMessage,
    thumbnailMaxBytes: limits.thumbnailMaxBytes,
    video: limits.video,
  }));

  app.delete('/v1/artifacts/:id', auth, async (req, reply) => {
    if (!ctx.store) return sendError(reply, new ApiError(503, 'storage_unavailable', '보관함을 지금 쓸 수 없어요.'));
    const { id } = req.params as { id: string };
    const ok = UUID.test(id) && (await deleteArtifact({ db, redis, store: ctx.store }, req.auth!.userId, id, new Date(now())));
    return ok ? reply.code(204).send() : sendError(reply, notFound());
  });

  // 올리기 길만 본문을 모으지 않고 흐름으로 받는다. 다른 길의 본문 한도는 그대로다.
  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser('*', (_req, payload, done) => done(null, payload));

    const store = (): ObjectStore => {
      if (!ctx.store) throw new ApiError(503, 'storage_unavailable', '보관함을 지금 쓸 수 없어요.');
      return ctx.store;
    };
    /** 오류로 끝내면 남은 본문을 받지 않고 연결을 닫는다. */
    const fail = (reply: FastifyReply, e: unknown) => {
      if (!(e instanceof ApiError)) throw e;
      return sendError(reply.header('connection', 'close'), e);
    };

    scope.post('/v1/attachments', auth, async (req, reply) => {
      try {
        const q = req.query as { clientId?: string; name?: string };
        const name = (q.name ?? '').replace(/[\p{Cc}\\/]+/gu, ' ').trim().slice(0, MAX_NAME);
        const size = Number(req.headers['content-length']);
        if (!q.clientId || !UUID.test(q.clientId) || !name || !Number.isSafeInteger(size) || size < 1) throw invalid();
        if (size > limits.maxBytes) throw tooLarge();
        const userId = req.auth!.userId;
        const before = await mine(userId, q.clientId);
        const row = before ?? (await whileAlive(req.socket, () => receive(store(), userId, q.clientId!, name, size, req.body as Readable)));
        if (row.deletedAt) throw deletedFile();
        return reply.header('connection', before ? 'close' : 'keep-alive').send(toWireArtifact(row));
      } catch (e) {
        return fail(reply, e);
      }
    });

    scope.put('/v1/attachments/:id/thumbnail', auth, async (req, reply) => {
      try {
        const userId = req.auth!.userId;
        const row = await upload(userId, (req.params as { id: string }).id);
        const size = Number(req.headers['content-length']);
        if (!Number.isSafeInteger(size) || size < 1) throw invalid();
        if (size > limits.thumbnailMaxBytes) throw new ApiError(413, 'file_too_large', '작은 그림이 너무 커요.');
        const chunks: Buffer[] = [];
        for await (const c of req.body as Readable) chunks.push(c as Buffer);
        const data = Buffer.concat(chunks);
        const found = sniff(data, '');
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(found.mime)) throw invalid();
        const key = `${row.objectKey}.thumb`;
        await store().put(key, data, found.mime);
        const [kept] = await db.update(artifacts).set({ thumbnailKey: key }).where(and(eq(artifacts.id, row.id), isNull(artifacts.deletedAt), ne(artifacts.objectKey, ''))).returning({ id: artifacts.id });
        if (!kept) {
          await store().delete(key);
          throw deletedFile();
        }
        return reply.code(204).send();
      } catch (e) {
        return fail(reply, e);
      }
    });

    scope.get('/v1/attachments/:id/thumbnail', auth, async (req, reply) => {
      try {
        const row = await upload(req.auth!.userId, (req.params as { id: string }).id);
        const data = row.thumbnailKey ? await store().get(row.thumbnailKey) : null;
        if (!data) throw notFound();
        const bytes = Buffer.from(data);
        return reply.header('X-Content-Type-Options', 'nosniff').header('Cache-Control', 'private, no-store').type(sniff(bytes, '').mime).send(bytes);
      } catch (e) {
        return fail(reply, e);
      }
    });
  });
}
