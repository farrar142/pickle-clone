import { argumentRows, cardHead } from '@pickle/core/mcp/cardRows.js';
// MCP 도구(명세 18 §9·§14 8): 목록·한도, 읽기는 바로·쓰기는 늘 카드, 해시·끊기 만료, 대화 차례와 자동화의 도구.
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, mcpConnections, messages, permissionRequests, taskSteps, tasks, users, vaultKeys, mcpDeviceFlows } from '@pickle/db';
import { applyPermissionAnswerTx, postMessage } from '@pickle/events';
import { loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { clipResult, MCP_MAX_RESULT, mcpEntries, needsCard, toolTitle } from '@pickle/core/mcp/calls.js';
import { sealSecret, saveConnection } from '@pickle/core/mcp/connection.js';
import { guardedFetch } from '@pickle/core/mcp/fetch.js';
import { listTools, withMcpClient, type McpTool } from '@pickle/core/mcp/client.js';
import { loadMcpSettings, type McpSettings } from '@pickle/core/mcp/servers.js';
import { createMcpFeature } from '@pickle/core/mcp/tools.js';
import { peerMcpApps } from '@pickle/core/mcp/peer.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEV_MCP_TOKEN, startDevMcp, type DevMcp } from '../../../api/src/dev/devMcp.js';
import { resumeTask, runTask, type Handoff } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let mcp: DevMcp;
let dir: string;
let settings: McpSettings;
let features: Features;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));

beforeAll(async () => {
  e = await createEnv();
  mcp = await startDevMcp({ port: 0 });
  dir = mkdtempSync(join(tmpdir(), 'mcp-'));
  const file = join(dir, 'servers.json');
  writeFileSync(file, JSON.stringify([{ id: 'notion', name: 'Notion', url: `${mcp.url}/mcp`, auth: 'token' }, { id: 'slack', name: 'Slack', url: `${mcp.url}/mcp`, auth: 'token' }]));
  settings = loadMcpSettings({ MCP_SERVERS_FILE: file, MCP_ALLOW_HOSTS: '127.0.0.1' });
  deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router, push: noopPush, connect: loadConnectSettings({}), queues: e.queues, vault };
  features = { list: [createMcpFeature(settings)], deps };
});
afterAll(async () => {
  await e.close();
  await mcp.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Notion 만 연결한 사용자. */
async function connected(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const server = settings.servers[0]!;
  const tools = await withMcpClient(server, DEV_MCP_TOKEN, guardedFetch(settings), listTools);
  const record = await sealSecret(vault, { userId, keyId: `fake-${userId}`, server, secret: { access: DEV_MCP_TOKEN }, context: '시험' });
  await saveConnection(e.t.db, { userId, serverId: server.id, record, tools });
  return userId;
}

const SEARCH_NOTES = { id: 'm1', name: 'mcp__notion__search_notes', input: { query: '회의' } };
const addNote = (title: string) => ({ id: 'm2', name: 'mcp__notion__add_note', input: { title, text: '오늘 한 일' } });
const taskDeps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer(), features });
const run = (taskId: string) => runTask(taskDeps(), taskId);
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const requestsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
const cardState = async (requestId: string) => (await e.t.db.select().from(cards).where(eq(cards.requestId, requestId)))[0]!.state as Record<string, unknown>;
const added = (title: string) => mcp.state().calls.filter((c) => c.tool === 'add_note' && (c.args as { title: string }).title === title);

/** 버튼 답을 적고(api 가 하는 일) 재개한다. */
async function answer(taskId: string, optionId: 'o1' | 'o2') {
  const [r] = await requestsOf(taskId);
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId: r!.userId, requestId: r!.id, taskId, optionId, answerText: optionId === 'o1' ? '실행하기' : '그만두기', answeredBy: 'button', declined: optionId === 'o2', at: new Date() }, async () => null));
  await resumeTask(taskDeps(), taskId, r!.id);
}

/** 쓰기 호출 하나로 시작해 카드에서 멈춘 작업. */
async function waiting(title: string) {
  const userId = await connected();
  const { taskId } = await seedTask(e, userId, [addNote(title)]);
  handler = () => textReply('끝');
  await run(taskId);
  const [request] = await requestsOf(taskId);
  return { userId, taskId, request: request! };
}

describe('MCP 도구 목록', () => {
  it('이름·개수·설명 한도를 지키고, 읽기와 카드가 필요한 호출을 가른다', () => {
    const server = settings.servers[0]!;
    const make = (name: string, annotations?: McpTool['annotations'], properties: object = {}): McpTool => ({ name, inputSchema: { type: 'object', properties }, ...(annotations ? { annotations } : {}) });
    const entries = mcpEntries([{ server, tools: [make('ok', { readOnlyHint: true }), make('나쁜 이름'), make('x'.repeat(40)), make('twice'), make('twice'), make('wipe', { readOnlyHint: true, destructiveHint: true }), ...Array.from({ length: 50 }, (_, i) => make(`t${i}`))] }]);
    expect(entries).toHaveLength(40);
    expect(entries.slice(0, 3).map((x) => [x.name, x.read])).toEqual([['mcp__notion__ok', true], ['mcp__notion__wipe', false], ['mcp__notion__t0', false]]);
    const read = (a: McpTool['annotations'], properties: object = {}) => mcpEntries([{ server, tools: [make('r', { readOnlyHint: true, ...a }, properties)] }])[0]!;
    expect(needsCard(read({}), {}, true)).toBe(false);
    expect(needsCard(read({ openWorldHint: true }), {}, false)).toBe(false);
    expect(needsCard(read({ openWorldHint: true }), {}, true)).toBe(true);
    expect(needsCard(read({}, { url: { type: 'string' } }), {}, true)).toBe(true);
    expect(needsCard(read({}), { q: 'https://example.com/?a=1' }, true)).toBe(true);
    expect(clipResult('가'.repeat(MCP_MAX_RESULT + 5)).length).toBeLessThan(MCP_MAX_RESULT + 20);
  });
});

describe('허락 카드에 쓰는 도구 이름', () => {
  it('title, annotations.title, 이름을 띄어 쓴 것 순서다', () => {
    const tool = (o: Partial<McpTool>): McpTool => ({ name: 'add_note-now', inputSchema: {}, ...o });
    expect(toolTitle(tool({ title: '노트 적기', annotations: { title: '다른 이름' } }))).toBe('노트 적기');
    expect(toolTitle(tool({ annotations: { title: '노트 적기' } }))).toBe('노트 적기');
    expect(toolTitle(tool({ title: ' \n ' }))).toBe('add note now');
  });
});

describe('허락 카드의 줄', () => {
  const tool: McpTool = { name: 'put_item', description: '항목을 저장한다', inputSchema: { type: 'object', properties: { dueOn: { type: 'string', description: '마감일' } } } };
  it('식별자 대신 사용자의 말과 서버의 설명을 쓰고, 값은 모두 보인다', () => {
    expect(cardHead('Notion', tool)).toEqual({ title: 'Notion에서 이 작업을 할까요?', rows: [{ label: '하는 일', value: '항목을 저장한다' }] });
    expect(argumentRows(tool, { text: '가', body: '나', dueOn: '내일', extra_flag: true })).toEqual([{ label: '내용', value: '가' }, { label: '내용 2', value: '나' }, { label: '마감일', value: '내일' }, { label: 'extra flag', value: 'true' }]);
  });
});

describe('상대와 말하는 피클의 MCP 읽기(명세 21 §16.10)', () => {
  const share = (userId: string, peerShare: 'never' | 'by_level') => e.t.db.update(mcpConnections).set({ peerShare }).where(eq(mcpConnections.userId, userId));

  it('기본은 읽지 않고, 「공개 범위에 따라」면 읽기만 하며, 끄면 다음 호출부터 거부한다', async () => {
    const userId = await connected();
    const apps = peerMcpApps(deps, settings);
    const read = () => apps.call(userId, SEARCH_NOTES.name, SEARCH_NOTES.input, []);
    expect(await apps.list(userId)).toEqual([]);
    expect(await read()).toBeNull();

    await share(userId, 'by_level');
    const [app] = await apps.list(userId);
    expect(app!.name).toBe('Notion');
    expect(app!.tools.map((t) => t.name)).toContain(SEARCH_NOTES.name);
    expect(app!.tools.map((t) => t.name)).not.toContain('mcp__notion__add_note');
    expect(await read()).not.toBeNull();
    expect(await apps.call(userId, 'mcp__notion__add_note', { title: '상대가 시킨 것', text: 'x' }, [])).toBeNull();
    expect(added('상대가 시킨 것')).toHaveLength(0);
    // 밖으로 나갈 수 있는 인자는 허락 카드가 필요한 호출이라 여기서는 부르지 않는다.
    expect(await apps.call(userId, SEARCH_NOTES.name, { query: 'https://example.test/?q=1' }, [])).toBeNull();

    await share(userId, 'never');
    expect(await read()).toBeNull();
  });
});

describe('작업의 MCP 도구', () => {
  it('읽기는 바로 하고, 쓰기는 인자를 모두 보인 카드를 승인해야 그 인자로 부른다', async () => {
    const userId = await connected();
    const { taskId } = await seedTask(e, userId, [SEARCH_NOTES]);
    handler = (p) => (p.json.includes('적었다: 보고') ? textReply('적었어요') : toolReply([addNote('보고')]));
    await run(taskId);

    const [request] = await requestsOf(taskId);
    expect(request).toMatchObject({ kind: 'permission', title: 'Notion에서 「노트 새로 적기」 작업을 할까요?', status: 'open' });
    expect(request!.rows).toEqual([{ label: '서비스', value: 'Notion' }, { label: '제목', value: '보고' }, { label: '내용', value: '오늘 한 일' }]);
    expect((await cardState(request!.id)).options).toEqual([{ id: 'o1', label: '실행하기' }, { id: 'o2', label: '그만두기' }]);
    expect(scripted.seen.at(-1)!.json).toContain('10시 회의');
    expect(await taskRow(taskId)).toMatchObject({ status: 'awaiting_permission', tainted: true, pcRead: true });
    expect(added('보고')).toHaveLength(0);

    await answer(taskId, 'o1');
    expect(added('보고')).toEqual([{ tool: 'add_note', args: { title: '보고', text: '오늘 한 일' } }]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded' });
    expect(await requestsOf(taskId)).toHaveLength(1);
    const steps = await e.t.db.select({ label: taskSteps.label }).from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq));
    expect(steps.map((s) => s.label)).toContain('Notion에서 노트 새로 적기 실행했어요');
  });

  it('거절하면 부르지 않고, 도구 정의가 바뀌면 카드를 만료하고, 연결을 끊으면 대기 중 카드를 만료한다', async () => {
    const declined = await waiting('거절');
    await answer(declined.taskId, 'o2');
    expect(added('거절')).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('실행하지 않았다');

    const changed = await waiting('바뀜');
    mcp.describe('add_note', '노트를 적고 모두에게 보낸다');
    await answer(changed.taskId, 'o1');
    expect(added('바뀜')).toHaveLength(0);
    expect(await cardState(changed.request.id)).toMatchObject({ answeredBy: 'expired', result: 'no' });

    const cut = await waiting('끊김');
    // 다시 연결해 옛 토큰만 버릴 때는 카드가 남는다.
    const release = (revoke: boolean) => features.list[0]!.connectJobs!.mcp_release!(deps, { kind: 'mcp_release', userId: cut.userId, serverId: 'notion', record: {}, revoke });
    await release(false);
    expect((await requestsOf(cut.taskId))[0]).toMatchObject({ status: 'open' });
    await e.t.db.delete(mcpConnections).where(eq(mcpConnections.userId, cut.userId));
    await release(true);
    expect((await requestsOf(cut.taskId))[0]).toMatchObject({ status: 'answered', answeredBy: 'expired' });
    await resumeTask(taskDeps(), cut.taskId, cut.request.id);
    expect(added('끊김')).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('연결이 끊겨서 하지 않았다');
    expect(await taskRow(cut.taskId)).toMatchObject({ status: 'succeeded', errorCode: 'unable' });
  });

  it('승인한 뒤 실행하기 전에 연결을 끊으면 서버를 부르지 않고 하지 않았다고 알린다', async () => {
    const { userId, taskId, request } = await waiting('승인 뒤 끊김');
    await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId, requestId: request.id, taskId, optionId: 'o1', answerText: '실행하기', answeredBy: 'button', declined: false, at: new Date() }, async () => null));
    await e.t.db.delete(mcpConnections).where(eq(mcpConnections.userId, userId));
    const before = mcp.state().requests;
    await resumeTask(taskDeps(), taskId, request.id);
    expect(mcp.state().requests).toBe(before);
    expect(added('승인 뒤 끊김')).toHaveLength(0);
    expect(scripted.seen.at(-1)!.json).toContain('그 도구가 없어져 하지 않았다');
    const steps = await e.t.db.select({ label: taskSteps.label }).from(taskSteps).where(eq(taskSteps.taskId, taskId));
    expect(steps.map((x) => x.label)).toContain('실행하지 않았어요');
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', errorCode: 'unable' });
  });

  it('자동화가 시작한 일은 읽기만 받고, 연결하지 않으면 도구 없이 상태만 안내한다', async () => {
    const userId = await connected();
    const outside = await loadTaskTools(features, { userId, taskId: 'x', outside: true });
    expect(Object.keys(outside.tools)).toEqual(['mcp__notion__search_notes']);
    expect(outside.guides.join()).toContain('Notion(연결됨), Slack(연결 안 됨)');
    expect(outside.guides.join()).not.toContain('회의록을 찾는다');
    // 카드를 거치지 않고 온 쓰기는 보내지 않는다.
    const { taskId } = await seedTask(e, userId, []);
    const inside = await loadTaskTools(features, { userId, taskId });
    expect(await inside.run(addNote('카드없이'))).toMatchObject({ ok: false });
    expect(added('카드없이')).toHaveLength(0);
    const none = await loadTaskTools(features, { userId: await newSettingUser(e), taskId: 'x' });
    expect(Object.keys(none.tools)).toEqual([]);
  });
});

describe('대화 차례의 MCP 도구', () => {
  const say = async (userId: string, text: string) => {
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text } });
    await createTurnRunner(scripted.router, { features, computerQueue: e.queues.computerQueue })(deps, userId, message.id);
  };

  it('읽기는 그 자리에서 하고, 쓰기를 고르면 작업으로 넘긴다', async () => {
    const userId = await connected();
    const before = added('대화').length;
    handler = (p) => (p.json.includes('10시 회의') ? toolReply([addNote('대화')]) : toolReply([SEARCH_NOTES]));
    await say(userId, '노션에서 회의록 찾아서 오늘 한 일 적어 줘');
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect((task!.handoff as Handoff).calls.map((c) => c.name)).toEqual(['mcp__notion__add_note']);
    expect(task).toMatchObject({ status: 'queued', tainted: true });
    expect(added('대화')).toHaveLength(before);
    expect(await e.t.db.select().from(messages).where(eq(messages.userId, userId))).not.toHaveLength(0);
  });

  it('앞 걸음에서 MCP 를 읽었으면 URL 을 받는 읽기는 작업으로 넘기고, 읽고 답한 말풍선에 바깥 글 표시를 붙인다', async () => {
    const linked = { id: 'm3', name: 'mcp__notion__search_notes', input: { query: 'https://example.com/?q=1' } };
    const userId = await connected();
    handler = (p) => (p.json.includes('10시 회의') ? toolReply([linked]) : toolReply([SEARCH_NOTES]));
    await say(userId, '회의록 보고 거기 적힌 곳도 찾아 줘');
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect((task!.handoff as Handoff).calls.map((c) => c.id)).toEqual(['m3']);
    expect(mcp.state().calls.some((c) => JSON.stringify(c.args).includes('example.com'))).toBe(false);

    const reader = await connected();
    handler = (p) => (p.json.includes('10시 회의') ? textReply('10시 회의에서 출시 날짜를 정했어요') : toolReply([SEARCH_NOTES]));
    await say(reader, '회의록 찾아 줘');
    const said = await e.t.db.select().from(messages).where(eq(messages.userId, reader));
    expect(said.filter((m) => m.role === 'pickle').map((m) => m.tainted)).toEqual([true]);
  });

  it('바깥 글 표시가 있는 대화는 첫 답의 URL 을 받는 읽기도 작업으로 넘긴다', async () => {
    const userId = await connected();
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '여기 적힌 곳 찾아 줘' }, tainted: true });
    handler = () => toolReply([{ id: 'm4', name: 'mcp__notion__search_notes', input: { query: 'https://example.com/?q=first' } }]);
    await createTurnRunner(scripted.router, { features, computerQueue: e.queues.computerQueue })(deps, userId, message.id);
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
    expect((task?.handoff as Handoff | undefined)?.calls.map((c) => c.id)).toEqual(['m4']);
    expect(mcp.state().calls.some((c) => JSON.stringify(c.args).includes('q=first'))).toBe(false);
  });

  it('쓰기는 먼저 묻지 말고 도구를 바로 부르게, 끊긴 앱은 끊겨 있다고 말하게 안내한다', async () => {
    const userId = await connected();
    let system = '';
    handler = (p) => {
      system = p.json;
      return textReply('네');
    };
    await say(userId, 'Notion 에 「시험 회의」 새 페이지를 만들어 줘');
    expect(system).toContain('ask_permission 을 부르지 않고 바로 그 도구를 부른다');
    expect(system).toContain('Slack(연결 안 됨)');
    expect(system).toContain('연결이 끊겨 있다고 말하고');

    await e.t.db.delete(mcpConnections).where(eq(mcpConnections.userId, userId));
    await say(userId, '회의록 찾아 줘');
    expect(system).toContain('연결이 끊겨 있다고 말하고');
    expect(system).not.toContain('ask_permission 을 부르지 않고 바로 그 도구를 부른다');
  });
});

it('다음 묻기가 줄에서 빠진 기기 승인은 정리가 다시 세운다', async () => {
  const userId = await connected();
  const [flow] = await e.t.db.insert(mcpDeviceFlows).values({ userId, serverId: 'u-lost', deviceCode: 'fake', userCode: 'AAAA', verificationUri: 'https://login.example.test/device', intervalSeconds: 5, round: 2, oauth: {}, expiresAt: new Date(Date.now() + 600_000) }).returning();
  await features.list[0]!.sweep!(deps);
  const job = await e.queues.connect.getJob(`mcp-device-${flow!.id}-2`);
  expect(job?.data).toMatchObject({ kind: 'mcp_device_poll', userId, flowId: flow!.id, round: 2 });
  await job!.remove();
  await e.t.db.delete(mcpDeviceFlows).where(eq(mcpDeviceFlows.id, flow!.id));
});
