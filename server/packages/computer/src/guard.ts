// 모든 요청을 보내기 전에 멈춰 보는 CDP 연결(명세 §9). Playwright 의 `route` 는 리다이렉트의 다음 요청과
// 새 탭의 첫 요청을 놓칠 수 있어, 새 대상(탭·프레임·worker)을 멈춰 세운 채 `Fetch` 를 켜는 연결을 따로 둔다.
import { lookup } from 'node:dns/promises';
import { ComputerGoneError } from './launcher.js';
import { isLocalName, isLoopbackAddress } from './site.js';

export interface GuardOptions {
  /** 컨테이너 자신의 다른 이름·주소(launcher 가 알려 준 호스트). loopback 은 늘 막는다. */
  ownHosts?: string[];
  /** 시험의 로컬 고정 사이트만 통과시킨다. */
  allow?: (url: string) => boolean;
  /** 컨테이너 자신 말고도 더 막을 곳. MCP 연결 작업은 사설·내부 주소를 모두 막는다(명세 23 §7). */
  deny?: (url: string) => Promise<boolean>;
  /**
   * 참을 돌려주면 그 요청은 밖으로 내보내지 않고 204 로 답한다(명세 23 §6). 막기보다 먼저 본다.
   * 204 라 화면은 그대로 남고, 그 주소는 방문 기록에 들지 않는다. `document` 는 화면 이동인가.
   */
  capture?: (url: string, document: boolean) => boolean;
}

/** 로그인 상태를 넣으려고 여는 빈 문서. 밖으로 나가지 않는다. */
export const STATE_PAGE_PATH = '/__pickle_state';

const bare = (host: string): string => host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/** 컨테이너 자신으로 가는 주소인지 말하는 판정. 이름은 worker 가 풀어 본다. */
export function localTargets(o: GuardOptions): (url: string) => Promise<boolean> {
  const own = new Set((o.ownHosts ?? []).map(bare));
  const addresses = async (host: string): Promise<string[]> =>
    lookup(host, { all: true }).then(
      (r) => r.map((a) => a.address),
      () => [],
    );
  const ownAddresses = Promise.all([...own].map(addresses)).then((r) => new Set(r.flat()));
  return async (url) => {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return false;
    }
    if (!/^(https?|wss?):$/.test(u.protocol) || o.allow?.(url)) return false;
    const host = bare(u.hostname);
    if (own.has(host) || isLocalName(host) || isLoopbackAddress(host)) return true;
    const mine = await ownAddresses;
    if (mine.has(host) || (await addresses(host)).some((a) => isLoopbackAddress(a) || mine.has(a))) return true;
    return (await o.deny?.(url)) ?? false;
  };
}

interface PausedRequest {
  requestId: string;
  request: { url: string };
  resourceType: string;
  frameId: string;
}

interface Attached {
  sessionId: string;
  targetInfo: { type: string; targetId: string };
}

interface CdpMessage {
  id?: number;
  method?: string;
  params?: unknown;
  error?: { message: string };
  sessionId?: string;
}

/**
 * worker(Web·Shared·Service) 안의 WebSocket 은 `Fetch` 도 Playwright 의 `routeWebSocket` 도 지나지 않는다. worker 가 돌기 전에
 * 평문(`ws:`)을 막는다: 컨테이너 안의 서비스(neko·CDP·컴퓨터 API)는 모두 평문이라 `wss:` 로는 말이 닿지 않고,
 * 이름을 loopback 으로 돌려도 빠져나가지 못한다. `https` 화면은 loopback 밖에는 원래 평문으로 붙지 못한다.
 */
const WORKER_WEBSOCKET_GUARD = `(() => {
  const Native = self.WebSocket;
  if (!Native) return;
  class GuardedWebSocket extends Native {
    constructor(url, protocols) {
      const text = String(url);
      const target = new URL(text, self.location.href);
      if (target.protocol !== 'wss:' && target.protocol !== 'https:') throw new DOMException('blocked', 'SecurityError');
      super(text, protocols);
    }
  }
  Object.defineProperty(Native.prototype, 'constructor', { value: GuardedWebSocket });
  Object.defineProperty(self, 'WebSocket', { value: GuardedWebSocket, writable: false, configurable: false });
})()`;

/** MCP 연결 작업의 worker 안에서는 WebSocket 을 아예 쓰지 못한다: 사설 주소를 여기서는 풀어 볼 수 없다. */
const WORKER_WEBSOCKET_SEAL = `(() => {
  if (!self.WebSocket) return;
  const Sealed = function () { throw new DOMException('blocked', 'SecurityError'); };
  Object.defineProperty(self, 'WebSocket', { value: Sealed, writable: false, configurable: false });
})()`;

export interface GuardStats {
  /** 멈춰 세우고 아직 풀지 않은 요청. */
  paused: Array<{ type: string; ms: number }>;
  /** 답이 오지 않은 CDP 명령. */
  unanswered: Array<{ method: string; ms: number }>;
  /** 최근 CDP 오류. 주소는 지운다. */
  errors: string[];
}

export interface Guard {
  stats(): GuardStats;
  close(): void;
}

/** 로그에 남길 오류 글: 주소를 지우고 짧게. */
export const withoutUrls = (message: string): string => message.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>').slice(0, 100);

export async function startGuard(o: {
  cdpUrl: string;
  /** 주소로 새로 잇는 연결이라 붙은 뒤에 다시 확인한다. */
  mine: () => Promise<boolean>;
  blocked: (url: string) => Promise<boolean>;
  capture?: GuardOptions['capture'];
  /** worker 안의 WebSocket 을 모두 막는다. */
  sealWorkerSockets?: boolean;
  /** 최상위 문서 요청(리다이렉트 포함)을 보내기 직전. 끝난 뒤에 보낸다. */
  beforeNavigate: (url: string) => Promise<void>;
  timeoutMs: number;
}): Promise<Guard> {
  const version = (await (await fetch(new URL('/json/version', o.cdpUrl), { signal: AbortSignal.timeout(o.timeoutMs) })).json()) as { webSocketDebuggerUrl: string };
  // 컨테이너 앞의 중계가 자기 주소를 적어 주지 않을 수 있어, 경로만 쓰고 붙던 곳으로 붙는다.
  const wsUrl = new URL(version.webSocketDebuggerUrl);
  wsUrl.host = new URL(o.cdpUrl).host;
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new Error('CDP 에 붙지 못했다')), { once: true });
  });
  if (!(await o.mine())) {
    ws.close();
    throw new ComputerGoneError();
  }

  let nextId = 0;
  const pending = new Map<number, { method: string; at: number; done: (m: CdpMessage) => void }>();
  const errors: string[] = [];
  const holding = new Map<string, { type: string; at: number }>();
  const failed = (method: string, message: string): void => {
    errors.push(`${method}: ${withoutUrls(message)}`);
    if (errors.length > 10) errors.shift();
  };
  const send = (method: string, params: object = {}, sessionId?: string): Promise<CdpMessage> =>
    new Promise((resolve) => {
      const id = ++nextId;
      if (ws.readyState !== WebSocket.OPEN) return resolve({ error: { message: 'closed' } });
      pending.set(id, { method, at: Date.now(), done: resolve });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  ws.addEventListener('close', () => {
    for (const { done } of pending.values()) done({ error: { message: 'closed' } });
    pending.clear();
  });

  /** sessionId → 그 대상이 탭이면 맨 위 프레임 id(= targetId). */
  const pages = new Map<string, string>();
  const autoAttach = { autoAttach: true, waitForDebuggerOnStart: true, flatten: true };

  const paused = async (p: PausedRequest, sessionId: string): Promise<void> => {
    const { url } = p.request;
    const key = `${sessionId}:${p.requestId}`;
    holding.set(key, { type: p.resourceType, at: Date.now() });
    const proceed = (): Promise<CdpMessage> => send('Fetch.continueRequest', { requestId: p.requestId }, sessionId);
    try {
      if (o.capture?.(url, p.resourceType === 'Document')) return void (await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 204 }, sessionId));
      if (await o.blocked(url)) return void (await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'BlockedByClient' }, sessionId));
      if (new URL(url).pathname === STATE_PAGE_PATH) {
        return void (await send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'text/html' }], body: '' }, sessionId));
      }
      if (p.resourceType === 'Document' && pages.get(sessionId) === p.frameId) await o.beforeNavigate(url).catch(() => {});
      await proceed();
    } catch (e) {
      failed('paused', e instanceof Error ? e.message : String(e));
      await send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'Failed' }, sessionId);
    } finally {
      holding.delete(key);
    }
  };

  const attached = async ({ sessionId, targetInfo: info }: Attached): Promise<void> => {
    if (info.type === 'page') pages.set(sessionId, info.targetId);
    await Promise.all([send('Fetch.enable', { patterns: [{ urlPattern: '*' }] }, sessionId), send('Target.setAutoAttach', autoAttach, sessionId)]);
    // 멈춰 있는 worker 는 답을 풀린 뒤에 줄 수 있어, 보내는 순서만 지키고 함께 기다린다.
    await Promise.all([
      ...(info.type.endsWith('worker') ? [send('Runtime.evaluate', { expression: o.sealWorkerSockets ? WORKER_WEBSOCKET_SEAL : WORKER_WEBSOCKET_GUARD }, sessionId)] : []),
      send('Runtime.runIfWaitingForDebugger', {}, sessionId),
    ]);
  };

  const starting: Array<Promise<void>> = [];
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(String(e.data)) as CdpMessage;
    if (m.id !== undefined) {
      const sent = pending.get(m.id);
      if (sent && m.error) failed(sent.method, m.error.message);
      sent?.done(m);
      pending.delete(m.id);
    } else if (m.method === 'Target.attachedToTarget') {
      starting.push(attached(m.params as Attached));
    } else if (m.method === 'Fetch.requestPaused') {
      void paused(m.params as PausedRequest, m.sessionId!);
    }
  });

  const set = await send('Target.setAutoAttach', autoAttach);
  if (set.error) throw new Error(`요청을 지켜볼 수 없다: ${set.error.message}`);
  await Promise.all(starting);
  return {
    stats: () => ({
      paused: [...holding.values()].map((h) => ({ type: h.type, ms: Date.now() - h.at })),
      unanswered: [...pending.values()].map((c) => ({ method: c.method, ms: Date.now() - c.at })),
      errors: [...errors],
    }),
    close: () => ws.close(),
  };
}
