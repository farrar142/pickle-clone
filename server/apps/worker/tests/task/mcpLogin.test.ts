// MCP 서버에 로그인만 하는 연결 작업(명세 23 §6·§7): 가짜 MCP 의 로그인 화면을 지난 `code` 를 가로채 교환한다.
import { FakeVaultComputer } from '@pickle/computer/testing';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mcpConnections, mcpFlows, mcpUserServers, messages, permissionRequests, taskSteps, tasks, users, vaultKeys } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { openConnectTask } from '@pickle/core/mcp/connectTask.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { createMcpFeature } from '@pickle/core/mcp/tools.js';
import { newUserServerId } from '@pickle/core/mcp/userServers.js';
import { noopPush } from '@pickle/core/notify/push.js';
import { loadConnectSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
import { DEV_MCP_LOGIN, startDevMcp, type DevMcp } from '../../../api/src/dev/devMcp.js';
import type { ComputerSession, LoginScreen } from '../../src/computer/computer.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const REDIRECT = 'https://pickle.example.com/v1/mcp/callback';

/** 인가 주소를 여는 것까지 흉내 내는 컴퓨터. 로그인 화면의 되돌아오기는 시험이 [screen] 에 넘긴다. */
class LoginComputer extends FakeComputer {
  screen: LoginScreen | undefined;
  navigated: string[] = [];

  override async open(o: { taskId: string; login?: LoginScreen }): Promise<ComputerSession> {
    const session = await super.open(o);
    this.screen = o.login;
    // 카드는 지금 화면의 호스트로 만든다.
    const vault = new FakeVaultComputer();
    vault.page = { origin: 'https://dev-mcp.test', host: 'dev-mcp.test', topHost: 'dev-mcp.test', chain: ['dev-mcp.test'] };
    return { ...session, vault, navigate: async (url) => void this.navigated.push(url) };
  }
}

let e: Env;
let mcp: DevMcp;
let computer: LoginComputer;
let clock = 0;
const vault = new FakeSecretVault();
const prompts: Prompt[] = [];
const logged: string[] = [];
let handler: (p: Prompt) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p) => (prompts.push(p), handler(p)));

beforeAll(async () => {
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.map(String).join(' ')));
  e = await createEnv();
  mcp = await startDevMcp({ port: 0 });
});
afterAll(async () => {
  await e.close();
  await mcp.close();
  vi.restoreAllMocks();
});

const features = (): Features => {
  const settings = loadMcpSettings({ MCP_USER_ALLOW_HOSTS: '127.0.0.1', PUBLIC_BASE_URL: 'https://pickle.example.com' });
  const deps: FeatureDeps = { db: e.t.db, redis: e.redis, now: () => new Date(Date.now() + clock), router: scripted.router, push: noopPush, connect: loadConnectSettings({}), queues: e.queues, vault };
  return { list: [createMcpFeature(settings)], deps };
};
/** 카드를 기다리는 작업이 컴퓨터를 쥐지 않는다: 답은 새 job 이 잇는다. */
const taskDeps = () => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, features: features(), vault, permission: { maxHolding: 0 }, push: noopPush });

/** 가짜 로그인 화면을 사람이 하듯 지나 되돌아올 주소를 받는다. */
async function signIn(authorize: string): Promise<URL> {
  const ticketOf = (html: string) => /name="ticket" value="([^"]+)"/.exec(html)![1]!;
  const post = async (path: string, form: Record<string, string>) => (await fetch(new URL(path, authorize), { method: 'POST', body: new URLSearchParams(form) })).text();
  const first = await (await fetch(authorize)).text();
  const second = await post('/login/password', { ticket: ticketOf(first), username: DEV_MCP_LOGIN.username, password: DEV_MCP_LOGIN.password });
  const done = await post('/login/otp', { ticket: ticketOf(second), otp: DEV_MCP_LOGIN.otp });
  return new URL(/url=([^"]+)"/.exec(done)![1]!.replaceAll('&amp;', '&'));
}

/** 서버를 더하고 연결 작업을 연 사용자. */
async function opened(): Promise<{ userId: string; serverId: string; taskId: string }> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const serverId = newUserServerId();
  await e.t.db.insert(mcpUserServers).values({ id: serverId, userId, name: 'devlogin', url: `${mcp.url}/login/mcp` });
  const taskId = (await openConnectTask({ db: e.t.db, redis: e.redis, queues: e.queues }, { userId, serverId }))!;
  computer = new LoginComputer();
  computer.outcome = () => ({ ok: true, label: '화면을 읽었어요', text: '- textbox "아이디" [ref=e1]', pageUrl: 'https://dev-mcp.test/login/authorize' });
  prompts.length = 0;
  clock = 0;
  return { userId, serverId, taskId };
}

const READ = { id: 'r1', name: 'browser_read', input: {} };
const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const connectionsOf = (userId: string) => e.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
const flowsOf = (userId: string) => e.t.db.select().from(mcpFlows).where(eq(mcpFlows.userId, userId));
const stored = async (userId: string, taskId: string) =>
  JSON.stringify([
    await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq)),
    await e.t.db.select().from(messages).where(eq(messages.userId, userId)),
    await e.t.db.select({ resume: tasks.resume, handoff: tasks.handoff }).from(tasks).where(eq(tasks.id, taskId)),
  ]);

describe('연결 작업', () => {
  it('로그인 화면을 지나면 코드가 교환돼 연결되고, 인가 주소·code·토큰은 모델 입력·작업 기록·로그에 없고 토큰은 DB 에 평문으로 남지 않는다', async () => {
    const { userId, taskId } = await opened();
    let back!: URL;
    handler = async (p) => {
      if (!p.json.includes('"r1"')) return toolReply([READ]);
      const authorize = computer.navigated[0]!;
      back = await signIn(authorize);
      expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
      // 다른 `state` 와 하위 요청은 보내지도 받지도 않는다.
      const forged = new URL(back);
      forged.searchParams.set('state', 'someone-else');
      expect(computer.screen!.capture(forged.href, true)).toBe(true);
      expect(computer.screen!.capture(back.href, false)).toBe(true);
      expect(computer.screen!.capture(back.href, true)).toBe(true);
      const second = new URL(back);
      second.searchParams.set('code', 'second-code');
      expect(computer.screen!.capture(second.href, true)).toBe(true);
      return textReply('로그인했어요');
    };
    await runTask(taskDeps(), taskId);

    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect((await taskRow(taskId)).errorCode).toBeNull();
    expect(await flowsOf(userId)).toEqual([]);
    const code = back.searchParams.get('code')!;
    const state = back.searchParams.get('state')!;
    const seen = `${prompts.map((p) => p.json).join('\n')}\n${await stored(userId, taskId)}\n${logged.join('\n')}`;
    const { access, refresh } = mcp.state();
    expect([access.length, refresh.length]).not.toContain(0);
    for (const secret of [code, state, '/login/authorize?', ...access, ...refresh]) expect(seen).not.toContain(secret);
    const saved = JSON.stringify(await connectionsOf(userId));
    for (const secret of [...access, ...refresh]) expect(saved).not.toContain(secret);
  });

  it('연결 작업의 모델은 화면 읽기·누르기·입력과 로그인 카드 도구만 받는다', async () => {
    const { taskId } = await opened();
    handler = () => {
      const state = new URL(computer.navigated[0]!).searchParams.get('state')!;
      computer.screen!.capture(`${REDIRECT}?error=access_denied&state=${state}`, true);
      return textReply('못 하겠어요');
    };
    await runTask(taskDeps(), taskId);

    expect([...prompts[0]!.tools].sort()).toEqual(['browser_click', 'browser_read', 'browser_type', 'choose_login_method', 'request_access', 'request_code', 'request_login', 'vault_fill']);
  });

  it('카드를 기다리다 화면이 내려가고 두 시간 뒤에 답해도 새 흐름으로 연결되고, 옛 state 는 받지 않는다', async () => {
    const { userId, taskId } = await opened();
    const choose = { id: 'm1', name: 'choose_login_method', input: { methods: ['아이디', '구글'] } };
    handler = async (p) => {
      if (!p.json.includes('허락도 아니다')) return p.json.includes('"r1"') ? toolReply([choose]) : toolReply([READ]);
      const old = new URL(computer.navigated[0]!).searchParams.get('state')!;
      expect(computer.screen!.capture(`${REDIRECT}?code=late&state=${old}`, true)).toBe(true);
      const back = await signIn(computer.navigated[1]!);
      computer.screen!.capture(back.href, true);
      return textReply('로그인했어요');
    };
    await runTask(taskDeps(), taskId);
    expect(computer.closed).toEqual([taskId]);
    const [card] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));

    clock = 2 * 60 * 60_000;
    await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'button', optionId: 'o1', answerText: '아이디', answeredAt: new Date() }).where(eq(permissionRequests.id, card!.id));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await resumeTask(taskDeps(), taskId, card!.id);

    const [first, again] = computer.navigated.map((url) => new URL(url).searchParams.get('state'));
    expect(again).not.toBe(first);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect((await taskRow(taskId)).status).toBe('succeeded');
  });

  it('로그인 서버가 거절하고 돌려보내면 연결하지 않고 서버 줄을 지운다', async () => {
    const { userId, taskId } = await opened();
    handler = () => {
      const state = new URL(computer.navigated[0]!).searchParams.get('state')!;
      computer.screen!.capture(`${REDIRECT}?error=access_denied&state=${state}`, true);
      return textReply('거절됐어요');
    };
    await runTask(taskDeps(), taskId);

    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(await connectionsOf(userId)).toEqual([]);
    expect(await e.t.db.select().from(mcpUserServers).where(eq(mcpUserServers.userId, userId))).toEqual([]);
  });
});
