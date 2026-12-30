import { WebSocket } from 'ws';

export interface Frame {
  id?: number;
  type: string;
  ts: string;
  payload: Record<string, unknown>;
}

/** 시험용 WebSocket 클라이언트. 받은 틀을 쌓고, 조건에 맞는 틀이 올 때까지 사건으로 기다린다(고정 대기 없음). */
export class TestWs {
  readonly frames: Frame[] = [];
  closed: { code: number; reason: string } | null = null;
  private waiters: Array<() => void> = [];
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      this.frames.push(JSON.parse(d.toString()) as Frame);
      this.wake();
    });
    ws.on('close', (code, reason) => {
      this.closed = { code, reason: reason.toString() };
      this.wake();
    });
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  static connect(url: string, accessToken: string, headers: Record<string, string> = {}): Promise<TestWs> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { ...headers, authorization: `Bearer ${accessToken}` } });
      const c = new TestWs(ws);
      ws.once('open', () => resolve(c));
      ws.once('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (d) => (body += d));
        res.on('end', () => reject(Object.assign(new Error(`HTTP ${res.statusCode} ${body}`), { status: res.statusCode })));
      });
      ws.once('error', reject);
    });
  }

  /** 조건이 참이 될 때까지(틀·닫힘이 올 때마다 다시 본다) 기다린다. */
  async until<T>(check: () => T | undefined | false): Promise<T> {
    for (;;) {
      const v = check();
      if (v) return v;
      if (this.closed) throw new Error(`연결이 닫혔다: ${this.closed.code}`);
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }

  waitForFrame(type: string, from = 0): Promise<Frame> {
    return this.until(() => this.frames.slice(from).find((f) => f.type === type));
  }

  /** 번호가 있는 이벤트가 `n` 개 올 때까지 기다려 번호 목록을 돌려준다. */
  async waitForEvents(n: number): Promise<number[]> {
    return this.until(() => {
      const ids = this.frames.filter((f) => f.id !== undefined).map((f) => f.id!);
      return ids.length >= n ? ids : undefined;
    });
  }

  waitClosed(): Promise<{ code: number; reason: string }> {
    return this.until(() => this.closed ?? undefined).catch(() => this.closed!);
  }

  send(type: string, payload: Record<string, unknown>) {
    this.ws.send(JSON.stringify({ type, payload }));
  }

  close() {
    this.ws.close();
    return new Promise<void>((r) => (this.ws.readyState === this.ws.CLOSED ? r() : this.ws.once('close', () => r())));
  }
}
