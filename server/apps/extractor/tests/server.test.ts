import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { Outcome } from '../src/runner.js';
import { createExtractorServer, SERVER_LIMITS, type ServerDeps } from '../src/server.js';

const open: Array<() => void> = [];
afterEach(() => open.splice(0).forEach((close) => close()));

async function serve(run: ServerDeps['run'], limits = SERVER_LIMITS) {
  const logs: string[] = [];
  const server = createExtractorServer({ run, log: (l) => logs.push(l), limits });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  open.push(() => server.close());
  const post = (path: string, body = 'abc') => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, { method: 'POST', body });
  return { post, logs };
}

describe('풀이기 서버', () => {
  it('일과 인자를 넘기고 결과를 싣는다. 로그에 이름은 없다', async () => {
    const { post, logs } = await serve(async (r) => ({ ok: r.op === 'image' ? { bytes: r.bytes } : { json: { name: r.name, offset: r.offset, limit: r.limit } } }));
    expect(await (await post('/v1/text?name=%EB%B9%84%EB%B0%80.txt&offset=3&limit=5')).json()).toEqual({ name: '비밀.txt', offset: 3, limit: 5 });
    expect(await (await post('/v1/image')).text()).toBe('abc');
    expect(logs.join()).not.toContain('비밀');
    expect((await post('/v1/nope')).status).toBe(404);
  });

  it('파일 탓은 422, 시간 초과는 503, 큰 본문은 422', async () => {
    let next: Outcome = { code: 'encrypted' };
    const { post } = await serve(async () => next, { ...SERVER_LIMITS, bytes: 4 });
    const answer = async (body?: string) => {
      const res = await post('/v1/probe', body);
      return [res.status, await res.json()];
    };
    expect(await answer()).toEqual([422, { code: 'encrypted' }]);
    next = { failed: 'timeout' };
    expect(await answer()).toEqual([503, { code: 'timeout' }]);
    expect(await answer('12345')).toEqual([422, { code: 'too_big' }]);
  });

  it('만들기는 자리가 남아도 동시에 1건만 돌린다', async () => {
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((r) => (release = r));
    const running = new Promise<void>((r) => (entered = r));
    const { post } = await serve(async (r) => (r.op === 'make' && (entered(), await blocked), { ok: { json: {} } }), { ...SERVER_LIMITS, queued: 0 });
    const first = post('/v1/make');
    await running;
    expect((await post('/v1/make')).status).toBe(503);
    expect((await post('/v1/probe')).status).toBe(200);
    release();
    expect((await first).status).toBe(200);
  });

  it('동시에 여는 수와 줄을 넘으면 바로 거절한다', async () => {
    let release!: () => void;
    let entered!: () => void;
    const blocked = new Promise<void>((r) => (release = r));
    const running = new Promise<void>((r) => (entered = r));
    const { post } = await serve(async () => (entered(), await blocked, { ok: { json: {} } }), { ...SERVER_LIMITS, concurrent: 1, queued: 0 });
    const first = post('/v1/probe');
    await running;
    expect((await post('/v1/probe')).status).toBe(503);
    release();
    expect((await first).status).toBe(200);
  });
});
