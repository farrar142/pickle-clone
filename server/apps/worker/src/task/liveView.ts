/**
 * 일하는 동안의 화면 보기(명세 04 §8). 컴퓨터가 열려 있는 동안 작업 id 를 요청 id 로 삼아 lease 를 잇고, 볼 사람의
 * `prepare` 가 오면 영상을 켠다. 입력은 live 가 버린다. 직접 조작을 여는 동안에는 멈춘다.
 */
import type { Redis } from 'ioredis';
import { logFailure } from '@pickle/agent';
import { subscriberConnection } from '@pickle/events';
import { LIVE_KILL_CHANNEL, liveConnKey, liveHostKey, liveLeaseKey, LIVE_LEASE_RENEW_MS, LIVE_LEASE_TTL_SECONDS, takeoverChannel, TAKEOVER_IDLE, TAKEOVER_PREPARE, TAKEOVER_VIEWING, type LiveConnValue } from '@pickle/protocol';
import type { LiveDeps, TakeoverTarget } from './takeover.js';

/** 컨테이너 최대 나이. 접속 정보·호스트 키의 수명이다. */
const VIEW_TTL_SECONDS = 3600;
/** 영상을 켠 뒤 붙는 사람이 없으면, 또는 보던 연결이 끊기고 다시 붙지 않으면 내리기까지. */
export const VIEW_IDLE_MS = { unjoined: 60_000, left: 15_000 };

export interface ViewWatch {
  /** 보던 연결을 끊고 영상을 끈다. `closing` 이면 컨테이너가 곧 없어지므로 영상은 끄지 않는다. */
  stop(o?: { closing: boolean }): Promise<void>;
  start(): Promise<void>;
}

export function viewWatch(redis: Redis, live: LiveDeps, taskId: string, target: TakeoverTarget, renewMs: number = LIVE_LEASE_RENEW_MS, idle: typeof VIEW_IDLE_MS = VIEW_IDLE_MS): ViewWatch {
  let sub: Redis | null = null;
  let timer: NodeJS.Timeout | undefined;
  let release: NodeJS.Timeout | undefined;
  /** 켜기와 끄기를 차례로 한다. */
  let queue: Promise<void> = Promise.resolve();
  let prepared = false;
  let host: string | null = null;

  const conn = (value: LiveConnValue): Promise<unknown> => redis.set(liveConnKey(taskId), JSON.stringify(value), 'EX', VIEW_TTL_SECONDS);
  const tick = async (): Promise<void> => {
    await redis.set(liveLeaseKey(taskId), '1', 'EX', LIVE_LEASE_TTL_SECONDS);
    const now = target.screen.frontHost();
    if (now === host) return;
    host = now;
    await redis.multi().set(liveHostKey(taskId), now, 'EX', VIEW_TTL_SECONDS).publish(liveHostKey(taskId), now).exec();
  };
  const beat = (): void => void tick().catch((e) => logFailure('live_view_not_renewed', { taskId }, e));
  const prepare = async (): Promise<void> => {
    try {
      await conn({ state: 'preparing' });
      prepared = true;
      await live.host.attachLive(taskId);
      await conn({ state: 'ready', connection: await live.stream.start(target.endpoint) });
    } catch (e) {
      logFailure('live_view_prepare_failed', { taskId }, e);
      await conn({ state: 'error', error: '화면을 열지 못했어요' }).catch(() => {});
    }
  };

  const enqueue = (step: () => Promise<void>): void => void (queue = queue.then(step));
  /** 보는 사람이 없다: 영상만 내린다. lease 는 남아 다시 열 수 있다. */
  const drop = async (): Promise<void> => {
    if (!prepared) return;
    try {
      await redis.del(liveConnKey(taskId));
      await live.stream.stop(target.endpoint);
      await live.host.detachLive(taskId);
      prepared = false;
    } catch (e) {
      logFailure('live_view_not_released', { taskId }, e);
    }
  };
  const releaseIn = (ms: number): void => {
    clearTimeout(release);
    release = setTimeout(() => enqueue(drop), ms);
  };

  return {
    async start() {
      if (sub) return;
      const next = (sub = subscriberConnection(redis));
      next.on('message', (_channel: string, message: string) => {
        if (message === TAKEOVER_PREPARE) {
          releaseIn(idle.unjoined);
          enqueue(prepare);
        } else if (message === TAKEOVER_VIEWING) clearTimeout(release);
        else if (message === TAKEOVER_IDLE) releaseIn(idle.left);
      });
      next.on('error', (e) => logFailure('live_view_subscribe_failed', { taskId }, e));
      // 첫 번이 실패해도 lease 는 다음 차례에 다시 쓴다.
      timer = setInterval(beat, renewMs);
      try {
        await next.subscribe(takeoverChannel(taskId));
        await tick();
      } catch (e) {
        logFailure('live_view_unavailable', { taskId }, e);
      }
    },
    async stop(o) {
      if (!sub) return;
      sub.disconnect();
      sub = null;
      clearInterval(timer);
      clearTimeout(release);
      await queue;
      try {
        await redis.del(liveConnKey(taskId), liveLeaseKey(taskId), liveHostKey(taskId));
        await redis.publish(LIVE_KILL_CHANNEL, taskId);
        if (prepared) {
          if (!o?.closing) await live.stream.stop(target.endpoint);
          await live.host.detachLive(taskId);
        }
      } catch (e) {
        logFailure('live_view_not_stopped', { taskId }, e);
      }
      prepared = false;
      host = null;
    },
  };
}

const watches = new WeakMap<object, ViewWatch>();

/** 컴퓨터를 내리기 전에 보기를 끝낸다. */
export async function watchSession(redis: Redis, live: LiveDeps, taskId: string, session: { close(): Promise<void>; takeover?: TakeoverTarget }): Promise<void> {
  if (!session.takeover) return;
  const watch = viewWatch(redis, live, taskId, session.takeover);
  const close = session.close.bind(session);
  session.close = async () => {
    await watch.stop({ closing: true });
    await close();
  };
  watches.set(session, watch);
  await watch.start();
}

export const viewOf = (session: object): ViewWatch | undefined => watches.get(session);
