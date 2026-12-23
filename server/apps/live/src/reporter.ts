// 조작을 묶어 api 에 알린다(명세 §6 「마감 늘리기」). 세션 하나에 하나.
import type { LiveActivityRequest, LiveDeadline, LiveInternalApi } from '@pickle/protocol';

const RETRY_MS = 2000;
/** 미리 보이는 값을 실제 마감보다 이만큼 짧게 둔다(폰까지 가는 시간). */
const EARLY_MARGIN_MS = 5000;

export class ActivityReporter {
  private lastInput = 0;
  private pending = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerAt = 0;
  private sending: Promise<void> | null = null;
  private retrying = false;
  private lastSent = -Infinity;
  private until: number;
  /** 화면에 마지막으로 알린 마감. */
  private shownUntil: number;
  private readonly capUntil: number;
  private capped: boolean;
  private closed = false;
  private disposed = false;

  constructor(
    private readonly o: {
      api: Pick<LiveInternalApi, 'activity'>;
      session: Pick<LiveActivityRequest, 'requestId' | 'session'>;
      windowMs: number;
      deadline: LiveDeadline;
      /** 없으면 미리 늘려 보이지 않는다. */
      extension?: { driveMs: number; capInMs: number } | undefined;
      onDeadline(d: LiveDeadline): void;
      /** 0행 답. 세션을 끊는다. */
      onGone(): void;
    },
  ) {
    this.until = Date.now() + o.deadline.remainingMs;
    this.capped = o.deadline.capped;
    this.shownUntil = this.until;
    this.capUntil = Date.now() + (o.extension?.capInMs ?? 0);
  }

  input(): void {
    if (this.capped || this.closed) return;
    this.lastInput = Date.now();
    this.pending = true;
    this.schedule();
    this.foresee();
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

  /** 이번 조작을 api 가 받으면 될 마감. 실제보다 길지 않게 잡는다. */
  private estimate(): LiveDeadline | null {
    const { extension } = this.o;
    if (!extension) return null;
    const driven = this.lastInput + extension.driveMs;
    const remainingMs = Math.min(driven, this.capUntil) - EARLY_MARGIN_MS - Date.now();
    return { remainingMs, capped: driven >= this.capUntil };
  }

  /** 묶음이 나가기 전에 표시부터 늘린다. 1초 넘게 늘 때만, 알리기가 실패하는 동안은 하지 않는다. */
  private foresee(): void {
    if (this.retrying) return;
    const next = this.estimate();
    if (next && Date.now() + next.remainingMs > this.shownUntil + 1000) this.show(next);
  }

  private show(d: LiveDeadline): void {
    this.shownUntil = Date.now() + d.remainingMs;
    this.o.onDeadline(d);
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
      // 답을 기다리는 사이의 조작이 있으면 그만큼은 다시 미리 보인다.
      const next = this.pending ? this.estimate() : null;
      this.show(next && next.remainingMs > d.remainingMs ? next : d);
    } catch {
      if (this.disposed) return;
      // 닫힌 세션의 묶음은 마감이 지나면 더 보낼 것이 없다.
      if (this.closed && Date.now() >= this.until) return;
      this.pending = true;
      this.retrying = true;
      // 알리지 못했다: 미리 늘려 보인 것을 서버가 확인한 값으로 되돌린다.
      if (this.shownUntil > this.until) this.show({ remainingMs: Math.max(0, this.until - Date.now()), capped: this.capped });
      this.at(Date.now() + RETRY_MS);
    }
  }
}
