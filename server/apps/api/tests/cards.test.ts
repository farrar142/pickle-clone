import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tasks } from '@pickle/db';
import { createTaskCard, patchCard, postMessage, type TaskCardState } from '@pickle/events';
import { bundleEtag, TASK_CARD_BUNDLE } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const state: TaskCardState = { title: '조사', status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
const makeCard = async (userId: string) => {
  const [t] = await h.t.db.insert(tasks).values({ userId, title: '조사' }).returning({ id: tasks.id });
  return { ...(await createTaskCard(h.t.db, h.redis, { userId, taskId: t!.id, state })), taskId: t!.id };
};

describe('카드 조회', () => {
  it('GET /v1/cards/{id} 는 번들 참조·현재 상태·eventSeq 를, 남의 카드·없는 카드는 404', async () => {
    const a = await newSession(h);
    const b = await newSession(h);
    const c = await makeCard(a.user.id);
    await patchCard(h.t.db, h.redis, { userId: a.user.id, cardId: c.cardId, ops: [{ op: 'replace', path: '/status', value: 'running' }] });
    const r = await h.app.inject({ method: 'GET', url: `/v1/cards/${c.cardId}`, headers: bearer(a) });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ taskId: c.taskId, bundleRef: 'task-card@3', state: { status: 'running' }, eventSeq: c.eventSeq + 1 });
    expect((await h.app.inject({ method: 'GET', url: `/v1/cards/${c.cardId}`, headers: bearer(b) })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/v1/cards/nope', headers: bearer(a) })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: `/v1/cards/${c.cardId}` })).statusCode).toBe(401);
  });

  it('처음 목록에는 범위 밖의 열린 카드도 실리고, 닫히면 빠지며, 남의 것은 없다', async () => {
    const s = await newSession(h);
    const other = await newSession(h);
    const c = await makeCard(s.user.id);
    const setStatus = (value: string) => patchCard(h.t.db, h.redis, { userId: s.user.id, cardId: c.cardId, ops: [{ op: 'replace', path: '/status', value }] });
    await setStatus('open');
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text: '뒤의 말' } });
    const get = async (q: string, session = s) => (await h.app.inject({ method: 'GET', url: `/v1/messages${q}`, headers: bearer(session) })).json() as { messages: unknown[]; openCards?: Array<{ cardId: string }> };
    const first = await get('?limit=1');
    expect(first.messages).toHaveLength(1);
    expect(first.openCards!.map((x) => x.cardId)).toEqual([c.cardId]);
    expect((await get('?before=1000')).openCards).toBeUndefined();
    expect((await get('', other)).openCards).toEqual([]);
    await setStatus('answered');
    expect((await get('?limit=1')).openCards).toEqual([]);
  });

  it('GET /v1/messages 의 카드 메시지에 state·eventSeq 가 붙는다', async () => {
    const s = await newSession(h);
    const c = await makeCard(s.user.id);
    await patchCard(h.t.db, h.redis, { userId: s.user.id, cardId: c.cardId, ops: [{ op: 'replace', path: '/status', value: 'provisioning' }] });
    const r = (await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(s) })).json() as { messages: Array<{ kind: string; body: Record<string, unknown> }> };
    const m = r.messages.find((x) => x.kind === 'card')!;
    expect(m.body).toMatchObject({ cardId: c.cardId, bundleRef: 'task-card@3', state: { status: 'provisioning' }, eventSeq: c.eventSeq + 1 });
  });
});

describe('번들', () => {
  it('GET /v1/bundles/task-card@1 은 원본을 ETag 와 함께 주고, 같은 ETag 로 다시 물으면 304', async () => {
    const r = await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@1' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual(TASK_CARD_BUNDLE);
    const etag = r.headers.etag as string;
    expect(etag).toBe(bundleEtag(TASK_CARD_BUNDLE));
    const cached = await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@1', headers: { 'if-none-match': etag } });
    expect(cached.statusCode).toBe(304);
    expect(cached.body).toBe('');
    expect(cached.headers.etag).toBe(etag);
    expect((await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@1', headers: { 'if-none-match': `W/${etag}, "x"` } })).statusCode).toBe(304);
    expect((await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@1', headers: { 'if-none-match': '"other"' } })).statusCode).toBe(200);
  });

  it('없는 번들·프로토타입 이름은 404', async () => {
    expect((await h.app.inject({ method: 'GET', url: '/v1/bundles/nope@1' })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: '/v1/bundles/constructor' })).statusCode).toBe(404);
  });
});
