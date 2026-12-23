import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { HttpLauncher } from '../src/launcher.js';

describe('launcher 의 live 경로', () => {
  it('POST 로 붙이고 DELETE 로 뗀다(204)', async () => {
    const got: string[] = [];
    const server = createServer((req, res) => {
      got.push(`${req.method} ${req.url}`);
      res.writeHead(204).end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const launcher = new HttpLauncher({ baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
    await launcher.attachLive('t1');
    await launcher.detachLive('t1');
    server.close();
    expect(got).toEqual(['POST /computers/t1/live', 'DELETE /computers/t1/live']);
  });
});
