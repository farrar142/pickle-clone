// 세션: 화면 페이지의 연결 하나 ↔ 컨테이너의 신호 연결 하나. 요청마다 하나만 살고 나중에 연 것이 이긴다.
import type { LiveInternalApi, LiveSessionResponse } from '@pickle/protocol';
import { InputGate, parsePageMessage } from './filter.js';
import type { PageMessage, ServerMessage } from './page/wire.js';
import { ActivityReporter } from './reporter.js';
import type { LiveSignaling, SignalingSession } from './signaling.js';
import type { LiveStore } from './store.js';

export interface PageSocket {
  send(m: ServerMessage): void;
  close(): void;
}

export interface HubOptions {
  api: LiveInternalApi;
  signaling: LiveSignaling;
  store: LiveStore;
  /** 사건 이름과 요청 id 만 남긴다. */
  log?: (line: string) => void;
  authTimeoutMs?: number;
  leaseCheckMs?: number;
  /** `lease` 를 확인하지 못한 채 이만큼 지나면 끊는다. */
  leaseGraceMs?: number;
}

/** `gone`: 서버가 끝냈다. `replaced`: 다른 기기. `dropped`: 연결만 끊겼다(다시 붙으면 된다). */
type EndReason = 'gone' | 'replaced' | 'dropped';

const HOSTNAME = /^(\[[0-9a-f:.]+\]|[a-z0-9_-]+(\.[a-z0-9_-]+)*\.?)(:\d{1,5})?$/i;

class Session {
  private readonly gate = new InputGate();
  private readonly reporter: ActivityReporter;
  private signaling: SignalingSession | null = null;
  private connecting: Promise<void> = Promise.resolve();
  private host = '';
  private unwatch: (() => void) | null = null;
  private lease: ReturnType<typeof setInterval> | null = null;
  private leaseSeen = Date.now();
  private closing: Promise<void> | null = null;

  constructor(
    private readonly hub: Hub,
    private readonly page: PageSocket,
    readonly requestId: string,
    readonly number: number,
    private readonly opened: LiveSessionResponse,
  ) {
    this.reporter = new ActivityReporter({
      api: hub.o.api,
      session: { requestId, session: number },
      windowMs: opened.reportEveryMs,
      deadline: opened,
      extension: opened.extension,
      onDeadline: (d) => {
        if (!this.closing) page.send({ t: 'deadline', remainingMs: d.remainingMs, capped: d.capped });
      },
      onGone: () => void hub.gone(this),
    });
  }

  start(after: Promise<void>): Promise<void> {
    this.connecting = this.connect(after).catch(() => {
      this.hub.log('connect failed', this.requestId);
      void this.end('dropped');
    });
    return this.connecting;
  }

  private async connect(after: Promise<void>): Promise<void> {
    await after;
    if (this.closing) return;
    const { store } = this.hub.o;
    if (!(await store.hasLease(this.requestId))) return void this.end('gone');
    this.leaseSeen = Date.now();
    this.lease = setInterval(() => void this.checkLease(), this.hub.o.leaseCheckMs ?? 1000);
    const { remainingMs, capped, ice } = this.opened;
    this.page.send({ t: 'ready', ice, remainingMs, capped });
    const unwatch = await store.watchHost(this.requestId, (host) => this.setHost(host));
    if (this.closing) return unwatch();
    this.unwatch = unwatch;
    const signaling = await this.hub.o.signaling.connect(this.opened.connection, {
      offer: (sdp) => !this.closing && this.page.send({ t: 'offer', sdp }),
      candidate: (candidate) => !this.closing && this.page.send({ t: 'candidate', candidate }),
      closed: () => void this.end('dropped'),
    });
    if (this.closing) return signaling.close();
    this.signaling = signaling;
  }

  private async checkLease(): Promise<void> {
    try {
      if (await this.hub.o.store.hasLease(this.requestId)) this.leaseSeen = Date.now();
      else await this.end('gone');
    } catch {
      if (Date.now() - this.leaseSeen >= (this.hub.o.leaseGraceMs ?? 10_000)) await this.end('gone');
    }
  }

  private setHost(value: string): void {
    if (this.closing) return;
    this.host = HOSTNAME.test(value) ? value : '';
    if (!this.host) this.release();
    this.page.send({ t: 'host', host: this.host });
  }

  private release(): void {
    for (const m of this.gate.release()) this.signaling?.input(m);
  }

  message(m: PageMessage): void {
    if (this.closing || !this.signaling) return;
    if (m.t === 'answer') this.signaling.answer(m.sdp);
    else if (m.t === 'candidate') this.signaling.candidate(m.candidate);
    else if (m.t !== 'auth' && m.t !== 'ping' && !this.opened.viewOnly) {
      // 어느 화면인지 모르면 보내지 않는다.
      if (!this.host) return;
      const { send, activity } = this.gate.pass(m);
      if (send) this.signaling.input(m);
      if (activity) this.reporter.input();
    }
  }

  flush(): Promise<void> {
    return this.reporter.flush();
  }

  /** 누른 것을 떼고 양쪽을 끊는다. 여러 번 불러도 한 번이다. */
  end(reason: EndReason): Promise<void> {
    if (this.closing) return this.closing;
    this.release();
    if (this.lease) clearInterval(this.lease);
    this.unwatch?.();
    if (reason === 'gone') this.reporter.dispose();
    else void this.reporter.close();
    if (reason !== 'dropped') this.page.send({ t: 'closed', reason: reason === 'replaced' ? 'replaced' : 'closed' });
    const signaling = this.signaling;
    this.signaling = null;
    this.closing = signaling ? signaling.close() : this.connecting;
    const current = this.hub.forget(this);
    // 보던 사람이 없어졌다.
    if (current && reason === 'dropped' && this.opened.viewOnly) void this.hub.left(this.requestId);
    this.page.close();
    this.hub.log(`session ${reason}`, this.requestId);
    return this.closing;
  }
}

export class Hub {
  private readonly sessions = new Map<string, Session>();
  private readonly opening = new Set<Promise<unknown>>();
  /** 여는 중에 온 `live:kill`. */
  private readonly killed = new Set<string>();

  constructor(readonly o: HubOptions) {}

  async start(): Promise<void> {
    await this.o.store.onKill((requestId) => {
      if (this.opening.size) this.killed.add(requestId);
      void this.sessions.get(requestId)?.end('gone');
    });
  }

  log(event: string, requestId?: string): void {
    this.o.log?.(requestId ? `${event} ${requestId}` : event);
  }

  accept(page: PageSocket): { message(raw: string): void; closed(): void } {
    let session: Session | null = null;
    let authed = false;
    let gone = false;
    const timeout = setTimeout(() => page.close(), this.o.authTimeoutMs ?? 5000);
    return {
      message: (raw) => {
        const m = parsePageMessage(raw);
        if (!m) return;
        if (m.t !== 'auth') return session?.message(m);
        if (authed) return;
        authed = true;
        clearTimeout(timeout);
        void this.open(page, m.token, () => gone).then((s) => (session = s));
      },
      closed: () => {
        gone = true;
        clearTimeout(timeout);
        void session?.end('dropped');
      },
    };
  }

  private async open(page: PageSocket, token: string, gone: () => boolean): Promise<Session | null> {
    // 새 세션이 열리면 api 가 앞 번호를 버리므로, 남은 조작을 먼저 보낸다.
    await Promise.all([...this.sessions.values()].map((s) => s.flush()));
    const request = this.o.api.openSession({ token });
    this.opening.add(request);
    let opened: LiveSessionResponse | null;
    try {
      opened = await request;
    } catch {
      this.log('open failed');
      page.close();
      return null;
    } finally {
      this.opening.delete(request);
    }
    const killed = opened !== null && this.killed.has(opened.requestId);
    if (!this.opening.size) this.killed.clear();
    if (!opened || killed) {
      page.send({ t: 'closed', reason: 'closed' });
      page.close();
      return null;
    }
    if (gone()) {
      // api 는 이 세션을 보는 중으로 알렸다.
      if (opened.viewOnly) void this.left(opened.requestId);
      return null;
    }
    const before = this.sessions.get(opened.requestId);
    if (before && before.number > opened.session) {
      page.send({ t: 'closed', reason: 'replaced' });
      page.close();
      return null;
    }
    const session = new Session(this, page, opened.requestId, opened.session, opened);
    // 먼저 자리를 바꾸고(그 사이의 kill·다음 세션이 새것을 보게), 앞 neko 세션이 끊긴 뒤에 붙는다.
    const ended = before?.end('replaced') ?? Promise.resolve();
    this.sessions.set(opened.requestId, session);
    this.log(`session open ${opened.session}`, opened.requestId);
    await session.start(ended);
    if (gone()) await session.end('dropped');
    return session;
  }

  /** 0행 답. 새 세션이 열리는 중이면 그것이 `replaced` 로 끝내게 둔 뒤에 끊는다. */
  async gone(session: Session): Promise<void> {
    await Promise.allSettled([...this.opening]);
    // `open` 이 이어지는 마이크로태스크가 먼저 돈다.
    await new Promise((resolve) => setImmediate(resolve));
    await session.end('gone');
  }

  /** 보는 사람이 없으면 알린다. 여는 중인 연결이 있으면 그 결과를 보고 정한다. */
  async left(requestId: string): Promise<void> {
    if (this.opening.size) {
      await Promise.allSettled([...this.opening]);
      await new Promise((resolve) => setImmediate(resolve));
    }
    if (this.sessions.has(requestId)) return;
    await this.o.api.left({ requestId }).catch(() => this.log('left not sent', requestId));
  }

  forget(session: Session): boolean {
    if (this.sessions.get(session.requestId) !== session) return false;
    this.sessions.delete(session.requestId);
    return true;
  }

  async close(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((s) => s.end('dropped')));
  }
}
