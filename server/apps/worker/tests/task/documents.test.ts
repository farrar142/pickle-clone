// 문서 만들기 도구(명세 18 §3). 풀이기는 받은 요청을 그대로 파일 내용으로 돌려주는 가짜, 형식별 파일은 extractor 시험이 본다.
import { eq } from 'drizzle-orm';
import type { ModelMessage } from 'ai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { toolResultMessage } from '@pickle/agent';
import { artifacts, messages, tasks, users } from '@pickle/db';
import { deleteArtifact, postMessage } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { MemoryStore } from '@pickle/storage';
import { loadChatTools, loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import type { Handoff } from '@pickle/core/task/handoff.js';
import { documentFeatureOf } from '@pickle/core/task/documentTools.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const ENV = { EXTRACTOR_URL: 'http://extractor.test', LAUNCHER_URL: 'http://launcher.test' };
const fakeExtractor = (async (_: unknown, init?: RequestInit) => new Response(String(init!.body))) as typeof fetch;

const CONTENT = { blocks: [{ type: 'paragraph', text: '회의 안건 / 会議の議題' }] };
const MAKE = { id: 'm', name: 'make_document', input: { format: 'docx', title: '회의 안건', content: CONTENT } };

let e: Env;
let deps: FeatureDeps;
let features: Features;
const store = new MemoryStore();
const scripted = scriptedRouter((p) => (p.roles.at(-1) === 'tool' ? textReply('만들었어요.') : toolReply([MAKE])));

beforeAll(async () => {
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router, connect: loadConnectSettings({}), queues: e.queues, store, push: undefined as never };
  features = { list: [documentFeatureOf(ENV, fakeExtractor)], deps };
});
afterAll(async () => {
  await e.close();
});

const rows = (userId: string) => e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId)).orderBy(artifacts.createdAt);
const stored = async (key: string) => JSON.parse(new TextDecoder().decode((await store.get(key))!)) as { title: string; content: unknown };
const newTask = async (userId: string) => (await e.t.db.insert(tasks).values({ userId, title: '문서', status: 'running' }).returning({ id: tasks.id }))[0]!.id;

describe('문서 도구', () => {
  it('풀이기나 작업 컴퓨터가 없는 서버에는 도구가 없다', async () => {
    for (const env of [{ LAUNCHER_URL: ENV.LAUNCHER_URL }, { EXTRACTOR_URL: ENV.EXTRACTOR_URL }]) {
      const off = { list: [documentFeatureOf(env, fakeExtractor)], deps };
      const ctx = { userId: crypto.randomUUID(), messageId: crypto.randomUUID(), userText: '' };
      expect((await loadChatTools(off, ctx)).tools).toEqual({});
      expect((await loadTaskTools(off, { userId: ctx.userId, taskId: crypto.randomUUID() })).tools).toEqual({});
    }
  });

  it('대화에서 부르면 작업에 넘기고, 작업이 파일·보관함 행·파일 카드를 남긴다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '회의 안건 워드로 만들어 줘' }, clientId: crypto.randomUUID() });
    await createTurnRunner(scripted.router, { features, computerQueue: e.queues.computerQueue })({ db: e.t.db, redis: e.redis }, userId, message.id);
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect((task!.handoff as Handoff).calls.map((c) => c.name)).toEqual(['make_document']);
    expect(await rows(userId)).toEqual([]);

    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), store, features }, task!.id);
    const [row] = await rows(userId);
    expect(row).toMatchObject({ taskId: task!.id, name: '회의_안건.docx', document: { format: 'docx', title: '회의 안건', lang: 'ko', content: CONTENT } });
    expect((await stored(row!.objectKey)).content).toEqual(CONTENT);
    const bubbles = await e.t.db.select().from(messages).where(eq(messages.userId, userId));
    expect(bubbles.filter((m) => m.kind === 'file').map((m) => m.body)).toMatchObject([{ artifactId: row!.id }]);
  });

  it('일본어 제목이 파일 이름이 되고, 남길 글자가 없는 제목도 `file` 이 되지 않는다', async () => {
    const userId = await newSettingUser(e);
    for (const title of ['引っ越しの準備リスト', '🎉']) {
      const tools = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
      await tools.run({ ...MAKE, input: { ...MAKE.input, title } });
    }
    expect((await rows(userId)).map((r) => r.name)).toEqual(['引っ越しの準備リスト.docx', '문서.docx']);
  });

  it('밑줄로 이은 제목은 문서 안에서 띄어 쓰고 파일 이름은 그대로다', async () => {
    const userId = await newSettingUser(e);
    for (const title of ['3분기_회의_안건', 'my_var 정리']) {
      const tools = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
      await tools.run({ ...MAKE, input: { ...MAKE.input, title } });
    }
    const made = await rows(userId);
    expect(made.map((r) => r.name)).toEqual(['3분기_회의_안건.docx', 'my_var_정리.docx']);
    expect(await Promise.all(made.map(async (r) => (await stored(r.objectKey)).title))).toEqual(['3분기 회의 안건', 'my_var 정리']);
  });

  it('고친 파일은 원래 문서를 읽은 뒤에만 번호를 붙여 새로 만든다', async () => {
    const userId = await newSettingUser(e);
    const first = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
    await first.run(MAKE);
    const [base] = await rows(userId);

    const later = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
    const edit = { id: 'e', name: 'make_document', input: { format: 'docx', title: '새 제목', content: CONTENT, baseId: base!.id } };
    expect(await later.run(edit)).toMatchObject({ ok: false });
    expect(await rows(userId)).toHaveLength(1);

    const call = { id: 'r', name: 'read_document', input: { id: base!.id } };
    const read = await later.run(call);
    expect(read.text).toContain('会議の議題');
    const seen: ModelMessage[] = [toolResultMessage([{ call, text: read.text, ok: true }])];
    expect(await later.run(edit, seen)).toMatchObject({ ok: true });
    const all = await rows(userId);
    expect(all.map((r) => r.name)).toEqual(['회의_안건.docx', '회의_안건-2.docx']);
    expect((await stored(all[1]!.objectKey)).title).toBe('새 제목');
    expect((await stored(all[0]!.objectKey)).title).toBe('회의 안건');
  });

  it('이어 붙이면 같은 파일이 늘고, 2만 자를 넘는 호출은 파일을 남기지 않는다', async () => {
    const userId = await newSettingUser(e);
    const tools = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
    const long = { blocks: [{ type: 'paragraph', text: '가'.repeat(20_001) }] };
    expect(await tools.run({ ...MAKE, input: { ...MAKE.input, content: long } })).toMatchObject({ ok: false, label: '문서를 만들지 못했어요' });
    expect(await rows(userId)).toEqual([]);

    const sheet = (...names: string[]) => ({ sheets: [{ name: '표', rows: [['이름'], ...names.map((n) => [n])] }] });
    await tools.run({ id: 'x', name: 'make_document', input: { format: 'xlsx', title: '명단', content: sheet('가') } });
    const [row] = await rows(userId);
    expect(await tools.run({ id: 'a', name: 'append_document', input: { id: row!.id, content: sheet('나') } })).toMatchObject({ ok: true });
    expect((await stored(row!.objectKey)).content).toEqual(sheet('가', '나'));
    expect(await rows(userId)).toHaveLength(1);
  });

  it('이어 붙일 때도 표시를 갱신하고, 한번 붙은 표시는 남는다', async () => {
    const userId = await newSettingUser(e);
    const taskId = await newTask(userId);
    const tools = await loadTaskTools(features, { userId, taskId });
    await tools.run(MAKE);
    const [row] = await rows(userId);
    const append = { id: 'a', name: 'append_document', input: { id: row!.id, content: CONTENT } };
    await e.t.db.update(tasks).set({ tainted: true, pcRead: true }).where(eq(tasks.id, taskId));
    await tools.run(append);
    expect((await rows(userId))[0]).toMatchObject({ tainted: true, pcRead: true });
    await e.t.db.update(tasks).set({ tainted: false, pcRead: false }).where(eq(tasks.id, taskId));
    await tools.run(append);
    expect((await rows(userId))[0]).toMatchObject({ tainted: true, pcRead: true });
  });

  it('지운 문서는 내용도 비우고, 최근 문서·읽기·고치기·이어 붙이기에 나오지 않는다', async () => {
    const userId = await newSettingUser(e);
    const tools = await loadTaskTools(features, { userId, taskId: await newTask(userId) });
    await tools.run(MAKE);
    const [row] = await rows(userId);
    expect(await deleteArtifact({ db: e.t.db, redis: e.redis, store }, userId, row!.id, new Date())).toBe(true);
    expect((await rows(userId))[0]!.document).toBeNull();

    const chat = await loadChatTools(features, { userId, messageId: crypto.randomUUID(), userText: '' });
    expect(chat.guides.join('\n')).not.toContain(row!.id);
    expect(await tools.run({ id: 'r', name: 'read_document', input: { id: row!.id } })).toMatchObject({ ok: false });
    expect(await tools.run({ id: 'a', name: 'append_document', input: { id: row!.id, content: CONTENT } })).toMatchObject({ ok: false });
  });

  it('이어 붙이는 사이에 지운 문서는 내용도 객체도 되살리지 않는다', async () => {
    const userId = await newSettingUser(e);
    const taskId = await newTask(userId);
    await (await loadTaskTools(features, { userId, taskId })).run(MAKE);
    const [row] = await rows(userId);
    const deleting = (async (_: unknown, init?: RequestInit) => {
      await deleteArtifact({ db: e.t.db, redis: e.redis, store }, userId, row!.id, new Date());
      return new Response(String(init!.body));
    }) as typeof fetch;
    const tools = await loadTaskTools({ list: [documentFeatureOf(ENV, deleting)], deps }, { userId, taskId });
    expect(await tools.run({ id: 'a', name: 'append_document', input: { id: row!.id, content: CONTENT } })).toMatchObject({ ok: false });
    expect((await rows(userId))[0]!.document).toBeNull();
    expect(await store.get(row!.objectKey)).toBeFalsy();
  });

  it('대화에는 표시 있는 문서의 이름을 싣지 않고 표시도 붙이지 않는다. 읽으면 작업에 붙는다', async () => {
    const userId = await newSettingUser(e);
    await (await loadTaskTools(features, { userId, taskId: await newTask(userId) })).run(MAKE);
    const [row] = await rows(userId);
    await e.t.db.update(artifacts).set({ tainted: true }).where(eq(artifacts.id, row!.id));

    const chat = await loadChatTools(features, { userId, messageId: crypto.randomUUID(), userText: '' });
    expect(chat.guides.join('\n')).toContain(`[문서 ${row!.id}] (docx)`);
    expect(chat.guides.join('\n')).not.toContain(row!.name);
    expect(chat.marks.tainted).toBe(false);

    const taskId = await newTask(userId);
    await (await loadTaskTools(features, { userId, taskId })).run({ id: 'r', name: 'read_document', input: { id: row!.id } });
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!.tainted).toBe(true);
  });

  it('첨부한 파일은 새 파일로 고치고 원래 파일은 두며, 못 찾는 글은 파일을 남기지 않는다', async () => {
    const userId = await newSettingUser(e);
    const editing = (async (_: unknown, init?: RequestInit) => {
      const { file, edits } = JSON.parse(String(init!.body)) as { file: string; edits: Array<{ find: string; replace: string }> };
      const text = Buffer.from(file, 'base64').toString();
      if (!text.includes(edits[0]!.find)) return Response.json({ failed: 'not_found', at: 1 });
      return new Response(new TextEncoder().encode(text.replace(edits[0]!.find, edits[0]!.replace)), { headers: { 'content-type': 'application/octet-stream' } });
    }) as typeof fetch;
    const attach = async (name: string) => {
      const objectKey = `test/${userId}/${name}`;
      await store.put(objectKey, new TextEncoder().encode('회의는 3시'), 'application/octet-stream');
      return (await e.t.db.insert(artifacts).values({ userId, name, mime: 'application/octet-stream', size: 1, objectKey, clientId: crypto.randomUUID() }).returning())[0]!;
    };
    const base = await attach('안내.hwpx');
    const taskId = await newTask(userId);
    const tools = await loadTaskTools({ list: [documentFeatureOf(ENV, editing)], deps }, { userId, taskId });
    const call = (fileId: string, find: string) => ({ id: 'e', name: 'edit_document', input: { fileId, edits: [{ type: 'replace_text', find, replace: '4시' }] } });

    expect(await tools.run(call(base.id, '없는 글'))).toMatchObject({ ok: false, label: '문서를 고치지 못했어요' });
    expect(await tools.run(call((await attach('계약.pdf')).id, '3시'))).toMatchObject({ ok: false });
    expect(await tools.run(call(base.id, '3시'))).toMatchObject({ ok: true, label: '문서를 고쳤어요' });
    // 같은 작업을 다시 돌려도 한 벌이다.
    expect(await tools.run(call(base.id, '3시'))).toMatchObject({ ok: true });

    const all = await rows(userId);
    const edited = all.filter((r) => r.taskId === taskId);
    expect(edited.map((r) => r.name)).toEqual(['안내-2.hwpx']);
    expect(edited[0]).toMatchObject({ tainted: true, mime: 'application/haansofthwpx' });
    expect(new TextDecoder().decode((await store.get(edited[0]!.objectKey))!)).toBe('회의는 4시');
    expect(new TextDecoder().decode((await store.get(base.objectKey))!)).toBe('회의는 3시');
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!.tainted).toBe(true);
    const chat = await loadChatTools(features, { userId, messageId: crypto.randomUUID(), userText: '' });
    expect(chat.guides.join('\n')).toContain(edited[0]!.id);
  });
});
