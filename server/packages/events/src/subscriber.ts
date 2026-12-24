import type { Redis } from 'ioredis';
import { eventChannel, sessionCutChannel, type Envelope } from './bus.js';

export type Listener = (env: Envelope) => void;

/**
 * 연결 하나로 여러 사용자 채널을 구독하는 공유 구독자. 채널마다 처음 듣는 쪽이 SUBSCRIBE 하고,
 * `subscribe` 가 돌려주는 약속은 Redis 가 구독을 받아들인 뒤에야 끝난다(재생보다 구독이 먼저).
 */
export class Subscriber {
  private readonly listeners = new Map<string, Set<Listener>>();
  private readonly pending = new Map<string, Promise<unknown>>();

  /** `sub` 는 발행용과 다른 연결이어야 한다(구독 상태의 연결은 다른 명령을 못 쓴다). */
  constructor(private readonly sub: Redis) {
    sub.on('message', (channel: string, raw: string) => {
      const set = this.listeners.get(channel);
      if (!set) return;
      let env: Envelope;
      try {
        env = JSON.parse(raw) as Envelope;
      } catch {
        return;
      }
      for (const l of [...set]) l(env);
    });
    // 끊겼다 다시 이어지면 ioredis 가 구독을 되살린다. 그 사이 놓친 것은 연결 쪽이 번호 틈으로 알아채 DB 에서 메운다.
  }

  subscribe(userId: string, listener: Listener): Promise<() => Promise<void>> {
    return this.listen(eventChannel(userId), listener);
  }

  /** 이 세션이 폐기되면 부른다. */
  subscribeSessionCut(sessionId: string, listener: () => void): Promise<() => Promise<void>> {
    return this.listen(sessionCutChannel(sessionId), listener);
  }

  private async listen(channel: string, listener: Listener): Promise<() => Promise<void>> {
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
      const p = this.sub.subscribe(channel);
      this.pending.set(channel, p);
      try {
        await p;
      } catch (e) {
        this.listeners.delete(channel);
        throw e;
      } finally {
        this.pending.delete(channel);
      }
    } else {
      await this.pending.get(channel);
    }
    set.add(listener);
    return async () => {
      const s = this.listeners.get(channel);
      if (!s) return;
      s.delete(listener);
      if (s.size === 0) {
        this.listeners.delete(channel);
        await this.sub.unsubscribe(channel).catch(() => {});
      }
    };
  }

  async close(): Promise<void> {
    this.listeners.clear();
    this.sub.disconnect();
  }
}
