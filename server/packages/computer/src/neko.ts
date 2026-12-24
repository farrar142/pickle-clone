// 컨테이너의 neko 를 켜고 끄는 `LiveStream`(04 §3·§7·§10).
import type { LiveConnection } from '@pickle/protocol';
import { computerFetch } from './computerFetch.js';
import { KernelFs, type ComputerFs } from './fs.js';
import type { ComputerEndpoint, NekoCredentials } from './launcher.js';
import type { LiveStream } from './liveStream.js';

export const NEKO_PORT = 8080;

export interface NekoLiveStreamOptions {
  fetch?: typeof globalThis.fetch;
  /** 시험에서 가짜를 끼운다. */
  fs?: (ep: ComputerEndpoint) => Pick<ComputerFs, 'exec'>;
  /** 켠 neko 가 답할 때까지의 한도(ms). */
  readyTimeoutMs?: number;
  /** 답이 없을 때 다시 묻는 간격(ms). */
  retryMs?: number;
  requestTimeoutMs?: number;
}

export class NekoLiveStream implements LiveStream {
  private readonly doFetch: typeof globalThis.fetch;
  private readonly fs: (ep: ComputerEndpoint) => Pick<ComputerFs, 'exec'>;

  constructor(private readonly o: NekoLiveStreamOptions = {}) {
    this.doFetch = o.fetch ?? computerFetch;
    this.fs = o.fs ?? ((ep) => new KernelFs({ baseUrl: `http://${ep.host}:${ep.apiPort}` }));
  }

  async start(ep: ComputerEndpoint): Promise<LiveConnection> {
    const credentials = credentialsOf(ep);
    const r = await this.fs(ep).exec('supervisorctl', ['start', 'neko']);
    if (r.exitCode !== 0 && !/already started/.test(r.stdout + r.stderr)) throw new Error('neko 를 켜지 못했다');
    const deadline = Date.now() + (this.o.readyTimeoutMs ?? 15_000);
    for (;;) {
      const token = await this.login(ep, credentials).catch(() => null);
      if (token) {
        await this.call(ep, 'POST', '/api/logout', token).catch(() => {});
        return { host: ep.host, port: NEKO_PORT, credentials: { admin: credentials.adminPassword, user: credentials.userPassword } };
      }
      if (Date.now() >= deadline) throw new Error('neko 가 시간 안에 뜨지 않았다');
      await new Promise((r) => setTimeout(r, this.o.retryMs ?? 100));
    }
  }

  async stop(ep: ComputerEndpoint): Promise<void> {
    // 세션을 먼저 끊으면 영상이 바로 멎는다. 끊지 못해도 끄는 것이 보장이다.
    await this.disconnectAll(ep).catch(() => {});
    const fs = this.fs(ep);
    await fs.exec('supervisorctl', ['stop', 'neko']);
    const status = await fs.exec('supervisorctl', ['status', 'neko']);
    if (!/\b(STOPPED|EXITED)\b/.test(status.stdout)) throw new Error('neko 가 꺼진 것을 확인하지 못했다');
  }

  private async disconnectAll(ep: ComputerEndpoint): Promise<void> {
    const token = await this.login(ep, credentialsOf(ep));
    const sessions = (await (await this.call(ep, 'GET', '/api/sessions', token)).json()) as Array<{ id: string }>;
    await Promise.all(sessions.map((s) => this.call(ep, 'POST', `/api/sessions/${encodeURIComponent(s.id)}/disconnect`, token).catch(() => {})));
  }

  private async login(ep: ComputerEndpoint, c: NekoCredentials): Promise<string> {
    const res = await this.call(ep, 'POST', '/api/login', undefined, { username: 'worker', password: c.adminPassword });
    const { token } = (await res.json()) as { token?: string };
    if (!token) throw new Error('neko 로그인에 토큰이 없다');
    return token;
  }

  private async call(ep: ComputerEndpoint, method: string, path: string, token?: string, body?: unknown): Promise<Response> {
    const res = await this.doFetch(`http://${ep.host}:${NEKO_PORT}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(this.o.requestTimeoutMs ?? 3_000),
    });
    if (!res.ok) throw new Error(`neko ${path}: HTTP ${res.status}`);
    return res;
  }
}

function credentialsOf(ep: ComputerEndpoint): NekoCredentials {
  if (!ep.neko) throw new Error('이 컴퓨터에는 원격 화면이 없다');
  return ep.neko;
}
