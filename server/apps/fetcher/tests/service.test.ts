import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { blocked, gateways, hasIpv6, probe, secretNames } from '../src/probe.js';
import { createFetcherServer } from '../src/server.js';
import { nodeTransport } from '../src/transport.js';

const servers: Server[] = [];
async function listen(server: Server) {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}
afterAll(() => Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve)))));

describe('접속 고정', () => {
  it('이름을 다시 풀지 않고 준 주소로 접속하며 Host 는 이름이다', async () => {
    let host = '';
    const port = await listen(createServer((req, res) => res.end((host = req.headers.host ?? ''))));
    const res = await nodeTransport(new URL(`http://no-such-name.invalid:${port}/`), '127.0.0.1', {}, new AbortController().signal);
    res.resume();
    expect([res.statusCode, host]).toEqual([200, `no-such-name.invalid:${port}`]);
  });
});

describe('서비스', () => {
  it('받고, 로그에는 호스트까지만 남긴다', async () => {
    const lines: string[] = [];
    const port = await listen(createFetcherServer({ fetch: async () => ({ ok: false, reason: 'blocked' }), log: (l) => lines.push(l), now: () => 0 }));
    const post = (body: string) => fetch(`http://127.0.0.1:${port}/fetch`, { method: 'POST', body });
    const res = await post(JSON.stringify({ url: 'https://a.example.com/secret?token=1', client: 'u1' }));
    expect(await res.json()).toEqual({ ok: false, reason: 'blocked' });
    expect(lines).toEqual(['{"event":"fetch","host":"a.example.com","reason":"blocked","ms":0}']);
    expect((await post('{"url":1}')).status).toBe(400);
    expect((await post('x'.repeat(9000))).status).toBe(400);
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/other`)).status).toBe(404);
  });

  it('FETCH_ALLOW_HOSTS 는 DEV_FETCH_ALLOW=1 없이는 뜨지 않는다', () => {
    expect(() => loadConfig({ FETCH_ALLOW_HOSTS: 'shop.example.test' })).toThrow('DEV_FETCH_ALLOW');
    expect([...loadConfig({ FETCH_ALLOW_HOSTS: 'Shop.example.test:8091', DEV_FETCH_ALLOW: '1' }).allowHosts]).toEqual(['shop.example.test:8091']);
    expect(loadConfig({ FETCH_ALLOW_HOSTS: '' })).toEqual({ port: 8095, allowHosts: new Set() });
  });
});

describe('배포 확인의 두드림', () => {
  it('답이 오면 닿은 것이다', async () => {
    const port = await listen(createServer());
    expect(await probe('127.0.0.1', port, 1000)).toBe('open');
    expect(blocked('open') || blocked('refused')).toBe(false);
    expect(blocked('timeout') && blocked('unreachable')).toBe(true);
  });

  it('망의 첫 주소·IPv6·비밀값 이름', () => {
    const info = (family: 'IPv4' | 'IPv6', address: string, netmask: string, internal = false) => ({ family, address, netmask, internal }) as NetworkInterfaceInfo;
    const interfaces = { lo: [info('IPv4', '127.0.0.1', '255.0.0.0', true)], eth0: [info('IPv4', '10.241.1.2', '255.255.255.0')] };
    expect(gateways(interfaces)).toEqual(['10.241.1.1']);
    expect(hasIpv6(interfaces)).toBe(false);
    expect(hasIpv6({ eth0: [info('IPv6', 'fd00::2', 'ffff::')] })).toBe(true);
    expect(secretNames({ PATH: '/bin', DB_PASSWORD: 'x', SESSION_JWT_SECRET: '', REDIS_URL: 'y' })).toEqual(['DB_PASSWORD', 'REDIS_URL']);
  });
});
