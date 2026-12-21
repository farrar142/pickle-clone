/** 키별 고정 창 횟수 제한. 프로세스 안에서만 센다(api 는 한 대). */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** 센 것을 늘리지 않고 이미 한도를 넘었는지만 본다. 넘었으면 남은 초, 아니면 null. */
  peek(key: string): number | null {
    const t = this.now();
    const e = this.hits.get(key);
    if (!e || e.resetAt <= t || e.count < this.max) return null;
    return Math.max(1, Math.ceil((e.resetAt - t) / 1000));
  }

  /** 시도를 한 번 센다. 한도를 넘으면 다시 시도할 수 있기까지 남은 초를, 아니면 null 을 준다. */
  hit(key: string): number | null {
    const t = this.now();
    let e = this.hits.get(key);
    if (!e || e.resetAt <= t) {
      if (this.hits.size > 10_000) this.sweep(t);
      e = { count: 0, resetAt: t + this.windowMs };
      this.hits.set(key, e);
    }
    e.count += 1;
    return e.count > this.max ? Math.max(1, Math.ceil((e.resetAt - t) / 1000)) : null;
  }

  private sweep(t: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= t) this.hits.delete(k);
  }
}
