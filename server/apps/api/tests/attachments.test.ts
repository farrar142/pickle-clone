import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import type { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { artifacts, messages, uploadReservations, users } from '@pickle/db';
import { postMessage, sweepAttachments } from '@pickle/events';
import { bearer, createHarness, newSession, testConfig, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

const MB = 1024 * 1024;
let h: Harness;
let base = '';
const sockets: TestWs[] = [];
beforeAll(async () => {
  h = await createHarness({ chatRatePerMinute: 100 });
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  for (const s of sockets) s.close();
  await h.close();
});

const png = (width: number, height: number): Buffer => {
  const b = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
};

interface Uploaded {
  id: string;
  name: string;
  mime: string;
  size: number;
}

async function upload(who: Session, o: { name?: string; data?: Buffer; type?: string; clientId?: string; app?: Harness } = {}) {
  const q = new URLSearchParams({ clientId: o.clientId ?? randomUUID(), name: o.name ?? '메모.txt' });
  return (o.app ?? h).app.inject({ method: 'POST', url: `/v1/attachments?${q}`, headers: { ...bearer(who), 'content-type': o.type ?? 'text/plain' }, payload: o.data ?? Buffer.from('hello') });
}

async function uploaded(who: Session, o: Parameters<typeof upload>[1] = {}): Promise<Uploaded> {
  const r = await upload(who, o);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as Uploaded;
}

async function connect(who: Session): Promise<TestWs> {
  const c = await TestWs.connect(`ws://${base}/v1/ws`, who.accessToken);
  sockets.push(c);
  await c.waitForFrame('hello');
  return c;
}

/** `message.send` 하나의 답(`message.ack` 또는 `error`). */
async function send(c: TestWs, payload: { clientId?: string; text?: string; attachments?: string[] }) {
  const clientId = payload.clientId ?? randomUUID();
  c.send('message.send', { text: '', ...payload, clientId });
  const from = c.frames.length;
  return (await c.until(() => c.frames.slice(from).find((f) => (f.type === 'message.ack' || f.type === 'error') && f.payload.clientId === clientId))) as { type: string; payload: { code?: string; messageId?: string } };
}

const user = async () => {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  return s;
};
const rowOf = async (id: string) => (await h.t.db.select().from(artifacts).where(eq(artifacts.id, id)))[0]!;
const later = () => new Date(Date.now() + 25 * 3600_000);

describe('GET /v1/attachments/policy', () => {
  it('한도와 동영상 정책을 준다', async () => {
    const s = await user();
    const r = await h.app.inject({ method: 'GET', url: '/v1/attachments/policy', headers: bearer(s) });
    expect(r.json()).toEqual({ maxBytes: 100 * MB, maxPerMessage: 20, thumbnailMaxBytes: 128 * 1024, video: { maxBytes: 100 * MB, longEdge: 1280, bitrate: 3_000_000, fps: 30, maxSeconds: 180 } });
    expect((await h.app.inject({ method: 'GET', url: '/v1/attachments/policy' })).statusCode).toBe(401);
  });
});

describe('POST /v1/attachments', () => {
  it('같은 clientId 를 다시 올리면 같은 첨부고 객체는 하나다', async () => {
    const s = await user();
    const clientId = randomUUID();
    const before = h.store.objects.size;
    const a = await uploaded(s, { clientId });
    const b = await uploaded(s, { clientId });
    expect(b.id).toBe(a.id);
    expect(h.store.objects.size).toBe(before + 1);
    expect(await h.t.db.select().from(uploadReservations)).toEqual([]);
    // 붙기 전에는 보관함 목록에 없다.
    const list = (await h.app.inject({ method: 'GET', url: '/v1/artifacts', headers: bearer(s) })).json() as { items: unknown[] };
    expect(list.items).toEqual([]);
    const got = await h.app.inject({ method: 'GET', url: `/v1/artifacts/${a.id}/download`, headers: bearer(s) });
    expect(got.body).toBe('hello');
  });

  it('첫 바이트가 확장자보다 앞선다', async () => {
    const s = await user();
    expect((await uploaded(s, { name: '사진.txt', data: png(10, 10) })).mime).toBe('image/png');
    expect((await uploaded(s, { name: '가짜.png', type: 'image/png', data: Buffer.from('not a png') })).mime).toBe('application/octet-stream');
    expect((await uploaded(s, { name: '표.xlsx', data: Buffer.from('PK\x03\x04....') })).mime).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  });

  it('너무 큰 파일·픽셀 수 초과·동영상·잘못된 요청은 받지 않고 예약을 남기지 않는다', async () => {
    const s = await user();
    const small = await createHarness({ attachments: { ...testConfig().attachments, maxBytes: 8 } });
    try {
      const other = await newSession(small);
      expect((await upload(other, { app: small, data: Buffer.alloc(9) })).json()).toMatchObject({ error: { code: 'file_too_large' } });
    } finally {
      await small.close();
    }
    expect((await upload(s, { data: png(8000, 5001) })).json()).toMatchObject({ error: { code: 'image_too_large' } });
    // 동영상은 파일과 따로인 정책의 크기를 넘지 않아야 하고, 정책이 없으면 받지 않는다.
    const video = { name: 'v.mp4', type: 'video/mp4', data: Buffer.from('\0\0\0\x18ftypmp42....') };
    const limits = h.config.attachments;
    const policy = limits.video!;
    try {
      limits.video = { ...policy, maxBytes: 8 };
      expect((await upload(s, video)).json()).toMatchObject({ error: { code: 'file_too_large' } });
      limits.video = null;
      expect((await upload(s, video)).json()).toMatchObject({ error: { code: 'video_not_supported' } });
    } finally {
      limits.video = policy;
    }
    expect((await uploaded(s, video)).mime).toBe('video/mp4');
    expect((await upload(s, { clientId: 'x' })).statusCode).toBe(400);
    expect((await upload(s, { data: Buffer.alloc(0) })).statusCode).toBe(400);
    expect(await h.t.db.select().from(uploadReservations)).toEqual([]);
  });

  it('동시에 올려도 총량을 넘지 않는다', async () => {
    const s = await user();
    const limits = h.config.attachments;
    const kept = limits.userTotalBytes;
    limits.userTotalBytes = 10;
    try {
      const rs = await Promise.all([upload(s, { data: Buffer.alloc(6, 1) }), upload(s, { data: Buffer.alloc(6, 2) })]);
      expect(rs.map((r) => r.statusCode).sort()).toEqual([200, 409]);
      expect(rs.find((r) => r.statusCode === 409)!.json()).toMatchObject({ error: { code: 'storage_quota' } });
    } finally {
      limits.userTotalBytes = kept;
    }
  });

  it('총량에는 뽑은 글과 문제 신고에 붙인 것이 모두 든다', async () => {
    const s = await user();
    const sent = await uploaded(s);
    await h.t.db.update(artifacts).set({ extractedBytes: 7 }).where(eq(artifacts.id, sent.id));
    const shot = await uploaded(s, { name: 'a.png', data: png(10, 10) });
    const r = await h.app.inject({ method: 'POST', url: '/v1/reports', headers: bearer(s), payload: { kind: 'chat', body: '화면이 이렇게 보여요', attachments: [shot.id] } });
    expect(r.statusCode, r.body).toBe(201);
    const limits = h.config.attachments;
    const kept = limits.userTotalBytes;
    const used = sent.size + 7 + shot.size;
    try {
      limits.userTotalBytes = used + 4;
      expect((await upload(s)).json()).toMatchObject({ error: { code: 'storage_quota' } });
      limits.userTotalBytes = used + 5;
      expect((await upload(s)).statusCode).toBe(200);
    } finally {
      limits.userTotalBytes = kept;
    }
  });

  it('서버 총량이나 디스크 하한에 닿으면 받지 않는다', async () => {
    const s = await user();
    const limits = h.config.attachments;
    const kept = { ...limits };
    try {
      limits.serverTotalBytes = 1;
      expect((await upload(s)).json()).toMatchObject({ error: { code: 'server_full' } });
      Object.assign(limits, kept, { diskPath: '.', diskFloorBytes: Number.MAX_SAFE_INTEGER });
      expect((await upload(s)).json()).toMatchObject({ error: { code: 'server_full' } });
    } finally {
      Object.assign(limits, kept);
    }
  });

  it('사용자당 동시에 둘까지만 받고, 끊긴 올리기는 예약과 객체를 남기지 않는다', async () => {
    const s = await user();
    const put = h.store.putStream.bind(h.store);
    let started = 0;
    let onStart: () => void = () => {};
    let onFail: () => void = () => {};
    const twoStarted = new Promise<void>((r) => (onStart = r));
    const twoFailed = new Promise<void>((r) => (onFail = r));
    let failed = 0;
    h.store.putStream = async (key: string, body: Readable, size: number, type: string) => {
      if (++started === 2) onStart();
      try {
        await put(key, body, size, type);
      } catch (e) {
        if (++failed === 2) onFail();
        throw e;
      }
    };
    try {
      const open = () => {
        const q = new URLSearchParams({ clientId: randomUUID(), name: 'a.bin' });
        const r = request(`http://${base}/v1/attachments?${q}`, { method: 'POST', headers: { ...bearer(s), 'content-type': 'application/octet-stream', 'content-length': String(MB) } });
        r.on('error', () => undefined);
        r.write(Buffer.alloc(600 * 1024)); // 형식을 보는 앞부분보다 많이, 전부보다는 적게.
        return r;
      };
      const two = [open(), open()];
      await twoStarted;
      expect((await upload(s)).statusCode).toBe(429);
      for (const r of two) r.destroy();
      await twoFailed;
    } finally {
      h.store.putStream = put;
    }
    // 끊긴 쪽의 정리가 끝날 때까지는 다음 올리기가 예약을 지운 뒤 들어간다.
    await expect.poll(async () => (await h.t.db.select().from(uploadReservations)).length, { interval: 5 }).toBe(0);
  });

  it('작은 그림은 주인만 올리고 받는다', async () => {
    const s = await user();
    const other = await user();
    const a = await uploaded(s, { data: png(10, 10), name: 'a.png' });
    const url = `/v1/attachments/${a.id}/thumbnail`;
    const put = (who: Session, data: Buffer) => h.app.inject({ method: 'PUT', url, headers: { ...bearer(who), 'content-type': 'image/png' }, payload: data });
    expect((await put(other, png(5, 5))).statusCode).toBe(404);
    expect((await put(s, Buffer.from('nope'))).statusCode).toBe(400);
    expect((await put(s, Buffer.alloc(200 * 1024))).statusCode).toBe(413);
    expect((await put(s, png(5, 5))).statusCode).toBe(204);
    expect((await h.app.inject({ method: 'GET', url, headers: bearer(s) })).rawPayload).toEqual(png(5, 5));
    expect((await h.app.inject({ method: 'GET', url, headers: bearer(other) })).statusCode).toBe(404);
  });
});

describe('message.send 의 첨부', () => {
  it('글 없이 보내고, 말풍선에 이름·크기가 담기고, 바깥 글 표시가 켜진다. 같은 clientId 는 같은 ack', async () => {
    const s = await user();
    const c = await connect(s);
    const a = await uploaded(s);
    const b = await uploaded(s, { name: 'b.png', data: png(3, 3) });
    const clientId = randomUUID();
    const first = await send(c, { clientId, attachments: [a.id, b.id] });
    expect(first.type).toBe('message.ack');
    const again = await send(c, { clientId, attachments: [a.id, b.id] });
    expect(again.payload.messageId).toBe(first.payload.messageId);

    const [m] = await h.t.db.select().from(messages).where(eq(messages.id, first.payload.messageId!));
    expect(m!.kind).toBe('text');
    expect(m!.body).toEqual({ text: '', attachments: [{ artifactId: a.id, name: '메모.txt', mime: 'text/plain', size: 5 }, { artifactId: b.id, name: 'b.png', mime: 'image/png', size: 33 }] });
    expect(m!.tainted).toBe(true);
    expect(m!.outsideAt).not.toBeNull();
    expect(await rowOf(a.id)).toMatchObject({ messageId: m!.id, tainted: true });
    const list = (await h.app.inject({ method: 'GET', url: '/v1/artifacts', headers: bearer(s) })).json() as { items: unknown[] };
    expect(list.items).toHaveLength(2);
    expect(await h.waitJobs(s.user.id, 1)).toHaveLength(1);
  });

  it('검사한 첨부는 말에 검사 결과를 담는다', async () => {
    const s = await user();
    const c = await connect(s);
    vi.stubEnv('FILE_SCANNER_PROVIDER', 'stub');
    try {
      const a = await uploaded(s);
      const ack = await send(c, { clientId: randomUUID(), attachments: [a.id] });
      const [m] = await h.t.db.select().from(messages).where(eq(messages.id, ack.payload.messageId!));
      expect((m!.body as { attachments: Array<{ scan?: string }> }).attachments[0]!.scan).toBe('clean');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('남의 첨부·없는 첨부·이미 다른 말에 붙은 첨부는 attachment_missing 이고 말이 남지 않는다', async () => {
    const s = await user();
    const other = await user();
    const c = await connect(s);
    const mine = await uploaded(s);
    const theirs = await uploaded(other);
    for (const ids of [[theirs.id], [mine.id, randomUUID()]]) {
      const r = await send(c, { text: '이거 봐', attachments: ids });
      expect(r.payload.code).toBe('attachment_missing');
    }
    expect((await rowOf(mine.id)).messageId).toBeNull();
    expect((await send(c, { attachments: [mine.id] })).type).toBe('message.ack');
    expect((await send(c, { attachments: [mine.id] })).payload.code).toBe('attachment_missing');
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toHaveLength(1);
  });

  it('개수·꼴이 틀리면 연결을 닫는다', async () => {
    const s = await user();
    for (const payload of [{ text: '' }, { text: '', attachments: [] }, { text: 'x', attachments: ['x'] }, { text: '', attachments: Array.from({ length: 21 }, () => randomUUID()) }]) {
      const c = await connect(s);
      c.send('message.send', { clientId: randomUUID(), ...payload });
      expect((await c.waitClosed()).code).toBe(1008);
    }
  });
});

describe('정리와 지우기', () => {
  it('24시간 붙지 않은 올리기를 지우고, 그 뒤에 보내면 사라진 첨부다', async () => {
    const s = await user();
    const c = await connect(s);
    const a = await uploaded(s);
    const key = (await rowOf(a.id)).objectKey;
    await sweepAttachments({ db: h.t.db, redis: h.redis, store: h.store }, new Date());
    expect((await rowOf(a.id)).deletedAt).toBeNull();
    await sweepAttachments({ db: h.t.db, redis: h.redis, store: h.store }, later());
    expect(h.store.objects.has(key)).toBe(false);
    expect((await send(c, { attachments: [a.id] })).payload.code).toBe('attachment_missing');
  });

  it('정리와 보내기가 겹치면 붙거나 지워지거나 하나만 된다', async () => {
    const s = await user();
    const c = await connect(s);
    for (let i = 0; i < 3; i++) {
      const a = await uploaded(s);
      const [, r] = await Promise.all([sweepAttachments({ db: h.t.db, redis: h.redis, store: h.store }, later()), send(c, { attachments: [a.id] })]);
      const row = await rowOf(a.id);
      expect([row.messageId !== null, row.deletedAt !== null]).toEqual(r.type === 'message.ack' ? [true, false] : [false, true]);
      expect(h.store.objects.has(row.objectKey)).toBe(row.deletedAt === null);
    }
  });

  it('대화를 다시 받으면 지운 첨부는 deleted 로 온다', async () => {
    const s = await user();
    const c = await connect(s);
    const [a, b] = [await uploaded(s), await uploaded(s)];
    expect((await send(c, { attachments: [a.id, b.id] })).type).toBe('message.ack');
    await h.app.inject({ method: 'DELETE', url: `/v1/artifacts/${a.id}`, headers: bearer(s) });
    const list = (await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(s) })).json() as { messages: Array<{ body: { attachments?: Array<{ artifactId: string; deleted?: boolean }> } }> };
    const got = list.messages.flatMap((m) => m.body.attachments ?? []);
    expect(got.map((x) => [x.artifactId, x.deleted ?? false])).toEqual([[a.id, true], [b.id, false]]);
  });

  it('보관함 목록은 그 파일이 붙은 말의 번호를 주고, 지운 것은 빠진다. 피클이 만든 파일 카드도 지운 것으로 온다', async () => {
    const s = await user();
    const c = await connect(s);
    const a = await uploaded(s);
    await send(c, { attachments: [a.id] });
    const [made] = await h.t.db.insert(artifacts).values({ userId: s.user.id, name: '정리.md', mime: 'text/markdown', size: 1, objectKey: `users/${s.user.id}/made.md` }).returning();
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'file', body: { artifactId: made!.id, name: made!.name, mime: made!.mime, size: 1 }, clientId: `task-file:${made!.id}` });
    const list = async () => ((await h.app.inject({ method: 'GET', url: '/v1/artifacts', headers: bearer(s) })).json() as { items: Array<{ id: string; messageSeq?: number }> }).items;
    const said = async () => ((await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(s) })).json() as { messages: Array<{ seq: number; kind: string; body: { deleted?: boolean; attachments?: unknown[] } }> }).messages;
    const before = await said();
    const seqs = new Map((await list()).map((i) => [i.id, i.messageSeq]));
    expect(seqs.get(a.id)).toBe(before.find((m) => m.body.attachments)!.seq);
    expect(seqs.get(made!.id)).toBe(before.find((m) => m.kind === 'file')!.seq);

    expect((await h.app.inject({ method: 'DELETE', url: `/v1/artifacts/${made!.id}`, headers: bearer(s) })).statusCode).toBe(204);
    expect((await list()).map((i) => i.id)).toEqual([a.id]);
    expect((await said()).find((m) => m.kind === 'file')!.body.deleted).toBe(true);
  });

  it('지우면 객체가 없어지고 「지운 파일」로 답하며 artifact.deleted 가 간다. 실패한 객체 지우기는 정리가 다시 한다', async () => {
    const s = await user();
    const other = await user();
    const c = await connect(s);
    const a = await uploaded(s, { data: png(4, 4), name: 'a.png' });
    await h.app.inject({ method: 'PUT', url: `/v1/attachments/${a.id}/thumbnail`, headers: { ...bearer(s), 'content-type': 'image/png' }, payload: png(2, 2) });
    await send(c, { attachments: [a.id] });
    const row = await rowOf(a.id);
    const del = (who: Session) => h.app.inject({ method: 'DELETE', url: `/v1/artifacts/${a.id}`, headers: bearer(who) });
    expect((await del(other)).statusCode).toBe(404);

    const remove = h.store.delete.bind(h.store);
    h.store.delete = async () => {
      throw new Error('down');
    };
    try {
      expect((await del(s)).statusCode).toBe(204);
    } finally {
      h.store.delete = remove;
    }
    await c.waitForFrame('artifact.deleted');
    for (const path of ['', '/download', '/render']) {
      const r = await h.app.inject({ method: 'GET', url: `/v1/artifacts/${a.id}${path}`, headers: bearer(s) });
      expect([r.statusCode, r.json()]).toMatchObject([410, { error: { code: 'deleted' } }]);
    }
    expect((await h.app.inject({ method: 'GET', url: `/v1/attachments/${a.id}/thumbnail`, headers: bearer(s) })).statusCode).toBe(410);
    expect(h.store.objects.has(row.objectKey)).toBe(true);
    await sweepAttachments({ db: h.t.db, redis: h.redis, store: h.store }, new Date());
    expect(h.store.objects.has(row.objectKey)).toBe(false);
    expect(h.store.objects.has(row.thumbnailKey!)).toBe(false);
    expect((await del(s)).statusCode).toBe(204);
  });
});
