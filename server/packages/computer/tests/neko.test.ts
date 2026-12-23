import { describe, expect, it } from 'vitest';
import { NekoLiveStream } from '../src/neko.js';

const ep = { host: '192.0.2.2', cdpPort: 9222, apiPort: 10001, neko: { adminPassword: 'fake-admin', userPassword: 'fake-user' } };

function fake(o: { notReady?: number; stuck?: boolean } = {}) {
  const calls: string[] = [];
  let notReady = o.notReady ?? 0;
  let running = true;
  const stream = new NekoLiveStream({
    retryMs: 1,
    readyTimeoutMs: 200,
    fs: () => ({
      exec: async (_, [verb]) => {
        calls.push(`supervisorctl ${verb}`);
        if (verb === 'start') running = true;
        if (verb === 'stop' && !o.stuck) running = false;
        return { exitCode: 0, stdout: verb === 'status' ? `neko ${running ? 'RUNNING' : 'STOPPED'}` : '', stderr: '' };
      },
    }),
    fetch: (async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname;
      if (path === '/api/login' && notReady-- > 0) throw new Error('refused');
      calls.push(`${init.method} ${path}`);
      return Response.json(path === '/api/login' ? { token: 't' } : path === '/api/sessions' ? [{ id: 'app' }] : {});
    }) as typeof fetch,
  });
  return { stream, calls };
}

describe('NekoLiveStream', () => {
  it('켜고 답할 때까지 다시 물은 뒤 접속 정보를 준다', async () => {
    const { stream, calls } = fake({ notReady: 2 });
    await expect(stream.start(ep)).resolves.toEqual({ host: '192.0.2.2', port: 8080, credentials: { admin: 'fake-admin', user: 'fake-user' } });
    expect(calls).toEqual(['supervisorctl start', 'POST /api/login', 'POST /api/logout']);
  });

  it('세션을 먼저 끊고 끈 뒤 꺼진 것을 확인한다', async () => {
    const { stream, calls } = fake();
    await stream.stop(ep);
    expect(calls).toEqual(['POST /api/login', 'GET /api/sessions', 'POST /api/sessions/app/disconnect', 'supervisorctl stop', 'supervisorctl status']);
  });

  it('꺼진 것을 확인하지 못하면 던진다', async () => {
    await expect(fake({ stuck: true }).stream.stop(ep)).rejects.toThrow('확인하지 못했다');
  });
});
