// 가짜 neko·store 와 페이지 쪽 WebSocket 손님. api 는 `@pickle/protocol/testing` 의 것을 쓴다. 값은 시험용 가짜뿐이다.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { LiveSessionResponse } from '@pickle/protocol';
import { FakeLiveApi } from '@pickle/protocol/testing';
import { Hub, type HubOptions } from '../src/hub.js';
import { nekoSignaling } from '../src/neko.js';
import type { PageMessage, ServerMessage } from '../src/page/wire.js';
import { createLiveServer } from '../src/server.js';
import type { LiveStore } from '../src/store.js';

export const ORIGIN = 'https://live.example.test';

/** 온 것을 쌓고, 조건에 맞는 것이 올 때까지 기다린다. */
export class Inbox<T> {
  readonly all: T[] = [];
  private waiting: Array<() => void> = [];

  push(item: T): void {
    this.all.push(item);
    for (const w of this.waiting.splice(0)) w();
  }

  async next(match: (item: T) => boolean): Promise<T> {
    for (;;) {
      const found = this.all.find(match);
      if (found !== undefined) return found;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }
}

export interface NekoEvent {
  who: number;
  event: string;
  payload?: Record<string, unknown>;
}

/** `onEvent` 는 받은 신호마다 온 차례대로 불린다. */
export async function fakeNeko(onEvent?: (e: NekoEvent) => void) {
  const got = new Inbox<NekoEvent>();
  const sockets: WebSocket[] = [];
  let logins = 0;
  const server = createServer((req, res) => {
    if (req.url === '/api/login') {
      res.end(JSON.stringify({ token: `t${++logins}` }));
    } else {
      got.push({ who: Number(req.headers.authorization?.slice('Bearer t'.length)), event: 'logout' });
      res.end('true');
    }
  });
  const wss = new WebSocketServer({ server, path: '/api/ws' });
  wss.on('connection', (ws, req) => {
    const who = Number(req.headers.authorization?.slice('Bearer t'.length));
    sockets[who] = ws;
    ws.on('message', (raw) => {
      const event = { who, ...(JSON.parse(String(raw)) as Omit<NekoEvent, 'who'>) };
      got.push(event);
      onEvent?.(event);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    got,
    connection: { host: '127.0.0.1', port, credentials: { admin: 'fake-admin', user: 'fake-user' } },
    send: (who: number, event: string, payload: unknown) => sockets[who]!.send(JSON.stringify({ event, payload })),
    drop: (who: number) => sockets[who]!.close(),
    close: () => {
      for (const ws of wss.clients) ws.terminate();
      server.close();
      server.closeAllConnections();
    },
  };
}

export class MemoryStore implements LiveStore {
  readonly leases = new Set<string>();
  readonly hosts = new Map<string, string>();
  private kill: (requestId: string) => void = () => {};
  private readonly watchers = new Map<string, Set<(host: string) => void>>();

  async hasLease(requestId: string): Promise<boolean> {
    return this.leases.has(requestId);
  }

  async onKill(listener: (requestId: string) => void): Promise<void> {
    this.kill = listener;
  }

  async watchHost(requestId: string, listener: (host: string) => void): Promise<() => void> {
    const set = this.watchers.get(requestId) ?? new Set();
    this.watchers.set(requestId, set.add(listener));
    listener(this.hosts.get(requestId) ?? '');
    return () => void set.delete(listener);
  }

  publishKill(requestId: string): void {
    this.kill(requestId);
  }

  setHost(requestId: string, host: string): void {
    this.hosts.set(requestId, host);
    for (const l of this.watchers.get(requestId) ?? []) l(host);
  }
}

/** 화면 페이지 쪽 WebSocket 손님. */
export async function pageClient(port: number, headers: { origin?: string } = { origin: ORIGIN }) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/s/ws`, headers);
  const got = new Inbox<ServerMessage>();
  let closed!: () => void;
  const done = new Promise<void>((resolve) => (closed = resolve));
  ws.on('message', (raw) => got.push(JSON.parse(String(raw)) as ServerMessage));
  ws.on('close', () => closed());
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return { ws, got, done, send: (m: PageMessage | Record<string, unknown>) => ws.send(JSON.stringify(m)) };
}

export async function harness(o: Partial<HubOptions> = {}) {
  const neko = await fakeNeko();
  const api = new FakeLiveApi();
  const store = new MemoryStore();
  const logs: string[] = [];
  const hub = new Hub({ api, store, signaling: nekoSignaling, log: (l) => logs.push(l), leaseCheckMs: 5, authTimeoutMs: 1000, ...o });
  await hub.start();
  const server = createLiveServer({ hub, publicOrigin: ORIGIN, taskPool: '10.240.0.0/16' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const clients: WebSocket[] = [];

  const session = (requestId: string, number: number, more: Partial<LiveSessionResponse> = {}): LiveSessionResponse => ({
    requestId,
    session: number,
    connection: neko.connection,
    ice: [{ urls: ['turn:turn.example.test:3478'] }],
    remainingMs: 600_000,
    capped: false,
    reportEveryMs: 20,
    ...more,
  });

  const connect = async (headers?: { origin?: string }) => {
    const page = await pageClient(port, headers);
    clients.push(page.ws);
    return page;
  };

  return {
    neko,
    api,
    store,
    logs,
    hub,
    port,
    session,
    connect,
    /** 토큰을 내고 neko 에 붙은 세션. `who` 는 가짜 neko 의 몇 번째 로그인인지. */
    async open(requestId: string, number: number, who: number, more: Partial<LiveSessionResponse> = {}, host = 'shop.example') {
      api.tokens.set(`tok-${who}`, session(requestId, number, more));
      store.leases.add(requestId);
      if (!store.hosts.has(requestId)) store.setHost(requestId, host);
      const page = await connect();
      page.send({ t: 'auth', token: `tok-${who}` });
      await neko.got.next((e) => e.who === who && e.event === 'control/request');
      // offer 가 페이지에 오면 붙은 것이다.
      neko.send(who, 'signal/provide', { sdp: 'v=0\r\n', iceservers: [{ urls: ['stun:stun.example.test'] }] });
      await page.got.next((m) => m.t === 'offer');
      return page;
    },
    /** 앞서 보낸 것이 다 처리됐는지 보는 표지: 마지막에 보낸 이 키가 neko 에 오면 앞의 것도 끝났다. */
    async flushInput(page: { send(m: PageMessage): void }, who: number) {
      page.send({ t: 'keydown', keysym: 0x7e });
      page.send({ t: 'keyup', keysym: 0x7e });
      await neko.got.next((e) => e.who === who && e.event === 'control/keyup' && e.payload?.keysym === 0x7e);
    },
    async close() {
      for (const ws of clients) ws.terminate();
      await hub.close();
      server.close();
      server.closeAllConnections();
      neko.close();
    },
  };
}
