import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PcLevel } from '@pickle/pc-protocol';
import type { ExtensionEvent, ExtensionLink } from './relay.js';

/** 확장 팝업에 보이는 것. */
export interface PopupStatus {
  pcName: string;
  /** 폰이 증명한 표시 이름. */
  displayName: string;
  /** 지금 PC 가 따르는 상한. */
  level: PcLevel;
  /** 서버에 붙어 있다. */
  online: boolean;
  running: boolean;
}

/** 확장 팝업에서 누른 것. */
export type PopupCommand = { command: 'stop' } | { command: 'disconnect' } | { command: 'lower'; level: PcLevel };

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
  /** 팝업에 보일 상태. 확장이 다시 붙으면 다시 보낸다. */
  setStatus(status: PopupStatus): void;
  onCommand(listener: (c: PopupCommand) => void): void;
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
  let onCommand: (c: PopupCommand) => void = () => {};
  let status: PopupStatus | null = null;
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

  const request: ExtensionLink['request'] = (op, args) => {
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
  };
  const sendStatus = (): void => {
    if (status && hello) void request('status', { value: status }).catch(() => {});
  };

  /** 요청의 답을 넘겼으면 true. */
  const receive = (line: string): boolean | void => {
    const m = JSON.parse(line) as { id?: number; result?: unknown; error?: string; type?: string; userAgent?: string };
    if (m.type === 'hello') {
      hello = { userAgent: m.userAgent ?? '' };
      for (const w of waiting) w(hello);
      waiting.clear();
      sendStatus();
      return;
    }
    if (m.type === 'command') return onCommand(m as unknown as PopupCommand);
    if (m.id === undefined) return onEvent(m as ExtensionEvent);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined) p.reject(new Error(m.error));
    else p.resolve(m.result);
    return true;
  };

  const server = createServer((s) => {
    sockets.add(s);
    s.setEncoding('utf8');
    let buffer = '';
    let trusted = false;
    // 답은 Promise 를 거쳐 나가고 이벤트는 바로 나간다. 답 뒤에 온 것이 답을 앞지르지 않게, 답을 넘기면 이어받는 쪽이 다 돈 다음에 다음 줄을 본다.
    // 앞지르면 Playwright 가 새 탭의 수명 이벤트를 놓쳐 누르기가 돌아오지 않는다.
    let held = false;
    const read = (): void => {
      held = false;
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
        } else if (receive(line)) {
          held = true;
          return void setImmediate(read);
        }
      }
      // 토큰도 못 보낸 쪽이 메모리를 채우지 못하게 한다.
      if (!trusted && buffer.length > 1024) s.destroy();
    };
    s.on('data', (chunk: string) => {
      buffer += chunk;
      if (!held) read();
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
      request,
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
    setStatus(next) {
      status = next;
      sendStatus();
    },
    onCommand(listener) {
      onCommand = listener;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') rmSync(config.pipe, { force: true });
    },
  };
}
