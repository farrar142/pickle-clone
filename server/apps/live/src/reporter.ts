// 조작을 묶어 api 에 알린다(명세 §6 「마감 늘리기」). 세션 하나에 하나.
import type { LiveActivityRequest, LiveDeadline, LiveInternalApi } from '@pickle/protocol';

const RETRY_MS = 2000;

export class ActivityReporter {
  private lastInput = 0;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = 0;
  private sending: Promise<void> | null = null;
  private retrying = false;
  private lastSent = -Infinity;
  private until: number;
  private capped: boolean;
  private closed = false;
  private disposed = false;

  constructor(
    private readonly o: {
      api: Pick<LiveInternalApi, 'activity'>;
      session: Pick<LiveActivityRequest, 'requestId' | 'session'>;
      windowMs: number;
      deadline: LiveDeadline;
      onDeadline(d: LiveDeadline): void;
      /** 0행 답. 세션을 끊는다. */
      onGone(): void;
    },
  ) {
    this.until = Date.now() + o.deadline.remainingMs;
    this.capped = o.deadline.capped;
  }

  input(): void {
    if (this.capped || this.closed) return;
    this.lastInput = Date.now();
    this.pending = true;
    this.schedule();
  }

  /** 남은 묶음을 지금 한 번 보낸다. 실패하면 2초 간격으로 다시 보낸다. */
  async flush(): Promise<void> {
    await this.sending;
    if (this.pending && !this.disposed) await this.send();
  }

  /** 세션이 끝났다: 남은 것은 보내지고(실패하면 마감까지 다시), 새 조작은 받지 않는다. */
  close(): Promise<void> {
    this.closed = true;
    return this.flush();
  }

  /** 남은 것을 버린다(답이 확정됐거나 0행). */
  dispose(): void {
    this.disposed = true;
    this.pending = false;
    this.clear();
  }

  private clear(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private at(time: number): void {
    if (this.timer && this.timerAt <= time) return;
    this.clear();
    this.timerAt = time;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.retrying = false;
      void this.send();
    }, Math.max(0, time - Date.now()));
  }

  private schedule(): void {
    if (this.sending || this.retrying || !this.pending) return;
    const now = Date.now();
    const { windowMs } = this.o;
    if (this.until - now >= 2 * windowMs) {
      if (!this.timer) this.at(now + windowMs);
      return;
    }
    // 마감 직전: 기다리지 않는다. 다만 창의 1/6 보다 잦지 않게.
    const earliest = this.lastSent + windowMs / 6;
    if (now >= earliest) void this.send();
    else this.at(earliest);
  }

  private send(): Promise<void> {
    if (this.sending || !this.pending || this.disposed) return this.sending ?? Promise.resolve();
    this.clear();
    this.retrying = false;
    this.pending = false;
    this.lastSent = Date.now();
    this.sending = this.post().finally(() => {
      this.sending = null;
      if (!this.retrying) this.schedule();
    });
    return this.sending;
  }

  private async post(): Promise<void> {
    try {
      const d = await this.o.api.activity({ ...this.o.session, idleMs: Date.now() - this.lastInput });
      if (this.disposed) return;
      if (!d) {
        this.dispose();
        this.o.onGone();
        return;
      }
      this.until = Date.now() + d.remainingMs;
      this.capped = d.capped;
      if (d.capped) this.pending = false;
      this.o.onDeadline(d);
    } catch {
      if (this.disposed) return;
      // 닫힌 세션의 묶음은 마감이 지나면 더 보낼 것이 없다.
      if (this.closed && Date.now() >= this.until) return;
      this.pending = true;
      this.retrying = true;
      this.at(Date.now() + RETRY_MS);
    }
  }
}
