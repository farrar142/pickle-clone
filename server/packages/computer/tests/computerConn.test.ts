import { createServer, type Server } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { KernelFs } from '../src/fs.js';
import { waitForComputer, type ComputerEndpoint } from '../src/launcher.js';

/**
 * 컴퓨터 하나의 자리(주소)를 낸다. `replace()` 는 컴퓨터를 지우고 같은 주소에 새 컴퓨터를 띄운 것이다:
 * 지운 컴퓨터는 연결을 닫지 못하고 사라져서, 남아 있던 연결로 온 요청은 끊긴다(RST).
 */
async function startAddress(): Promise<{ ep: ComputerEndpoint; replace(): void; stop(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const stale = new WeakSet<Socket>();
  const server: Server = createServer((req, res) => {
    if (stale.has(req.socket)) return void req.socket.resetAndDestroy();
    req.resume().on('end', () => {
      res.writeHead(req.method === 'PUT' ? 201 : 200, { 'content-type': 'application/json' });
      res.end('{"exit_code":0}');
    });
  });
  server.on('connection', (s) => sockets.add(s));
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as AddressInfo).port)));
  return {
    ep: { host: '127.0.0.1', cdpPort: port, apiPort: port },
    replace: () => sockets.forEach((s) => stale.add(s)),
    stop: () =>
      new Promise((r) => {
        server.close(() => r());
        server.closeAllConnections();
      }),
  };
}

describe('지운 컴퓨터의 주소를 새 컴퓨터가 받는다', () => {
  let address: Awaited<ReturnType<typeof startAddress>>;
  afterEach(() => address.stop());

  it('새 컴퓨터의 첫 요청이 성공한다', async () => {
    address = await startAddress();
    const fs = () => new KernelFs({ baseUrl: `http://${address.ep.host}:${address.ep.apiPort}` });
    await waitForComputer(address.ep);
    await fs().writeFile('/workspace/a', new Uint8Array([1]));
    address.replace();
    await expect(fs().exec('realpath', [])).resolves.toMatchObject({ exitCode: 0 });
    address.replace();
    await expect(fs().writeFile('/workspace/a', new Uint8Array([1]))).resolves.toBeUndefined();
  });
});
