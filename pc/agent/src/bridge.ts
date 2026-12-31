import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PcLevel } from '@pickle/pc-protocol';
import type { ExtensionEvent, ExtensionLink } from './relay.js';
import type { PopupScreen } from './screen/settings.js';

/** 확장 팝업에 보이는 것. */
export interface PopupStatus {
  pcName: string;
  /** 폰이 증명한 표시 이름. */
  displayName: string;
  /** 지금 PC 가 따르는 상한. */
  level: PcLevel;
  /** 서버에 붙어 있다. */
  online: boolean;
  /** 서버가 이 판을 더 받지 않는다. */
  outdated?: boolean;
  running: boolean;
  /** 이 PC 프로그램이 내 탭을 다룬다. 팝업은 이때만 「내 탭 다루기」를 보인다. */
  userTabs?: boolean;
  /** PC 프로그램의 판. 확장이 다르면 스스로 다시 불러온다. */
  version?: string;
  /** 화면 다루기를 받은 PC 에만 있다. */
  screen?: PopupScreen;
}

/** 확장 팝업에서 누른 것. */
export type PopupCommand = { command: 'stop' } | { command: 'disconnect' } | { command: 'lower'; level: PcLevel } | { command: 'userTabs'; value: boolean } | { command: 'screen'; value: boolean } | { command: 'screenClear' };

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
/** 확장의 답이 이만큼 늦으면 무슨 요청인지 기록에 남긴다. */
const SLOW_MS = 5_000;

export interface Bridge {
  link: ExtensionLink;
  /** 확장이 붙어 인사할 때까지. */
  connected(timeoutMs: number): Promise<{ userAgent: string }>;
  /** 팝업에 보일 상태. 확장이 다시 붙으면 다시 보낸다. */
  setStatus(status: PopupStatus): void;
  onCommand(listener: (c: PopupCommand) => void): void;
  /** 「내 탭 다루기」. 확장이 말하기 전에는 켜진 것으로 본다(꺼져 있으면 확장이 거절한다). */
  userTabs(): boolean;
  /** 붙어 있는 확장의 판. */
  extensionVersion(): string | undefined;
  /** 확장이 붙으면 그 판, 끊기면 null. */
  onConnection(listener: (version: string | null) => void): void;
  close(): Promise<void>;
}

/** named pipe(윈도우 밖에서는 unix 소켓) 서버. 첫 줄이 토큰이 아니면 끊는다. 한 번에 host 하나만 듣고, 다른 크롬 프로필은 먼저 붙은 쪽이 있으면 받지 않는다. */
export async function startBridge(config: BridgeConfig, log: (line: string) => void = () => {}): Promise<Bridge> {
  let socket: Socket | null = null;
  /** 지금 듣는 확장의 프로필. 옛 확장은 알리지 않는다. */
  let holder: string | undefined;
  /** 받지 않은 프로필의 연결. 끊으면 곧바로 다시 붙으려 하므로 열어 둔 채 듣지 않는다. */
  const refused = new Set<Socket>();
  let seq = 0;
  let hello: { userAgent: string } | null = null;
  const waiting = new Set<(h: { userAgent: string }) => void>();
  const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void; timer: NodeJS.Timeout }>();
  let onEvent: (e: ExtensionEvent) => void = () => {};
  let onCommand: (c: PopupCommand) => void = () => {};
  let status: PopupStatus | null = null;
  let userTabs = true;
  let extensionVersion: string | undefined;
  let onConnection: (version: string | null) => void = () => {};
  const sockets = new Set<Socket>();

  const drop = (reason: string): void => {
    socket = null;
    hello = null;
    holder = undefined;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(new Error(reason));
    }
    pending.clear();
    onConnection(null);
    onEvent({ type: 'gone' });
  };

  const request: ExtensionLink['request'] = (op, args) => {
    if (!socket) return Promise.reject(new Error('확장이 붙어 있지 않다'));
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const what = [op, (args as { method?: string } | undefined)?.method].filter(Boolean).join(' ');
      const slow = setTimeout(() => log(`확장의 답이 늦다: ${what}`), SLOW_MS);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`확장이 답하지 않는다: ${op}`));
      }, REQUEST_TIMEOUT_MS);
      const done = (): void => clearTimeout(slow);
      pending.set(id, { resolve: (v) => (done(), resolve(v)), reject: (e) => (done(), reject(e)), timer });
      socket!.write(`${JSON.stringify({ id, op, ...args })}\n`);
    });
  };
  const sendStatus = (): void => {
    if (status && hello) void request('status', { value: status }).catch(() => {});
  };

  /** 요청의 답을 넘겼으면 true. */
  const receive = (line: string): boolean | void => {
    const m = JSON.parse(line) as { id?: number; result?: unknown; error?: string; type?: string; userAgent?: string; version?: string; userTabs?: boolean; command?: string; value?: boolean };
    if (m.type === 'hello') {
      hello = { userAgent: m.userAgent ?? '' };
      log('확장이 붙었다');
      extensionVersion = m.version;
      userTabs = m.userTabs !== false;
      for (const w of waiting) w(hello);
      waiting.clear();
      onConnection(m.version ?? '');
      sendStatus();
      return;
    }
    if (m.type === 'command') {
      if (m.command === 'userTabs') userTabs = m.value !== false;
      return onCommand(m as unknown as PopupCommand);
    }
    if (m.id === undefined) return onEvent(m as ExtensionEvent);
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.error !== undefined) p.reject(new Error(m.error));
    else p.resolve(m.result);
    return true;
  };

  /** 첫 말로 이 연결을 들을지 정한다. 같은 프로필(과 프로필을 모르는 옛 확장)은 새 연결이 앞선 것을 대신한다. */
  const admit = (s: Socket, line: string): boolean => {
    const { profile } = JSON.parse(line) as { profile?: string };
    if (socket && holder && profile && profile !== holder) {
      refused.add(s);
      s.write(`${JSON.stringify({ id: 0, op: 'refused' })}\n`);
      return false;
    }
    if (socket) {
      socket.destroy();
      drop('확장이 다시 붙었다');
    }
    socket = s;
    holder = profile;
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
      // 밀려난 연결에 남은 줄이 자리를 다시 가져가지 않게 한다.
      if (s.destroyed) return;
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!trusted) {
          if (line !== config.token) return void s.destroy();
          trusted = true;
        } else if (refused.has(s) || (socket !== s && !admit(s, line))) {
          continue;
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
      refused.delete(s);
      if (socket !== s) return;
      drop('확장 연결이 끊겼다');
      // 자리가 비었다. 받지 않았던 쪽은 다시 붙는다.
      for (const other of refused) other.destroy();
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
    onConnection(listener) {
      onConnection = listener;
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
    userTabs: () => userTabs,
    extensionVersion: () => extensionVersion,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') rmSync(config.pipe, { force: true });
    },
  };
}
