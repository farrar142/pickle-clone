import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { Hub } from '../src/hub.js';
import { createLiveServer, inPool } from '../src/server.js';

/** 루프백에 띄우고 `/healthz` 의 상태를 받는다. 끊기면 undefined. */
async function healthz(taskPool: string): Promise<number | undefined> {
  const server = createLiveServer({ hub: {} as Hub, publicOrigin: 'https://live.example.test', taskPool });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const status = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.status, () => undefined);
  server.closeAllConnections();
  server.close();
  return status;
}

describe('작업 네트워크', () => {
  it('뜰 때 이미 붙어 있던 주소라도 대역 안이면 끊는다(붙은 채 다시 시작)', async () => {
    expect(await healthz('127.0.0.0/8')).toBeUndefined();
  });

  it('대역 밖에서 온 연결은 받는다', async () => {
    expect(await healthz('10.240.0.0/16')).toBe(200);
  });

  it('대역 판정은 IPv4 로 옮겨 온 주소도 본다', () => {
    const blocked = inPool('198.51.100.0/24');
    expect(['198.51.100.2', '::ffff:198.51.100.2', '203.0.113.2', '192.0.2.2', undefined].map(blocked)).toEqual([true, true, false, false, false]);
  });

  it('대역은 launcher 와 같은 env·기본값이다', () => {
    const env = { LIVE_PUBLIC_URL: 'https://live.example.test', LIVE_INTERNAL_TOKEN: 't', LIVE_API_URL: 'http://api:8080', LIVE_REDIS_URL: 'redis://redis:6379' };
    expect(loadConfig(env).taskPool).toBe('10.240.0.0/16');
    expect(loadConfig({ ...env, COMPUTER_NETWORK_SUBNET_POOL: '10.99.0.0/16' }).taskPool).toBe('10.99.0.0/16');
  });
});
