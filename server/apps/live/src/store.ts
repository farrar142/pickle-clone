// live 가 Redis 에서 하는 일: `lease`·`host` 읽기와 `live:kill`·`live:host:*` 구독뿐이다(전용 ACL 계정).
import type { Redis } from 'ioredis';
import { LIVE_KILL_CHANNEL, liveHostKey, liveLeaseKey } from '@pickle/protocol';

export interface LiveStore {
  hasLease(requestId: string): Promise<boolean>;
  onKill(listener: (requestId: string) => void): Promise<void>;
  /** 지금 값과 그 뒤의 변화를 알린다. 돌려주는 함수로 그만 본다. */
  watchHost(requestId: string, listener: (host: string) => void): Promise<() => void>;
}

export function redisLiveStore(redis: Redis): LiveStore & { close(): void } {
  // ready 확인(INFO)보다 구독이 먼저 나가면 연결이 끊기고 구독을 잃는다.
  const sub = redis.duplicate({ enableReadyCheck: false });
  const kills: Array<(requestId: string) => void> = [];
  const hosts = new Map<string, Set<(host: string) => void>>();
  sub.on('message', (channel: string, message: string) => {
    if (channel === LIVE_KILL_CHANNEL) for (const l of kills) l(message);
    else for (const l of hosts.get(channel) ?? []) l(message);
  });
  return {
    hasLease: async (requestId) => (await redis.exists(liveLeaseKey(requestId))) === 1,
    async onKill(listener) {
      kills.push(listener);
      await sub.subscribe(LIVE_KILL_CHANNEL);
    },
    async watchHost(requestId, listener) {
      const channel = liveHostKey(requestId);
      let changed = false;
      const on = (host: string): void => {
        changed = true;
        listener(host);
      };
      const set = hosts.get(channel) ?? new Set();
      hosts.set(channel, set.add(on));
      await sub.subscribe(channel);
      // 구독한 뒤에 읽는다. 그 사이에 알림이 왔으면 그것이 새 값이다.
      const now = await redis.get(channel);
      if (!changed) listener(now ?? '');
      return () => {
        set.delete(on);
        if (set.size) return;
        hosts.delete(channel);
        void sub.unsubscribe(channel).catch(() => {});
      };
    },
    close: () => sub.disconnect(),
  };
}
