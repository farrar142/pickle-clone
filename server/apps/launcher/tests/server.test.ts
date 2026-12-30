import { afterEach, describe, expect, it } from 'vitest';
import { HttpLauncher, LauncherError } from '@pickle/computer';
import { loadLauncherConfig } from '../src/config.js';
import { buildLauncherApp } from '../src/server.js';
import { LauncherService } from '../src/service.js';
import { FakeDocker } from './fakeDocker.js';

const U1 = '11111111-1111-4111-8111-111111111111';

const apps: Array<{ close(): Promise<unknown> }> = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function start() {
  const docker = new FakeDocker();
  const service = new LauncherService({ docker, config: loadLauncherConfig({}), selfId: 'launcher0', log: () => {} });
  const app = buildLauncherApp(service);
  apps.push(app);
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  return { docker, app, client: new HttpLauncher({ baseUrl: base }) };
}

describe('launcher HTTP ↔ worker 쪽 클라이언트', () => {
  it('create → list → delete 가 클라이언트로 돈다', async () => {
    const { client, docker } = await start();
    const ep = await client.create('task-a', U1);
    expect(ep).toMatchObject({ cdpPort: 9222, apiPort: 10001 });
    expect((await client.list()).containers.map((c) => c.taskId)).toEqual(['task-a']);
    await client.delete('task-a');
    expect(docker.leftovers()).toEqual({ containers: [], networks: [] });
    await client.ensureVolume(U1);
    expect(docker.volumes.has(`pickle-ws-${U1}`)).toBe(true);
    await client.removeVolume(U1);
    expect(docker.volumes.size).toBe(0);
  });

  it('칸이 차면 busy 로 올라온다', async () => {
    const { client } = await start();
    await client.create('task-a', U1);
    await client.create('task-b', U1);
    await expect(client.create('task-c', U1)).rejects.toMatchObject({ code: 'busy' });
  });

  it('깨진 JSON 본문은 500 이 아니라 400', async () => {
    const { app, docker } = await start();
    const r = await app.inject({ method: 'POST', url: '/v1/create', payload: '{"taskId":', headers: { 'content-type': 'application/json' } });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: { code: 'bad_request' } });
    expect(docker.calls).toEqual([]);
  });

  it('id 외의 필드(이미지·옵션 바꾸기 시도)와 이상한 id 는 400', async () => {
    const { app, docker } = await start();
    const post = (url: string, payload: object) => app.inject({ method: 'POST', url, payload });
    for (const body of [
      { taskId: 'task-a', userId: U1, image: 'evil/image', privileged: true },
      { taskId: 'task-a', userId: U1, env: { A: 'b' } },
      { taskId: '../etc', userId: U1 },
      { taskId: 'task-a', userId: 'x' },
      { taskId: 'task-a' },
      {},
    ]) {
      const r = await post('/v1/create', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    expect((await post('/v1/delete', { taskId: 'a b' })).statusCode).toBe(400);
    expect((await post('/v1/delete', { taskId: 'a', image: 'x' })).statusCode).toBe(400);
    expect((await post('/v1/volumes/ensure', { userId: 'x' })).statusCode).toBe(400);
    expect(docker.calls).toEqual([]);
  });

  it('도커 실패는 502, 닿지 못하면 unreachable', async () => {
    const { client, docker } = await start();
    docker.failOn.add('createContainer');
    await expect(client.create('task-a', U1)).rejects.toMatchObject({ code: 'docker' });
    await expect(new HttpLauncher({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 1000 }).list()).rejects.toBeInstanceOf(LauncherError);
  });
});
