import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, cards, messages, tasks, taskSteps } from '@pickle/db';
import type { Envelope } from '@pickle/events';
import { MemoryStore, MinioStore, type ObjectStore } from '@pickle/storage';
import { artifactNames, ResultFiles, storeOutputs } from '@pickle/core/task/artifacts.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

describe('결과 파일 모으기·이름 정하기(순수)', () => {
  const write = (path: string, content: string, ok = true) => ({ call: { name: 'file_write', input: { path, content } }, outcome: { ok, label: 'x', text: '', ...(ok ? { file: { path, size: content.length } } : {}) } });
  it('성공한 .md 쓰기만 모으고 같은 경로는 마지막 내용', () => {
    const r = new ResultFiles();
    for (const w of [write('a.md', '1'), write('b.txt', 'x'), write('c.md', 'bad', false), write('a.md', '2'), write('d/e.MD', '3')]) r.record(w.call, w.outcome);
    r.record({ name: 'browser_open', input: {} }, { ok: true, label: '', text: '' });
    expect(r.list()).toEqual([{ path: 'a.md', content: '2' }, { path: 'd/e.MD', content: '3' }]);
  });
  it('append 로 나눠 쓴 md 는 이어 붙인 내용 하나로 모은다', () => {
    const r = new ResultFiles();
    r.record({ name: 'file_write', input: { path: 'a.md', content: '1부\n' } }, { ok: true, label: 'x', text: '', file: { path: 'a.md', size: 1 } });
    r.record({ name: 'file_write', input: { path: 'a.md', content: '2부', append: true } }, { ok: true, label: 'x', text: '', file: { path: 'a.md', size: 1 } });
    expect(r.list()).toEqual([{ path: 'a.md', content: '1부\n2부' }]);
  });
  it('허용 문자만 남기고, 겹치면 -2·-3', () => {
    expect(artifactNames(['데이트 코스!.md', 'a/plan.md', 'b/plan.md', 'c/Plan.md', '???.md'])).toEqual(['데이트_코스_.md', 'plan.md', 'plan-2.md', 'Plan-3.md', 'file.md']);
  });
  it('.md 가 사라지면 다시 붙인다', () => {
    expect(artifactNames(['한.md', '../x'])).toEqual(['한.md', 'x.md']);
    expect(artifactNames(['가게.html', 'a/가게.html', 'index.HTM'])).toEqual(['가게.html', '가게-2.html', 'index.HTM']);
  });
});

let e: Env;
let store: ObjectStore;
const computer = new FakeComputer();
let handler: (p: { roles: string[] }) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p) => handler(p));

beforeAll(async () => {
  e = await createEnv();
  store = process.env.TEST_MINIO_ENDPOINT
    ? new MinioStore({ endpoint: process.env.TEST_MINIO_ENDPOINT, accessKey: process.env.MINIO_ROOT_USER ?? 'pickle', secretKey: process.env.MINIO_ROOT_PASSWORD ?? 'pickle-local-only', bucket: `pickle-test-${randomUUID().slice(0, 8)}` })
    : new MemoryStore();
  computer.outcome = (tool, input) => {
    const i = input as { path?: string; content?: string };
    return tool === 'file_write' ? { ok: true, label: `${i.path} 파일을 썼어요`, text: '썼다', file: { path: i.path!, size: i.content!.length } } : { ok: true, label: `${tool} 했어요`, text: '결과' };
  };
});
afterAll(async () => {
  await e.close();
});

const run = (taskId: string, withStore = true) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, ...(withStore ? { store } : {}) }, taskId);
const WRITE = (id: string, path: string, content: string) => ({ id, name: 'file_write', input: { path, content } });
const SEARCH = { id: 's', name: 'browser_open', input: { url: 'https://example.test' } };

describe('작업 끝 → 보관', () => {
  it('「조사해서 문서로 정리」: artifacts 행·객체·이벤트 3종, 요약 뒤 파일 카드', async () => {
    const userId = await newSettingUser(e);
    const md = '# 데이트 코스\n\n1. 성수\n';
    const { taskId } = await seedTask(e, userId, [SEARCH, WRITE('w', 'date-course.md', md)]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('코스 세 곳을 정리했어요.') : textReply('x'));
    const c = await collectEvents(e, userId);
    await run(taskId);
    await c.until(() => c.got.filter((g) => g.type === 'card.patch').some((g) => JSON.stringify(g.payload).includes('/finishedAt')));

    const [row] = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(row).toMatchObject({ userId, name: 'date-course.md', mime: 'text/markdown', size: new TextEncoder().encode(md).byteLength, objectKey: `users/${userId}/tasks/${taskId}/date-course.md` });
    expect(new TextDecoder().decode((await store.get(row!.objectKey))!)).toBe(md);

    const kinds = (g: Envelope) => (g.type === 'message.created' ? `message:${(g.payload as { message: { kind: string } }).message.kind}` : g.type);
    const order = c.got.map(kinds).filter((t) => t === 'artifact.created' || t === 'message:file' || t === 'message:text' || (t === 'card.patch'));
    expect(order.filter((t) => t !== 'card.patch')).toEqual(['message:text', 'artifact.created', 'message:file']);
    expect(order.at(-1)).toBe('card.patch');
    const art = c.got.find((g) => g.type === 'artifact.created')!.payload as { artifact: { id: string; name: string } };
    expect(art.artifact).toMatchObject({ id: row!.id, name: 'date-course.md' });
    const file = c.got.find((g) => kinds(g) === 'message:file')!.payload as { message: { body: unknown; role: string } };
    expect(file.message).toMatchObject({ role: 'pickle', body: { artifactId: row!.id, name: 'date-course.md', mime: 'text/markdown', size: row!.size } });
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('같은 이름이 둘이면 -2 를 붙이고 이름은 허용 문자만', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [WRITE('a', '결과 (1)/plan.md', 'A'), WRITE('b', 'x/plan.md', 'B')]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('끝') : textReply('x'));
    await run(taskId);
    const rows = await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId));
    expect(rows.map((r) => r.name).sort()).toEqual(['plan-2.md', 'plan.md']);
    for (const r of rows) expect(r.objectKey).toMatch(/\/(plan|plan-2)\.md$/);
  });

  it('결과 md 가 없어도 답이 있으면 성공, 아티팩트·파일 카드 없음', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [SEARCH]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('답만 드려요.') : textReply('x'));
    await run(taskId);
    expect(await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId))).toHaveLength(0);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.kind === 'file')).toHaveLength(0);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'succeeded' });
  });

  it('실패해도 이미 쓴 md 는 보관함·파일 카드로 남기고, 안내에 남긴 수를 적는다(F13)', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [WRITE('w1', '1부.md', '# 1부'), WRITE('w2', '2부.md', '# 2부')]);
    handler = () => new Error('모델 오류');
    await run(taskId);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'failed' });
    expect((await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId))).map((a) => a.name).sort()).toEqual(['1부.md', '2부.md']);
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.role === 'pickle' && m.kind !== 'card');
    expect(said.map((m) => m.kind)).toEqual(['text', 'file', 'file']);
    expect((said[0]!.body as { text: string }).text).toContain('여기까지 쓴 문서 2개는 남겨 뒀어요.');
  });

  it('피클이 요약으로 사정을 말한 실패는 문서가 남아도 고정 안내를 또 붙이지 않고 파일 카드만 남긴다(S22)', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [WRITE('w1', '링크_메모.md', '조사 시작'), { id: 'o1', name: 'browser_open', input: { url: 'http://x.invalid' } }]);
    const normal = computer.outcome;
    computer.outcome = (tool, input) => (tool === 'browser_open' ? { ok: false, label: '페이지를 열지 못했어요', text: 'ERR_NAME_NOT_RESOLVED' } : normal(tool, input));
    try {
      handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('주소 내용은 이어 쓰지 못했어요.') : textReply('x'));
      await run(taskId);
    } finally {
      computer.outcome = normal;
    }
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'failed', errorCode: 'no_result' });
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.role === 'pickle' && m.kind !== 'card');
    expect(said.map((m) => m.kind)).toEqual(['text', 'file']);
    expect((said[0]!.body as { text: string }).text).toBe('주소 내용은 이어 쓰지 못했어요.');
  });

  it('보관에 실패하면 storage_failed 로 닫고 카드도 실패', async () => {
    const userId = await newSettingUser(e);
    const { taskId, cardId } = await seedTask(e, userId, [WRITE('w', 'a.md', 'x')]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('끝') : textReply('x'));
    const broken: ObjectStore = Object.assign(new MemoryStore(), { put: async () => Promise.reject(new Error('minio 끊김')) });
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, store: broken }, taskId);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'failed', errorCode: 'storage_failed' });
    expect((await e.t.db.select().from(cards).where(eq(cards.id, cardId)))[0]!.state).toMatchObject({ status: 'failed' });
    expect(await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId))).toHaveLength(0);
  });

  it('저장소가 없는 배포는 md 를 보관하지 않고 답으로 끝난다', async () => {
    const userId = await newSettingUser(e);
    const { taskId } = await seedTask(e, userId, [WRITE('w', 'a.md', 'x')]);
    handler = (p) => (p.roles.at(-1) === 'tool' ? textReply('끝') : textReply('x'));
    await run(taskId, false);
    expect(await e.t.db.select().from(artifacts).where(eq(artifacts.taskId, taskId))).toHaveLength(0);
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ status: 'succeeded' });
    expect((await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)))).toHaveLength(1);
  });
});

describe('단계 원문 보관', () => {
  it('스크린샷·접근성 트리를 MinIO 키로 두고 그 키를 돌려준다', async () => {
    const out = storeOutputs(store, 'u1');
    const ref = await out.put({ taskId: 't1', seq: 4, kind: 'a11y', mime: 'text/plain', data: new TextEncoder().encode('tree') });
    expect(ref).toBe('users/u1/tasks/t1/steps/4.a11y');
    expect(new TextDecoder().decode((await store.get(ref))!)).toBe('tree');
  });
});

describe('웹 페이지 결과 파일', () => {
  it('html 도 모으고 다른 형식은 모으지 않는다', () => {
    const r = new ResultFiles();
    for (const path of ['가게.html', 'a.js']) r.record({ name: 'file_write', input: { content: 'x' } }, { ok: true, text: '', file: { path } } as never);
    expect(r.list().map((f) => f.path)).toEqual(['가게.html']);
  });
});
