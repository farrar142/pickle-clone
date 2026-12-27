import { connect, createServer, type Server, type Socket } from 'node:net';
import { once } from 'node:events';
import { Redis } from 'ioredis';
import { afterEach, beforeAll, afterAll, describe, expect, it } from 'vitest';
import { shutdown } from '../src/shutdown.js';
import { startWorkers, type Workers } from '../src/workers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

const IDLE_MS = 300;

/** 시험 Redis 앞에 두는 중계. `cut()` 뒤로는 연결이 끊기고 다시 붙지 않는다. */
async function redisProxy() {
  const target = new URL(process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379');
  const sockets = new Set<Socket>();
  const server: Server = createServer((down) => {
    const up = connect(Number(target.port || 6379), target.hostname);
    for (const s of [down, up]) {
      sockets.add(s);
      s.on('error', () => {});
      s.on('close', () => (down.destroy(), up.destroy()));
    }
    down.pipe(up).pipe(down);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const redis = new Redis(`redis://127.0.0.1:${(server.address() as { port: number }).port}`, { maxRetriesPerRequest: null });
  redis.on('error', () => {});
  const cut = () => {
    server.close();
    for (const s of sockets) s.destroy();
  };
  return { redis, cut };
}

let e: Env;
let proxy: Awaited<ReturnType<typeof redisProxy>>;
let workers: Workers;
const lines: string[] = [];

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});
afterEach(() => {
  proxy.cut();
  proxy.redis.disconnect();
  lines.length = 0;
});

async function start(ensure: () => Promise<void> = async () => {}) {
  proxy = await redisProxy();
  workers = startWorkers({ db: e.t.db, redis: proxy.redis, prefix: e.prefix, workspace: { ensure } });
  for (const w of [workers.setup, workers.chat, workers.computer, workers.peerNotify, workers.notice]) w.on('error', () => {});
  await Promise.all([workers.setup, workers.chat, workers.computer, workers.peerNotify, workers.notice].map((w) => w.waitUntilReady()));
}
const stop = () =>
  shutdown({ steps: [['workers', () => workers.close()], ['redis', () => proxy.redis.quit()]], active: workers.active, redis: proxy.redis, idleMs: IDLE_MS, log: (line) => lines.push(line) });

describe('worker 종료', () => {
  it('Redis 가 그대로면 0 으로 끝난다', async () => {
    await start();
    expect(await stop()).toBe(0);
    expect(lines).toEqual([]);
  });

  it('Redis 를 잃어 닫기가 끝나지 않으면 까닭 한 줄을 남기고 1 로 끝난다', async () => {
    await start();
    const lost = once(proxy.redis, 'reconnecting');
    proxy.cut();
    await lost;
    expect(await stop()).toBe(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/종료 실패 — 단계 workers, redis .*ECONNREFUSED/);
  });

  it('도는 작업이 있으면 기다리는 시간이 지나도 끊지 않는다', async () => {
    let finish!: () => void;
    let entered!: () => void;
    const running = new Promise<void>((r) => (entered = r));
    await start(() => new Promise<void>((r) => ((finish = r), entered())));
    await e.queues.setupQueue.enqueue(await newSettingUser(e));
    await running;
    let code: number | undefined;
    const done = stop().then((c) => (code = c));
    await new Promise((r) => setTimeout(r, IDLE_MS * 3));
    expect(code).toBeUndefined();
    finish();
    await done;
    expect(code).toBe(0);
  });
});
