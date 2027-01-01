import { randomBytes } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { WebSocket } from 'ws';
import { pcs, type Db } from '@pickle/db';
import { PC_ONLINE_CHANNEL, PC_REQUEST_CHANNEL, pcOnlineKey, pcReplyChannel, publishEnvelope, subscriberConnection, type PcRequest } from '@pickle/events';
import { appRevokeMessage, CLOSE, isPcResult, RECONNECT_GRACE_MS, verifyByPc, type PcAppView, type PcCall, type PcReply, type ServerFrame, type SignedCap } from '@pickle/pc-protocol';

export interface PcTimings {
  /** 끊긴 PC 가 다시 붙기를 기다리는 시간. */
  graceMs: number;
  /** ping 간격. 한 번 답이 없으면 끊는다. */
  heartbeatMs: number;
  /** 프로그램 목록·거두기의 답을 기다리는 시간. */
  askMs: number;
}

const TIMINGS: PcTimings = { graceMs: RECONNECT_GRACE_MS, heartbeatMs: 15_000, askMs: 5000 };

/** 카드의 창 그림은 메모리에만, 이 시간까지(명세 10 §9). */
const PREVIEW_MS = 10 * 60_000;
/** base64 글자 수 상한과 한 사용자가 쥐는 장수. */
const PREVIEW_CHARS = 2_800_000;
const PREVIEWS_PER_USER = 5;

interface Connection {
  pcId: string;
  userId: string;
  socket: WebSocket;
  alive: boolean;
  heartbeat: NodeJS.Timeout;
}

interface Pending {
  userId: string;
  pcId: string;
  call: PcCall;
  uploadId: string;
  /** 기다리는 쪽이 이미 그만뒀을 때 치운다. */
  expiry: NodeJS.Timeout;
  /** 끊긴 동안의 기다림. */
  grace?: NodeJS.Timeout;
}

/** PC 의 연결을 쥐고 worker 의 요청(Redis)을 잇는다. api 는 한 대다(명세 08 §14). */
export class PcHub {
  private readonly connections = new Map<string, Connection>();
  private readonly pending = new Map<string, Pending>();
  /** 끊긴 사이에 멈추라고 한 요청. 다시 붙으면 전한다. */
  private readonly cancelled = new Map<string, Set<string>>();
  private readonly writes = new Set<Promise<unknown>>();
  private readonly previews = new Map<string, { userId: string; data: Buffer; expiresAt: number; expiry: NodeJS.Timeout }>();
  /** 프로그램 목록·거두기의 답을 기다리는 쪽. */
  private readonly asks = new Map<string, { pcId: string; done: (value: unknown) => void }>();
  private readonly sub: Redis;
  private readonly timings: PcTimings;
  private closed = false;
  readonly ready: Promise<unknown>;

  constructor(private readonly db: Db, private readonly redis: Redis, private readonly now: () => number, timings: Partial<PcTimings> = {}) {
    this.timings = { ...TIMINGS, ...timings };
    this.sub = subscriberConnection(redis);
    this.sub.on('message', (_channel: string, raw: string) => this.onRequest(JSON.parse(raw) as PcRequest));
    this.ready = this.sub.subscribe(PC_REQUEST_CHANNEL);
    this.ready.catch(() => {});
  }

  /** 접속 증명을 지난 연결을 받는다. 같은 PC 의 앞 연결은 닫는다. */
  async connect(pc: { id: string; userId: string; version: string; cap: SignedCap }, socket: WebSocket): Promise<void> {
    const old = this.connections.get(pc.id);
    if (old) {
      clearInterval(old.heartbeat);
      old.socket.close(CLOSE.replaced, 'replaced');
    }
    const connection: Connection = { pcId: pc.id, userId: pc.userId, socket, alive: true, heartbeat: setInterval(() => this.beat(connection), this.timings.heartbeatMs) };
    this.connections.set(pc.id, connection);
    socket.on('pong', () => (connection.alive = true));
    socket.on('close', () => this.disconnect(connection));
    await this.markOnline(pc.id);
    // 화면 능력은 접속마다 PC 가 다시 알린다.
    const [row] = await this.db.update(pcs).set({ lastSeenAt: new Date(this.now()), version: pc.version, screen: false }).where(eq(pcs.id, pc.id)).returning({ pendingRevokes: pcs.pendingRevokes });
    // 그 사이에 더 새 연결이 왔거나 끊겼으면 아무것도 하지 않는다.
    if (this.connections.get(pc.id) !== connection) return;
    this.sendFrame(socket, { type: 'ready', cap: pc.cap, screen: true });
    for (const [appId, nonce] of Object.entries(row?.pendingRevokes ?? {})) this.sendFrame(socket, { type: 'app_revoke', id: randomBytes(12).toString('base64url'), appId, nonce });
    for (const id of this.cancelled.get(pc.id) ?? []) this.sendFrame(socket, { type: 'cancel', id });
    this.cancelled.delete(pc.id);
    // 답을 못 받은 요청을 다시 보낸다. PC 는 같은 순번을 두 번 실행하지 않는다.
    for (const p of this.pending.values()) {
      if (p.pcId !== pc.id) continue;
      clearTimeout(p.grace);
      this.sendFrame(socket, { type: 'request', uploadId: p.uploadId, ...p.call });
    }
    if (!old) await this.announce(pc.userId, pc.id, true);
    await this.redis.publish(PC_ONLINE_CHANNEL, JSON.stringify({ userId: pc.userId, pcId: pc.id }));
  }

  /** WebSocket 으로 온 답. 그 PC 에게 시킨 것만 받는다. */
  response(pcId: string, callId: string, result: unknown): void {
    const p = this.pending.get(callId);
    if (p?.pcId !== pcId || !isPcResult(result)) return;
    this.settle(callId, this.keepPreview(p.userId, result));
  }

  /** HTTP 로 올린 큰 답. `uploadId` 는 한 번만 쓴다. */
  upload(uploadId: string, body: Buffer): boolean {
    for (const [callId, p] of this.pending) {
      if (p.uploadId !== uploadId) continue;
      let result: unknown;
      try {
        result = JSON.parse(body.toString('utf8'));
      } catch {
        return false;
      }
      if (!isPcResult(result)) return false;
      this.settle(callId, this.keepPreview(p.userId, result));
      return true;
    }
    return false;
  }

  /** 그림은 여기서 떼어 낸다: Redis 와 worker 에 가지 않는다. */
  private keepPreview(userId: string, result: PcReply): PcReply {
    if (result.status !== 'ask' || result.ask.previewData === undefined) return result;
    const { previewData, ...ask } = result.ask;
    const id = ask.screen?.kind === 'screen-act' ? ask.screen.preview?.id : undefined;
    if (id && previewData.length <= PREVIEW_CHARS) {
      this.dropPreview(userId, id);
      const mine = [...this.previews].filter(([, p]) => p.userId === userId);
      for (const [key, p] of mine.slice(0, Math.max(0, mine.length - PREVIEWS_PER_USER + 1))) {
        clearTimeout(p.expiry);
        this.previews.delete(key);
      }
      const key = `${userId}:${id}`;
      const expiry = setTimeout(() => this.previews.delete(key), PREVIEW_MS);
      expiry.unref();
      this.previews.set(key, { userId, data: Buffer.from(previewData, 'base64'), expiresAt: this.now() + PREVIEW_MS, expiry });
    }
    return { ...result, ask };
  }

  preview(userId: string, id: string): Buffer | null {
    const p = this.previews.get(`${userId}:${id}`);
    return p && p.expiresAt > this.now() ? p.data : null;
  }

  dropPreview(userId: string, id: string): void {
    const key = `${userId}:${id}`;
    clearTimeout(this.previews.get(key)?.expiry);
    this.previews.delete(key);
  }

  async screenCapability(pcId: string, userId: string, available: boolean): Promise<void> {
    await this.db.update(pcs).set({ screen: available }).where(and(eq(pcs.id, pcId), eq(pcs.userId, userId)));
  }

  /** 다루는 프로그램. 붙어 있지 않거나 답이 없으면 null. */
  async apps(userId: string, pcId: string): Promise<PcAppView[] | null> {
    const apps = await this.ask(userId, pcId, (id) => ({ type: 'apps_list', id }));
    return Array.isArray(apps) ? (apps as PcAppView[]) : null;
  }

  appsAnswer(pcId: string, id: string, apps: unknown): void {
    const ask = this.asks.get(id);
    if (ask?.pcId !== pcId || !Array.isArray(apps)) return;
    ask.done(apps.map((a: Partial<PcAppView> | null) => ({ appId: String(a?.appId), name: String(a?.name), publisher: String(a?.publisher), location: String(a?.location) })));
  }

  /** 거두기는 PC 가 서명해 답할 때까지 남는다. 지금 답이 없으면 `null`(다음 접속에 다시 보낸다). */
  async revokeApp(userId: string, pcId: string, appId: string, nonce: string): Promise<string | null> {
    await this.db.update(pcs).set({ pendingRevokes: sql`${pcs.pendingRevokes} || jsonb_build_object(${appId}::text, ${nonce}::text)` }).where(eq(pcs.id, pcId));
    const signature = await this.ask(userId, pcId, (id) => ({ type: 'app_revoke', id, appId, nonce }));
    return typeof signature === 'string' ? signature : null;
  }

  async revokeAnswer(pcId: string, id: string, appId: string, signature: string): Promise<void> {
    const [row] = await this.db.select({ key: pcs.pcPublicKey, pending: pcs.pendingRevokes }).from(pcs).where(eq(pcs.id, pcId));
    const nonce = row && Object.hasOwn(row.pending, appId) ? row.pending[appId]! : null;
    if (!row || nonce === null || !verifyByPc(row.key, appRevokeMessage(pcId, appId, nonce), signature)) return;
    await this.db.update(pcs).set({ pendingRevokes: sql`${pcs.pendingRevokes} - ${appId}::text` }).where(eq(pcs.id, pcId));
    const ask = this.asks.get(id);
    if (ask?.pcId === pcId) ask.done(signature);
  }

  private ask(userId: string, pcId: string, frame: (id: string) => ServerFrame): Promise<unknown> {
    const c = this.connections.get(pcId);
    if (c?.userId !== userId) return Promise.resolve(null);
    const id = randomBytes(12).toString('base64url');
    return new Promise((resolve) => {
      const done = (value: unknown) => {
        clearTimeout(timer);
        this.asks.delete(id);
        resolve(value);
      };
      const timer = setTimeout(() => done(null), this.timings.askMs);
      this.asks.set(id, { pcId, done });
      this.sendFrame(c.socket, frame(id));
    });
  }

  cap(pcId: string, cap: SignedCap): void {
    const c = this.connections.get(pcId);
    if (c) this.sendFrame(c.socket, { type: 'cap', cap });
  }

  /** 앱에서 끊었다. 붙어 있으면 알리고 닫는다. 기다리던 요청은 `offline` 이다. */
  async revoke(userId: string, pcId: string): Promise<void> {
    for (const [callId, p] of this.pending) if (p.pcId === pcId) this.settle(callId, { status: 'offline', sent: true });
    this.cancelled.delete(pcId);
    const c = this.connections.get(pcId);
    if (!c) return;
    this.connections.delete(pcId);
    clearInterval(c.heartbeat);
    this.sendFrame(c.socket, { type: 'revoked' });
    c.socket.close(CLOSE.revoked, 'revoked');
    await this.redis.del(pcOnlineKey(pcId));
    await this.announce(userId, pcId, false);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) {
      clearTimeout(p.expiry);
      clearTimeout(p.grace);
    }
    this.pending.clear();
    for (const p of this.previews.values()) clearTimeout(p.expiry);
    this.previews.clear();
    for (const ask of [...this.asks.values()]) ask.done(null);
    for (const c of this.connections.values()) {
      clearInterval(c.heartbeat);
      c.socket.terminate();
      this.track(this.redis.del(pcOnlineKey(c.pcId)));
    }
    this.connections.clear();
    this.sub.disconnect();
    await Promise.allSettled(this.writes);
  }

  private onRequest(request: PcRequest): void {
    if (request.kind === 'forget') return this.drop(request.callId);
    if (request.kind === 'cancel') return this.cancel(request.userId, request.pcId, request.callId);
    if (request.kind === 'release') return this.release(request.userId, request.pcId, request.taskId);
    if (request.kind === 'revoke') return void this.track(this.revoke(request.userId, request.pcId));
    if (request.kind === 'disconnect') {
      const c = this.connections.get(request.pcId);
      if (c?.userId === request.userId) c.socket.close(CLOSE.unauthorized, 'suspended');
      return;
    }
    const { userId, pcId, call, timeoutMs } = request;
    const c = this.connections.get(pcId);
    if (c?.userId !== userId) return this.reply(call.id, { status: 'offline' });
    this.drop(call.id);
    const uploadId = randomBytes(24).toString('base64url');
    const expiry = setTimeout(() => this.drop(call.id), timeoutMs);
    this.pending.set(call.id, { userId, pcId, call, uploadId, expiry });
    this.sendFrame(c.socket, { type: 'request', uploadId, ...call });
  }

  /** 붙어 있지 않으면 버린다: 연결이 끊긴 PC 는 스스로 탭에서 뗀다. */
  private release(userId: string, pcId: string, taskId: string): void {
    const c = this.connections.get(pcId);
    if (c?.userId === userId) this.sendFrame(c.socket, { type: 'release', taskId });
  }

  private cancel(userId: string, pcId: string, callId: string): void {
    const c = this.connections.get(pcId);
    if (c?.userId === userId) return this.sendFrame(c.socket, { type: 'cancel', id: callId });
    const p = this.pending.get(callId);
    if (p?.userId !== userId || p.pcId !== pcId) return;
    const set = this.cancelled.get(pcId) ?? new Set<string>();
    this.cancelled.set(pcId, set.add(callId));
    this.settle(callId, { status: 'rejected', code: 'stopped', reason: '멈췄어요.', tainted: p.call.tainted, read: false });
  }

  private disconnect(connection: Connection): void {
    clearInterval(connection.heartbeat);
    const { pcId, userId } = connection;
    // 새 연결이 대신했거나 우리가 닫은 연결.
    if (this.closed || this.connections.get(pcId) !== connection) return;
    this.connections.delete(pcId);
    for (const [callId, p] of this.pending) {
      if (p.pcId !== pcId) continue;
      p.grace = setTimeout(() => this.settle(callId, { status: 'offline', sent: true }), this.timings.graceMs);
    }
    this.track(
      (async () => {
        await this.redis.del(pcOnlineKey(pcId));
        await this.db.update(pcs).set({ lastSeenAt: new Date(this.now()) }).where(eq(pcs.id, pcId));
        await this.announce(userId, pcId, false);
      })(),
    );
  }

  private beat(c: Connection): void {
    if (!c.alive) return c.socket.terminate();
    c.alive = false;
    c.socket.ping();
    this.track(this.markOnline(c.pcId));
  }

  private markOnline(pcId: string): Promise<unknown> {
    return this.redis.set(pcOnlineKey(pcId), '1', 'PX', this.timings.heartbeatMs * 3);
  }

  private async announce(userId: string, pcId: string, online: boolean): Promise<void> {
    await publishEnvelope(this.redis, userId, { type: 'pc.status', ts: new Date(this.now()).toISOString(), payload: { pcId, online } });
  }

  private settle(callId: string, result: PcReply): void {
    this.drop(callId);
    this.reply(callId, result);
  }

  private drop(callId: string): void {
    const p = this.pending.get(callId);
    if (!p) return;
    clearTimeout(p.expiry);
    clearTimeout(p.grace);
    this.pending.delete(callId);
  }

  private reply(callId: string, result: PcReply): void {
    this.track(this.redis.publish(pcReplyChannel(callId), JSON.stringify(result)));
  }

  private sendFrame(socket: WebSocket, frame: ServerFrame): void {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
  }

  private track(work: Promise<unknown>): void {
    const tracked = work.catch((e) => console.warn('[api] PC 연결 정리 실패', (e as Error).message)).finally(() => this.writes.delete(tracked));
    this.writes.add(tracked);
  }
}
