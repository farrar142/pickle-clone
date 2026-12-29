import { computerFetch } from './computerFetch.js';
import { TASK_ID_PATTERN } from './paths.js';

/** 작업 컴퓨터에 닿는 곳(launcher 가 알려 준다). 같은 작업 네트워크 안의 주소다. */
export interface ComputerEndpoint {
  /** 컨테이너 id. 주소는 컴퓨터를 지우면 다른 컴퓨터가 이어받으므로, 붙는 쪽이 이것으로 확인한다. */
  id?: string;
  host: string;
  cdpPort: number;
  apiPort: number;
  /** 원격 화면 서버(neko)의 자격. launcher 가 컨테이너마다 새로 만들고 worker 에게만 준다. */
  neko?: NekoCredentials;
  /** 컨테이너 최대 나이가 다하는 때(ISO 8601). */
  expiresAt?: string;
}

export interface NekoCredentials {
  adminPassword: string;
  userPassword: string;
}

export interface ListedContainer {
  taskId: string;
  id: string;
  state: string;
  /** ISO 8601 */
  createdAt: string;
}

export interface ListedNetwork {
  taskId: string;
  id: string;
  name: string;
}

export interface LauncherListing {
  containers: ListedContainer[];
  networks: ListedNetwork[];
}

/**
 * 그 컨테이너가 아직 돌고 있으면 참: 도는 동안에는 주소가 바뀌지 않는다. 지웠거나 launcher 가 답하지 않으면 거짓.
 */
export const stillThere = (launcher: Pick<Launcher, 'list'>, id: string): Promise<boolean> =>
  launcher.list().then(
    (l) => l.containers.some((c) => c.id === id && c.state === 'running'),
    () => false,
  );

/** 붙으려는 컴퓨터가 이미 없다. */
export class ComputerGoneError extends Error {
  constructor() {
    super('붙으려던 컴퓨터가 이미 내려갔다');
    this.name = 'ComputerGoneError';
  }
}

/** 요청마다 `mine` 을 확인하고 보내는 `fetch`. 거짓이면 아무것도 보내지 않는다. */
export const whileMine =
  (mine: () => Promise<boolean>, base: typeof globalThis.fetch = computerFetch): typeof globalThis.fetch =>
  async (input, init) => {
    if (!(await mine())) throw new ComputerGoneError();
    return base(input, init);
  };

/** launcher 에 거는 호출 넷(명세 §9). 입력은 id 뿐이다. */
export interface Launcher {
  create(taskId: string, userId: string): Promise<ComputerEndpoint>;
  delete(taskId: string): Promise<void>;
  list(): Promise<LauncherListing>;
  /** 사용자 `/workspace` 볼륨(`pickle-ws-{userId}`)을 만든다. 이미 있으면 그대로 둔다. */
  ensureVolume(userId: string): Promise<void>;
  /** 계정 삭제 때 그 볼륨을 지운다. 없으면 그대로 성공이다. */
  removeVolume(userId: string): Promise<void>;
}

/** 넘기는 동안 live 를 작업 네트워크에 붙이고 CPU 를 올린다(넷째 조각 명세 §4). 여러 번 불러도 같다. */
export interface ComputerHost {
  attachLive(taskId: string): Promise<void>;
  detachLive(taskId: string): Promise<void>;
}

/** launcher 의 live 경로(`POST` 붙이기·`DELETE` 떼기). 답은 204. */
export const liveAttachPath = (taskId: string): string => `/computers/${taskId}/live`;

export const USER_ID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const isTaskId = (v: unknown): v is string => typeof v === 'string' && TASK_ID_PATTERN.test(v);
export const isUserId = (v: unknown): v is string => typeof v === 'string' && USER_ID_PATTERN.test(v);

/** launcher 가 거절하거나 실패했다. `busy` 면 칸이 다 찼다(나중에 다시). */
export class LauncherError extends Error {
  constructor(
    readonly code: 'busy' | 'bad_request' | 'docker' | 'unreachable',
    message: string,
  ) {
    super(message);
    this.name = 'LauncherError';
  }
}

export interface HttpLauncherOptions {
  /** 예: `http://launcher:8090` */
  baseUrl: string;
  fetch?: typeof globalThis.fetch;
  /** 요청 하나의 제한(ms). 컨테이너를 띄우는 `create` 는 더 길게 본다. */
  timeoutMs?: number;
}

/** worker 쪽 launcher 클라이언트. */
export class HttpLauncher implements Launcher, ComputerHost {
  private readonly base: string;
  private readonly doFetch: typeof globalThis.fetch;
  private readonly timeoutMs: number;

  constructor(o: HttpLauncherOptions) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.doFetch = o.fetch ?? globalThis.fetch;
    this.timeoutMs = o.timeoutMs ?? 60_000;
  }

  create(taskId: string, userId: string): Promise<ComputerEndpoint> {
    return this.call<ComputerEndpoint>('POST', '/v1/create', { taskId, userId });
  }

  async delete(taskId: string): Promise<void> {
    await this.call('POST', '/v1/delete', { taskId });
  }

  list(): Promise<LauncherListing> {
    return this.call<LauncherListing>('GET', '/v1/list');
  }

  async ensureVolume(userId: string): Promise<void> {
    await this.call('POST', '/v1/volumes/ensure', { userId });
  }

  async removeVolume(userId: string): Promise<void> {
    await this.call('POST', '/v1/volumes/delete', { userId });
  }

  async attachLive(taskId: string): Promise<void> {
    await this.call('POST', liveAttachPath(taskId));
  }

  async detachLive(taskId: string): Promise<void> {
    await this.call('DELETE', liveAttachPath(taskId));
  }

  private async call<T>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(`${this.base}${path}`, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new LauncherError('unreachable', `launcher 에 닿지 못했다: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 300);
      let code: LauncherError['code'] = res.status === 429 ? 'busy' : res.status === 400 ? 'bad_request' : 'docker';
      try {
        const j = JSON.parse(text) as { error?: { code?: string; message?: string } };
        if (j.error?.message) msg = j.error.message;
        if (j.error?.code === 'busy') code = 'busy';
      } catch {
        // 본문이 JSON 이 아니면 그대로 쓴다.
      }
      throw new LauncherError(code, `launcher ${method} ${path} → ${res.status}: ${msg}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}

export interface WaitReadyOptions {
  timeoutMs?: number;
  intervalMs?: number;
  fetch?: typeof globalThis.fetch;
}

/**
 * 컴퓨터가 뜰 때까지 CDP(`/json/version`)와 `/fs` API 가 답하길 기다린다. 컨테이너가 방금 시작돼서 한동안은 연결이 거절된다 —
 * 짧은 간격으로 다시 두드린다(제한 시간까지).
 */
export async function waitForComputer(ep: ComputerEndpoint, o: WaitReadyOptions = {}): Promise<void> {
  const doFetch = o.fetch ?? computerFetch;
  const deadline = Date.now() + (o.timeoutMs ?? 60_000);
  const interval = o.intervalMs ?? 250;
  const targets = [`http://${ep.host}:${ep.cdpPort}/json/version`, `http://${ep.host}:${ep.apiPort}/fs/list_files?path=%2F`];
  let last: string;
  for (const url of targets) {
    for (;;) {
      try {
        const res = await doFetch(url, { signal: AbortSignal.timeout(2_000) });
        await res.arrayBuffer();
        if (res.ok) break;
        last = `HTTP ${res.status}`;
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      }
      if (Date.now() >= deadline) throw new LauncherError('unreachable', `컴퓨터가 제때 준비되지 않았다(${url.replace(/\?.*/, '')}): ${last}`);
      await new Promise((r) => setTimeout(r, interval));
    }
  }
}
