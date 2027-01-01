// 드라이브 도구(명세 21 §16.35). 구글과 풀이기는 가짜 서버만 쓴다.
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { artifacts, connectFlows, connections, messages, tasks, vaultKeys } from '@pickle/db';
import { loadConnectSettings } from '@pickle/protocol';
import { MemoryStore } from '@pickle/storage';
import { FakeSecretVault } from '@pickle/vault/testing';
import { loadChatTools, loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { createDriveFeature } from '@pickle/core/connect/driveTools.js';
import { devDrive } from '../../../api/src/dev/devGoogle/drive.js';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const vault = new FakeSecretVault();
const store = new MemoryStore();
const clock = new Date();
// 고치기는 글을 바꾸는 가짜 풀이기다.
const editing = (async (_: unknown, init?: RequestInit) => {
  const { file, edits } = JSON.parse(String(init!.body)) as { file: string; edits: Array<{ find: string; replace: string }> };
  const text = Buffer.from(file, 'base64').toString().replace(edits[0]!.find, edits[0]!.replace);
  return new Response(new TextEncoder().encode(text), { headers: { 'content-type': 'application/octet-stream' } });
}) as typeof fetch;

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
let features: Features;

const settings = (on: boolean) =>
  loadConnectSettings({
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
    ...(on ? { GOOGLE_DRIVE_ENABLED: '1', DRIVE_API_URL: google.url } : {}),
  });

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, connect: settings(true), queues: e.queues, vault, store, push: undefined as never };
  features = { list: [createDriveFeature({ EXTRACTOR_URL: 'http://extractor.test' }, editing)], deps };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

async function connected(grant: string[]): Promise<{ userId: string; account: string; connectionId: string; taskId: string }> {
  const userId = await newSettingUser(e);
  const account = `${userId}@example.com`;
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const verifier = `verifier-${Math.random()}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', account], ['decision', 'allow'], ...grant.map((g) => ['grant', g]),
  ]).toString();
  const res = await fetch(url, { redirect: 'manual' });
  const code = new URL(res.headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${Math.random()}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), connectionId: null, codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  const [row] = await e.t.db.select().from(connections).where(eq(connections.userId, userId));
  const [task] = await e.t.db.insert(tasks).values({ userId, title: '드라이브', status: 'running' }).returning({ id: tasks.id });
  return { userId, account, connectionId: row!.id, taskId: task!.id };
}
const call = (name: string, input: object, id = crypto.randomUUID()) => ({ id, name, input });
const noteOf = (account: string) => devDrive(account)[0]!;

describe('드라이브 도구', () => {
  it('설정이 없거나 연결이 없거나 바깥 신호가 시작한 일에는 도구가 없고, 허락하지 않은 계정은 다시 연결하라고 한다', async () => {
    const { userId, taskId } = await connected(['mail', 'calendar']);
    const off = { list: features.list, deps: { ...deps, connect: settings(false) } };
    expect((await loadTaskTools(off, { userId, taskId })).tools).toEqual({});
    expect((await loadTaskTools(features, { userId, taskId, outside: true })).tools).toEqual({});
    expect((await loadChatTools(features, { userId: crypto.randomUUID(), messageId: crypto.randomUUID(), userText: '' })).tools).toEqual({});
    const tools = await loadTaskTools(features, { userId, taskId });
    const got = await tools.run(call('find_drive_files', {}));
    expect(got).toMatchObject({ ok: false });
    expect(got.text).toContain('다시 연결');
  });

  it('찾아 읽으면 작업에 바깥 글 표시가 붙고, 남의 연결의 파일은 읽지 못한다', async () => {
    const mine = await connected(['mail', 'calendar', 'drive']);
    const other = await connected(['mail', 'calendar', 'drive']);
    const tools = await loadTaskTools(features, { userId: mine.userId, taskId: mine.taskId });
    const found = await tools.run(call('find_drive_files', { query: '회의' }));
    expect(found.text).toContain(`fileId=${mine.connectionId}/d1`);
    expect((await tools.run(call('read_drive_file', { fileId: `${mine.connectionId}/d1` }))).text).toContain('안건: 예산');
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, mine.taskId)))[0]!.tainted).toBe(true);
    expect(await tools.run(call('read_drive_file', { fileId: `${other.connectionId}/d1` }))).toMatchObject({ ok: false });
  });

  it('먼저 묻기면 승인 없이는 올리지 않고, 승인한 호출은 한 번만 올린다', async () => {
    const me = await connected(['mail', 'calendar', 'drive']);
    const objectKey = `test/${me.userId}/보고.docx`;
    await store.put(objectKey, new TextEncoder().encode('보고'), 'application/octet-stream');
    const [art] = await e.t.db.insert(artifacts).values({ userId: me.userId, name: '보고.docx', mime: 'application/octet-stream', size: 6, objectKey, clientId: crypto.randomUUID() }).returning();
    const tools = await loadTaskTools(features, { userId: me.userId, taskId: me.taskId });
    const upload = call('upload_drive_file', { artifactId: art!.id });
    expect(await tools.run(upload)).toMatchObject({ ok: false });
    expect(devDrive(me.account)).toHaveLength(1);

    const card = (await tools.confirm(upload))!;
    expect(card.rows.map((r) => r.value)).toEqual(['보고.docx', me.account]);
    const approved = { ...card.pin, requestId: crypto.randomUUID() };
    expect(await tools.run(upload, [], approved)).toMatchObject({ ok: true });
    expect(await tools.run(upload, [], approved)).toMatchObject({ ok: true });
    expect(devDrive(me.account).map((f) => f.name)).toEqual(['회의 메모.txt', '보고.docx']);
  });

  it('고치기는 승인 뒤 파일이 달라졌으면 하지 않고, 허용이면 카드 없이 고친다', async () => {
    const me = await connected(['mail', 'calendar', 'drive']);
    Object.assign(noteOf(me.account), { name: '메모.docx' });
    const tools = await loadTaskTools(features, { userId: me.userId, taskId: me.taskId });
    const edit = () => call('edit_drive_file', { fileId: `${me.connectionId}/d1`, edits: [{ type: 'replace_text', find: '예산', replace: '일정' }] });

    const first = edit();
    const card = (await tools.confirm(first))!;
    noteOf(me.account).modifiedTime = new Date(0).toISOString();
    expect(await tools.run(first, [], { ...card.pin, requestId: crypto.randomUUID() })).toMatchObject({ ok: false });
    expect(noteOf(me.account).data.toString()).toContain('예산');

    await e.t.db.update(connections).set({ actions: { driveEdit: 'allow' } }).where(eq(connections.id, me.connectionId));
    const allowed = edit();
    expect(await tools.confirm(allowed)).toBeNull();
    expect(await tools.run(allowed)).toMatchObject({ ok: true });
    expect(noteOf(me.account).data.toString()).toContain('일정');
  });

  it('오피스 파일은 이전 판을 남기고 고치며, 드라이브 문서는 원본을 고치라고 말한 때만 덮어쓴다', async () => {
    const me = await connected(['mail', 'calendar', 'drive']);
    await e.t.db.update(connections).set({ actions: { driveEdit: 'allow' } }).where(eq(connections.id, me.connectionId));
    const file = noteOf(me.account);
    const edit = (overwrite: boolean) => call('edit_drive_file', { fileId: `${me.connectionId}/d1`, overwrite, edits: [{ type: 'replace_text', find: '예산', replace: '일정' }] });
    const ask = async (text: string) => {
      const [message] = await e.t.db.insert(messages).values({ userId: me.userId, role: 'user', kind: 'text', body: { text } }).returning({ id: messages.id });
      const [task] = await e.t.db.insert(tasks).values({ userId: me.userId, title: '드라이브', status: 'running', messageId: message!.id }).returning({ id: tasks.id });
      return loadTaskTools(features, { userId: me.userId, taskId: task!.id });
    };

    Object.assign(file, { name: '메모.docx' });
    const office = await ask('메모에서 예산을 일정으로 고쳐 줘');
    expect(await office.run(edit(false))).toMatchObject({ ok: true });
    expect(file.revisions).toMatchObject([{ id: 'r1', keepForever: true }]);
    expect(file.revisions![0]!.data.toString()).toContain('예산');

    Object.assign(file, { name: '메모', mimeType: 'application/vnd.google-apps.document', data: Buffer.from('예산') });
    const plain = await ask('메모에서 예산을 일정으로 고쳐 줘. 원본은 두고');
    expect(await plain.confirm(edit(true))).toBeNull();
    expect(await plain.run(edit(true))).toMatchObject({ ok: true });
    expect(file.data.toString()).toBe('예산');
    expect(devDrive(me.account).at(-1)).toMatchObject({ name: '메모 (2)', mimeType: 'application/vnd.google-apps.document' });

    const original = await ask('원본 메모를 바로 고쳐 줘');
    const call1 = edit(true);
    expect(await original.run(call1)).toMatchObject({ ok: false });
    const card = (await original.confirm(call1))!;
    expect(card.rows.at(-1)!.value).toContain('서식이 일부 빠질 수');
    expect(await original.run(call1, [], { ...card.pin, requestId: crypto.randomUUID() })).toMatchObject({ ok: true });
    expect(file.data.toString()).toBe('일정');
  });

  it('올리기가 답을 못 받으면 드라이브에서 다시 읽고, 그래도 모르면 모른다고 한다', async () => {
    const me = await connected(['mail', 'calendar', 'drive']);
    await e.t.db.update(connections).set({ actions: { driveUpload: 'allow' } }).where(eq(connections.id, me.connectionId));
    const objectKey = `test/${me.userId}/보고.docx`;
    await store.put(objectKey, new TextEncoder().encode('보고'), 'application/octet-stream');
    const [art] = await e.t.db.insert(artifacts).values({ userId: me.userId, name: '보고.docx', mime: 'application/octet-stream', size: 6, objectKey, clientId: crypto.randomUUID() }).returning();
    const tools = await loadTaskTools(features, { userId: me.userId, taskId: me.taskId });
    const real = fetch;
    /** 올리기 요청만 가로챈다. */
    const upload = async (answer: (send: () => Promise<Response>) => Promise<Response>) => {
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => (String(url).includes('/upload/') ? answer(() => real(url, init)) : real(url, init)));
      try {
        return await tools.run(call('upload_drive_file', { artifactId: art!.id }));
      } finally {
        spy.mockRestore();
      }
    };
    const cut = () => Promise.reject(new DOMException('timeout', 'TimeoutError'));

    const applied = await upload(async (send) => (await send(), cut()));
    expect(applied).toMatchObject({ ok: true, label: '드라이브에 올렸어요' });
    const unknown = await upload(cut);
    expect(unknown).toMatchObject({ ok: false, label: '드라이브에 올렸는지 확인하지 못했어요' });
    expect(unknown.text).toContain('확인하지 못했다');
    const refused = await upload(async () => new Response('{}', { status: 403 }));
    expect(refused).toMatchObject({ ok: false, label: '드라이브에 올리지 못했어요' });
  });

  it('드라이브를 끄면 도구가 사라진다', async () => {
    const me = await connected(['mail', 'calendar', 'drive']);
    expect((await e.t.db.select().from(connections).where(eq(connections.id, me.connectionId)))[0]!.driveOn).toBe(true);
    await e.t.db.update(connections).set({ driveOn: false }).where(eq(connections.id, me.connectionId));
    expect((await loadTaskTools(features, { userId: me.userId, taskId: me.taskId })).tools).toEqual({});
  });
});
