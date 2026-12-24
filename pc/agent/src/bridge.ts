import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionEvent, ExtensionLink } from './relay.js';

/** native host 가 읽는 것. 파일로만 건넨다(명령줄·환경 변수에 싣지 않는다). */
export interface BridgeConfig {
  pipe: string;
  token: string;
}

export function newBridgeConfig(dir = tmpdir()): BridgeConfig {
  const name = `pickle-${randomBytes(9).toString('hex')}`;
  return { pipe: process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : join(dir, `${name}.sock`), token: randomBytes(32).toString('base64url') };
}

export const REQUEST_TIMEOUT_MS = 60_000;

export interface Bridge {
  link: ExtensionLink;
  /** 확장이 붙어 인사할 때까지. */
  connected(timeoutMs: number): Promise<{ userAgent: string }>;
  close(): Promise<void>;
}

/** named pipe(윈도우 밖에서는 unix 소켓) 서버. 첫 줄이 토큰이 아니면 끊는다. 한 번에 host 하나만 듣는다. */
export async function startBridge(config: BridgeConfig): Promise<Bridge> {
  let socket: Socket | null = null;
  let seq = 0;
  let hello: { userAgent: string } | null = null;
  const waiting = new Set<(h: { userAgent: string }) => void>();
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  let onEvent: (e: ExtensionEvent) => void = () => {};
  const sockets = new Set<Socket>();

  const drop = (reason: string): void => {
    socket = null;
    hello = null;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pending.clear();
    onEvent({ type: 'gone' });
  };

  const receive = (line: string): void => {
    const m = JSON.parse(line) as { id?: number; result?: unknown; error?: string; type?: string; userAgent?: string };
    if (m.type === 'hello') {
      hello = { userAgent: m.userAgent ?? '' };
      for (const w of waiting) w(hello);
      waiting.clear();
      return;
    }
    if (m.id === undefined) return onEvent(m as ExtensionEvent);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined) p.reject(new Error(m.error));
    else p.resolve(m.result);
  };

  const server = createServer((s) => {
    sockets.add(s);
    s.setEncoding('utf8');
    let buffer = '';
    let trusted = false;
    s.on('data', (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!trusted) {
          if (line !== config.token) return void s.destroy();
          trusted = true;
          if (socket) {
            socket.destroy();
            drop('확장이 다시 붙었다');
          }
          socket = s;
        } else receive(line);
      }
      // 토큰도 못 보낸 쪽이 메모리를 채우지 못하게 한다.
      if (!trusted && buffer.length > 1024) s.destroy();
    });
    s.on('error', () => {});
    s.on('close', () => {
      sockets.delete(s);
      if (socket === s) drop('확장 연결이 끊겼다');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.pipe, resolve);
  });

  return {
    link: {
      request(op, args) {
        if (!socket) return Promise.reject(new Error('확장이 붙어 있지 않다'));
        const id = ++seq;
        return new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            pending.delete(id);
            reject(new Error(`확장이 답하지 않는다: ${op}`));
          }, REQUEST_TIMEOUT_MS);
          pending.set(id, { resolve, reject, timer });
          socket!.write(`${JSON.stringify({ id, op, ...args })}\n`);
        });
      },
      onEvent(listener) {
        onEvent = listener;
      },
    },
    connected(timeoutMs) {
      if (hello) return Promise.resolve(hello);
      return new Promise((resolve, reject) => {
        const done = (h: { userAgent: string }): void => {
          clearTimeout(timer);
          resolve(h);
        };
        const timer = setTimeout(() => {
          waiting.delete(done);
          reject(new Error('크롬과 피클 확장을 확인해 주세요'));
        }, timeoutMs);
        waiting.add(done);
      });
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') rmSync(config.pipe, { force: true });
    },
  };
}
