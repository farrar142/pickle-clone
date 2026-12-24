import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { WebSocket } from 'ws';
import { pcs, type Db } from '@pickle/db';
import { PC_ONLINE_CHANNEL, PC_REQUEST_CHANNEL, pcOnlineKey, pcReplyChannel, publishEnvelope, subscriberConnection, type PcRequest } from '@pickle/events';
import { CLOSE, isPcResult, RECONNECT_GRACE_MS, type PcCall, type PcReply, type ServerFrame, type SignedCap } from '@pickle/pc-protocol';

export interface PcTimings {
  /** 끊긴 PC 가 다시 붙기를 기다리는 시간. */
  graceMs: number;
  /** ping 간격. 한 번 답이 없으면 끊는다. */
  heartbeatMs: number;
}

const TIMINGS: PcTimings = { graceMs: RECONNECT_GRACE_MS, heartbeatMs: 15_000 };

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
    await this.db.update(pcs).set({ lastSeenAt: new Date(this.now()), version: pc.version }).where(eq(pcs.id, pc.id));
    // 그 사이에 더 새 연결이 왔거나 끊겼으면 아무것도 하지 않는다.
    if (this.connections.get(pc.id) !== connection) return;
    this.sendFrame(socket, { type: 'ready', cap: pc.cap });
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
    this.settle(callId, result);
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
      this.settle(callId, result);
      return true;
    }
    return false;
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
