// 한 호스트에 서버 전체로 1분에 6번, 그 가운데 한 사람은 2번까지. 서비스가 하나라 메모리에 센다.
const WINDOW_MS = 60_000;
const PER_HOST = 6;
const PER_CLIENT = 2;

export class HostRate {
  private hits = new Map<string, { at: number; client: string }[]>();

  constructor(private now: () => number) {}

  /** 받으면 세고 0, 넘으면 다시 해도 되는 때까지의 초. */
  take(host: string, client: string): number {
    const now = this.now();
    this.prune(now);
    const list = this.hits.get(host) ?? [];
    const mine = list.filter((h) => h.client === client);
    const oldest = mine.length >= PER_CLIENT ? mine[0] : list.length >= PER_HOST ? list[0] : undefined;
    if (oldest) return Math.max(1, Math.ceil((oldest.at + WINDOW_MS - now) / 1000));
    this.hits.set(host, [...list, { at: now, client }]);
    return 0;
  }

  private prune(now: number) {
    for (const [host, list] of this.hits) {
      const live = list.filter((h) => h.at + WINDOW_MS > now);
      if (live.length === 0) this.hits.delete(host);
      else this.hits.set(host, live);
    }
  }
}
