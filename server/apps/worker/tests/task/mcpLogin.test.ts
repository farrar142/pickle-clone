// MCP 서버에 로그인만 하는 연결 작업(명세 23 §6·§7): 가짜 MCP 의 로그인·동의 화면을 지난 `code` 를 가로채 교환한다.
// 가짜 컴퓨터는 지금 화면을 `shown` 으로 갖고, 누름이 관문을 지나면 그 화면의 `then` 이 일어난다.
import { FakeVaultComputer } from '@pickle/computer/testing';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, mcpConnections, mcpFlows, mcpUserServers, messages, pendingActions, permissionRequests, pickles, taskSteps, tasks, users, vaultItems, vaultKeys } from '@pickle/db';
import { applyPermissionAnswerTx, permissionChannel } from '@pickle/events';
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
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

const REDIRECT = 'https://pickle.example.com/v1/mcp/callback';
const JUDGE_HEAD = '자료는 MCP 서버를 연결하는 로그인 브라우저에서';
const TITLE = 'devlogin MCP 권한 허락';

interface Shown {
  url: string;
  names: string[];
  text: string;
  secretField?: boolean;
  unread?: boolean;
  around?: string;
  /** 누름이 나가면 일어나는 일. */
  then?: () => Promise<void> | void;
}

/** 인가 주소를 여는 것까지 흉내 내는 컴퓨터. 로그인 화면의 되돌아오기는 시험이 [screen] 에 넘긴다. */
class LoginComputer extends FakeComputer {
  screen: LoginScreen | undefined;
  navigated: string[] = [];
  /** 지금 입력 틀의 호스트. */
  host = 'dev-mcp.test';
  shown: Shown = { url: 'https://dev-mcp.test/login/authorize', names: ['로그인'], text: '- textbox "아이디"' };

  constructor() {
    super();
    this.outcome = () => ({ ok: true, label: '화면을 읽었어요', text: `${this.shown.text}\n- button "${this.shown.names[0]}" [ref=e1]`, pageUrl: this.shown.url });
    this.press = () => ({ names: this.shown.names, pick: false, role: 'button', around: this.shown.around ?? '', title: '', url: this.shown.url, cardField: false, secretField: this.shown.secretField === true, unread: this.shown.unread === true, headings: [], text: this.shown.text });
  }

  override async open(o: { taskId: string; login?: LoginScreen }): Promise<ComputerSession> {
    const session = await super.open(o);
    this.screen = o.login;
    // 카드는 지금 화면의 호스트로 만든다.
    const vault = new FakeVaultComputer();
    vault.page = { origin: `https://${this.host}`, host: this.host, topHost: this.host, chain: [this.host] };
    return {
      ...session,
      vault,
      navigate: async (url) => void this.navigated.push(url),
      run: async (tool, input, ctx) => {
        const out = await session.run(tool, input, ctx);
        if (tool === 'browser_click' && out.ok) await this.shown.then?.();
        return out;
      },
    };
  }

  get presses(): number {
    return this.runs.filter((r) => r.tool === 'browser_click').length;
  }
}

let e: Env;
let mcp: DevMcp;
let computer: LoginComputer;
let clock = 0;
let calls = 0;
const vault = new FakeSecretVault();
const prompts: Prompt[] = [];
const logged: string[] = [];
const call = (name: string, input: unknown = {}) => toolReply([{ id: `k${++calls}`, name, input }]);
const click = () => call('browser_click', { ref: 'e1' });
const grants = (account: string | null = DEV_MCP_LOGIN.username, more: object = {}) => () =>
  textReply(JSON.stringify({ grants: true, account, explain: { 'notes.read': '노트를 읽어요', 'admin.all': '전부 바꿔요' }, ...more }));
/** 작업의 모델과, 동의 화면을 읽는 모델. */
let model: (p: Prompt) => unknown = click;
let judge: () => unknown = grants();
const scripted = scriptedRouter((p) => (prompts.push(p), p.system.startsWith(JUDGE_HEAD) ? judge() : model(p)));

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
  const deps: FeatureDeps = { db: e.t.db, redis: e.redis, now: () => new Date(Date.now() + clock), router: scripted.router, push: noopPush, connect: loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic' }), queues: e.queues, vault };
  return { list: [createMcpFeature(settings)], deps };
};
/** `released`: 카드를 기다리는 작업이 컴퓨터를 쥐지 않아 답은 새 job 이 잇는다. `held`: 쥔 채 기다린다. */
const taskDeps = (mode: 'released' | 'held' = 'released') => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, features: features(), vault, permission: mode === 'released' ? { maxHolding: 0 } : {}, push: noopPush, lateRedirectMs: 20 });

/** 가짜 로그인·동의 화면을 사람이 하듯 지나 되돌아올 주소를 받는다. */
async function signIn(authorize: string): Promise<URL> {
  const ticketOf = (html: string) => /name="ticket" value="([^"]+)"/.exec(html)![1]!;
  const post = async (path: string, form: Record<string, string>) => (await fetch(new URL(path, authorize), { method: 'POST', body: new URLSearchParams(form) })).text();
  const ticket = ticketOf(await (await fetch(authorize)).text());
  await post('/login/password', { ticket, username: DEV_MCP_LOGIN.username, password: DEV_MCP_LOGIN.password });
  await post('/login/otp', { ticket, otp: DEV_MCP_LOGIN.otp });
  const done = await post('/login/consent', { ticket, decision: 'allow' });
  return new URL(/url=([^"]+)"/.exec(done)![1]!.replaceAll('&amp;', '&'));
}
/** 지금 연 흐름이 로그인 서버에서 돌아온다. */
const redirect = async () => {
  const back = await signIn(computer.navigated.at(-1)!);
  computer.screen!.capture(back.href, true);
};

const consentText = (account: string) => `- heading "Dev MCP 권한"\n- paragraph: ${account} 계정으로 로그인했어요.\n- paragraph: Pickle 이 다음 권한을 요청합니다.\n- listitem: 노트 읽기 (notes.read)\n- listitem: 노트 쓰기 (notes.write)`;
const consentScreen = (account: string = DEV_MCP_LOGIN.username, names = ['허용']): Shown => ({ url: 'https://dev-mcp.test/login/consent', names, text: consentText(account), then: redirect });
/** 누름 관문이 보지 않는 화면: 비밀번호 칸이 있고 허용 꼴 단추도 권한 줄도 없다. */
const passwordScreen: Shown = { url: 'https://dev-mcp.test/login/authorize', names: ['로그인'], text: '- textbox "아이디"\n- textbox "비밀번호"', secretField: true, then: redirect };

/** 서버를 더하고 연결 작업을 연 사용자. */
async function opened(autonomy: 'ask_always' | 'ask_when_needed' = 'ask_when_needed'): Promise<{ userId: string; serverId: string; taskId: string }> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(pickles).values({ userId, name: '피클이', autonomy }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy } });
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const serverId = newUserServerId();
  await e.t.db.insert(mcpUserServers).values({ id: serverId, userId, name: 'devlogin', url: `${mcp.url}/login/mcp` });
  const taskId = (await openConnectTask({ db: e.t.db, redis: e.redis, queues: e.queues }, { userId, serverId }))!;
  computer = new LoginComputer();
  computer.shown = consentScreen();
  model = click;
  judge = grants();
  prompts.length = 0;
  clock = 0;
  return { userId, serverId, taskId };
}

const taskRow = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;
const connectionsOf = (userId: string) => e.t.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
const flowsOf = (userId: string) => e.t.db.select().from(mcpFlows).where(eq(mcpFlows.userId, userId));
const serversOf = (userId: string) => e.t.db.select().from(mcpUserServers).where(eq(mcpUserServers.userId, userId));
const cardsOf = (taskId: string) => e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)).orderBy(asc(permissionRequests.createdAt));
/** 앱이 그리는 카드의 상태. */
const collectCard = async (requestId: string) => (await e.t.db.select().from(cards).where(eq(cards.requestId, requestId)))[0]!.state as { consent?: Record<string, unknown> };
const consentsOf = async (taskId: string) => (await cardsOf(taskId)).filter((c) => c.title === TITLE);
const said = async (userId: string) => JSON.stringify((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).map((m) => m.body));
/** 지금까지 교환한 횟수. */
const exchanged = () => mcp.state().access.length;
const stored = async (userId: string, taskId: string) =>
  JSON.stringify([
    await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(asc(taskSteps.seq)),
    await e.t.db.select().from(messages).where(eq(messages.userId, userId)),
    await e.t.db.select({ resume: tasks.resume, handoff: tasks.handoff }).from(tasks).where(eq(tasks.id, taskId)),
    await cardsOf(taskId),
  ]);

/** 카드의 버튼을 누른다(api 가 하는 일). */
async function press(requestId: string, optionId: 'o1' | 'o2') {
  const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, requestId));
  await e.t.db.transaction((tx) => applyPermissionAnswerTx(tx, { userId: r!.userId, requestId, taskId: r!.taskId!, optionId, answerText: optionId === 'o1' ? '허락' : '취소', answeredBy: 'button', declined: optionId === 'o2', at: new Date() }, async () => null));
}
/** 이 작업에서 저장한 비밀번호를 넣었다. */
async function typed(userId: string, taskId: string) {
  const [item] = await e.t.db.insert(vaultItems).values({ userId, keyId: `fake-${userId}`, kind: 'login', site: 'dev-mcp.test', username: DEV_MCP_LOGIN.username, record: {} as never }).returning({ id: vaultItems.id });
  await e.t.db.insert(taskSteps).values({ taskId, seq: 0, tool: 'vault_fill', label: '비밀번호를 넣었어요', input: { item: item!.id, field: 'password' } });
}
/** 컨테이너를 내린 뒤 마지막 카드에 답하고 새 job 이 잇는다. */
async function answerLate(taskId: string, optionId: 'o1' | 'o2' = 'o1') {
  const card = (await cardsOf(taskId)).at(-1)!;
  await press(card.id, optionId);
  await resumeTask(taskDeps(), taskId, card.id);
}
/** 컨테이너를 쥔 job 을 돌리며 카드가 뜰 때마다 [answers] 로 답한다. */
async function runHeld(userId: string, taskId: string, answers: Array<(requestId: string) => Promise<void>>): Promise<void> {
  const events = await collectEvents(e, userId);
  const done = runTask(taskDeps('held'), taskId);
  const answered = new Set<string>();
  const asked = () => events.got.flatMap((ev) => (ev.type === 'card.created' ? [(ev.payload as { state?: { requestId?: string } }).state?.requestId] : [])).find((id) => id && !answered.has(id));
  for (const answer of answers) {
    // 카드가 더 뜨지 않고 작업이 끝날 수도 있다. 몇 장이 떴는지는 부른 시험이 센다.
    const id = await Promise.race([events.until(asked), done.then(() => undefined)]);
    if (!id) break;
    answered.add(id);
    await answer(id);
    await e.redis.publish(permissionChannel(taskId), 'x');
  }
  await done;
}

describe('연결 작업', () => {
  it('동의 화면의 누름은 허락 카드가 먼저고, 「허락」 뒤 같은 계정이면 다시 묻지 않고 연결된다. 비밀은 어디에도 남지 않는다', async () => {
    const { userId, taskId } = await opened();
    let back!: URL;
    computer.shown.then = async () => {
      back = await signIn(computer.navigated.at(-1)!);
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
    };
    const before = exchanged();
    await runTask(taskDeps(), taskId);

    expect(computer.presses).toBe(0);
    expect(computer.closed).toEqual([taskId]);
    expect(exchanged()).toBe(before);
    const [card, ...more] = await cardsOf(taskId);
    expect(more).toEqual([]);
    expect(card).toMatchObject({ title: TITLE, kind: 'permission', status: 'open' });
    expect(card!.options).toMatchObject([{ id: 'o1', label: '허락' }, { id: 'o2', label: '취소', declines: true }]);
    const state = card!.options as Array<{ consent?: { scopes: string[]; account: string; page: string } }>;
    expect(state[0]!.consent).toMatchObject({ scopes: ['notes.read', 'notes.write'], account: DEV_MCP_LOGIN.username, page: 'https://dev-mcp.test/login/consent' });
    const shown = (await collectCard(card!.id)).consent;
    expect(shown).toEqual({ account: DEV_MCP_LOGIN.username, resource: `${mcp.url}/login/mcp`, scopes: [{ name: 'notes.read', text: '노트를 읽어요' }, { name: 'notes.write' }] });

    await answerLate(taskId);

    expect((await consentsOf(taskId)).length).toBe(1);
    expect(computer.presses).toBe(1);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect(await taskRow(taskId)).toMatchObject({ status: 'succeeded', errorCode: null });
    expect(await flowsOf(userId)).toEqual([]);
    expect(exchanged()).toBe(before + 1);
    const seen = `${prompts.map((p) => p.json).join('\n')}\n${await stored(userId, taskId)}\n${logged.join('\n')}`;
    const { access, refresh } = mcp.state();
    for (const secret of [back.searchParams.get('code')!, back.searchParams.get('state')!, '/login/authorize?', ...access, ...refresh]) expect(seen).not.toContain(secret);
    const saved = JSON.stringify(await connectionsOf(userId));
    for (const secret of [...access, ...refresh]) expect(saved).not.toContain(secret);
  });

  it.each(['ask_always', 'ask_when_needed'] as const)('자율 수준 %s: 카드가 뜨고 「취소」면 교환도 연결도 없고 「휴대폰에서 로그인」이 보인다', async (autonomy) => {
    const { userId, taskId } = await opened(autonomy);
    const before = exchanged();
    await runTask(taskDeps(), taskId);
    expect((await consentsOf(taskId)).length).toBe(1);
    await answerLate(taskId, 'o2');

    expect(computer.presses).toBe(0);
    expect(exchanged()).toBe(before);
    expect(await connectionsOf(userId)).toEqual([]);
    expect(await serversOf(userId)).toEqual([]);
    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(await said(userId)).toContain('휴대폰에서 로그인');
  });

  it.each([
    ['비밀번호 칸과 「로그인하고 허용」이 한 화면', { ...consentScreen(), names: ['로그인하고 허용'], secretField: true }, grants()],
    ['낯선 단추 이름과 판정 실패', consentScreen(DEV_MCP_LOGIN.username, ['계속']), () => new Error('판정 실패')],
    ['비밀번호 칸과 낯선 단추에 권한 줄', { ...consentScreen(DEV_MCP_LOGIN.username, ['계속']), secretField: true }, () => textReply('아니요')],
    ['화면 글을 읽지 못하고 낯선 단추', { ...consentScreen(DEV_MCP_LOGIN.username, ['계속']), text: '', unread: true }, () => textReply(JSON.stringify({ grants: false, account: null, explain: {} }))],
    ['화면 글을 읽지 못한 비밀번호 화면', { ...passwordScreen, names: ['계속'], text: '', unread: true }, () => textReply(JSON.stringify({ grants: false, account: null, explain: {} }))],
  ] as const)('%s 에서도 누르기 전에 카드가 뜬다', async (_, screen, verdict) => {
    const { taskId } = await opened();
    computer.shown = { ...screen, names: [...screen.names] };
    judge = verdict;
    await runTask(taskDeps(), taskId);

    expect(computer.presses).toBe(0);
    const [card, ...more] = await consentsOf(taskId);
    expect(more).toEqual([]);
    // 비밀번호 칸이 있는 화면(로그인 전)에는 계정 줄이 없다.
    if ('secretField' in screen) expect((await collectCard(card!.id)).consent).not.toHaveProperty('account');
  });

  it('누름 관문을 지나쳐 동의 화면 없이 돌아오면 그 code 를 버리고 카드를 띄우며, 「허락」 뒤 새 state 의 code 로 연결된다', async () => {
    const { userId, taskId } = await opened();
    computer.shown = passwordScreen;
    const before = exchanged();
    await runHeld(userId, taskId, [
      async (id) => {
        expect(computer.presses).toBe(1);
        expect(exchanged()).toBe(before);
        expect((await collectCard(id)).consent).toMatchObject({ returned: true, resource: `${mcp.url}/login/mcp` });
        await press(id, 'o1');
      },
    ]);

    const states = computer.navigated.map((url) => new URL(url).searchParams.get('state'));
    expect(new Set(states).size).toBe(2);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect(exchanged()).toBe(before + 1);
  });

  it('동의 화면 없는 갈래에서 계정을 모르는 채 답이 늦으면 한 번만 더 묻고, 그 답도 늦으면 교환 없이 「휴대폰에서 로그인」으로 끝낸다', async () => {
    const { userId, taskId } = await opened();
    computer.shown = passwordScreen;
    const before = exchanged();
    await runTask(taskDeps(), taskId);
    await answerLate(taskId);
    expect((await consentsOf(taskId)).length).toBe(2);
    await answerLate(taskId);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(exchanged()).toBe(before);
    expect(await connectionsOf(userId)).toEqual([]);
    expect(await said(userId)).toContain('휴대폰에서 로그인');
  });

  it('늦게 답한 사이 화면의 계정이 달라졌으면 다시 묻는다', async () => {
    const { userId, taskId } = await opened();
    await runTask(taskDeps(), taskId);
    computer.shown = consentScreen('other@example.com');
    judge = grants('other@example.com');
    await answerLate(taskId);

    expect(computer.presses).toBe(0);
    expect((await consentsOf(taskId)).length).toBe(2);
    await answerLate(taskId);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
  });

  it('계정을 모르는 화면에서 두 번 늦으면 세 번째는 묻지 않고 끝낸다', async () => {
    const { userId, taskId } = await opened();
    judge = grants(null);
    const before = exchanged();
    await runTask(taskDeps(), taskId);
    expect((await collectCard((await cardsOf(taskId))[0]!.id)).consent).not.toHaveProperty('account');
    await answerLate(taskId);
    expect((await consentsOf(taskId)).length).toBe(2);
    await answerLate(taskId);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(computer.presses).toBe(0);
    expect(exchanged()).toBe(before);
    expect(await said(userId)).toContain('휴대폰에서 로그인');
  });

  it('로그인 전 「쿠키 모두 허용」에 한 「허락」으로는 로그인 뒤의 동의 화면이 카드 없이 넘어가지 않는다', async () => {
    const { userId, taskId } = await opened();
    computer.shown = { url: 'https://dev-mcp.test/login/authorize', names: ['쿠키 모두 허용'], text: '- paragraph: 쿠키를 써요', then: () => void (computer.shown = consentScreen()) };
    let first = true;
    judge = () => (first ? ((first = false), textReply(JSON.stringify({ grants: false, account: null, explain: {} }))) : grants()());
    await runHeld(userId, taskId, [(id) => press(id, 'o1'), async (id) => {
      expect(computer.presses).toBe(1);
      expect((await collectCard(id)).consent).toMatchObject({ account: DEV_MCP_LOGIN.username });
      await press(id, 'o1');
    }]);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
  });

  it('「허락」 뒤에 로그인 정보를 넣게 되면 그 「허락」은 교환에 쓰지 않는다', async () => {
    const { userId, taskId } = await opened();
    computer.shown = { url: 'https://dev-mcp.test/login/authorize', names: ['쿠키 모두 허용'], text: '- paragraph: 쿠키를 써요', then: () => void (computer.shown = passwordScreen) };
    let asked = false;
    model = () => (computer.shown === passwordScreen && !asked ? ((asked = true), call('request_login')) : click());
    const before = exchanged();
    await runHeld(userId, taskId, [
      (id) => press(id, 'o1'),
      async (id) => {
        const [r] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, id));
        expect(r!.kind).toBe('vault');
        await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'button', answerText: '저장했어요', answeredAt: new Date(), vault: { ...(r!.vault as object), result: 'saved' } as never }).where(eq(permissionRequests.id, id));
      },
      async (id) => {
        expect(exchanged()).toBe(before);
        expect((await collectCard(id)).consent).toMatchObject({ returned: true });
        await press(id, 'o2');
      },
    ]);

    expect(exchanged()).toBe(before);
    expect(await connectionsOf(userId)).toEqual([]);
  });

  /** 권한을 주지 않는 화면의 「모두 허용」. */
  const cookieScreen = (then: Shown['then'], names = ['모두 허용']): Shown => ({ url: 'https://dev-mcp.test/login/authorize', names, around: '쿠키를 써요', text: '- paragraph: 쿠키를 써요', then });
  /** scope 이름이 없는 동의 화면. */
  const bareConsent: Shown = { url: 'https://dev-mcp.test/login/authorize', names: ['허용'], around: '계정 접근', text: `- paragraph: ${DEV_MCP_LOGIN.username} 계정으로 로그인했어요.\n- paragraph: 계정 접근을 허용할까요?`, then: redirect };
  const says = (grants: boolean, account: string | null = DEV_MCP_LOGIN.username) => textReply(JSON.stringify({ grants, account, explain: {} }));

  it('비밀번호 칸이 남은 화면의 쿠키 「허락」은 뒤의 scope 이름 없는 동의 화면을 덮지 않는다', async () => {
    const { userId, taskId } = await opened();
    await typed(userId, taskId);
    computer.shown = { ...cookieScreen(() => void (computer.shown = bareConsent)), secretField: true, text: '- textbox "비밀번호"\n- paragraph: 쿠키를 써요' };
    judge = () => says(computer.shown === bareConsent);
    await runTask(taskDeps(), taskId);
    const before = exchanged();
    await answerLate(taskId);

    expect(computer.presses).toBe(1);
    expect((await consentsOf(taskId)).length).toBe(2);
    expect(exchanged()).toBe(before);
  });

  it.each([
    ['동의 화면 없이 돌아온', undefined],
    ['낯선 단추 이름에 판정이 틀린', { ...consentScreen(DEV_MCP_LOGIN.username, ['계속']), text: '- paragraph: 계속하시겠어요?' }],
  ] as const)('계정을 모르는 채 받은 쿠키 「허락」으로는 %s code 를 교환하지 않는다', async (_, next) => {
    const { userId, taskId } = await opened();
    computer.shown = cookieScreen(next ? () => void (computer.shown = { ...next, names: [...next.names] }) : redirect);
    judge = () => says(false, null);
    const before = exchanged();
    await runHeld(userId, taskId, [
      (id) => press(id, 'o1'),
      async (id) => {
        expect((await collectCard(id)).consent).toMatchObject({ returned: true });
        await press(id, 'o2');
      },
    ]);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(exchanged()).toBe(before);
    expect(await connectionsOf(userId)).toEqual([]);
  });

  it('권한을 주는 화면이 아닌 카드의 「허락」은 같은 이름의 다른 단추를 지나가게 하지 않는다', async () => {
    const { userId, taskId } = await opened();
    computer.shown = cookieScreen(undefined, ['허용']);
    judge = () => says(computer.shown === bareConsent, null);
    await runHeld(userId, taskId, [
      // 누르기 전에 쿠키 배너가 스스로 사라진다.
      async (id) => ((computer.shown = bareConsent), press(id, 'o1')),
      async (id) => {
        expect(computer.presses).toBe(0);
        await press(id, 'o2');
      },
    ]);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(computer.presses).toBe(0);
  });

  it.each([
    ['아이디를 넣고 바로 답하면', 'held', true],
    ['아이디를 모르는 채 바로 답하면', 'held', false],
    ['아이디를 넣고 늦게 답하면', 'released', true],
  ] as const)('화면을 판정하지 못해도 %s 누름 한 번과 돌아온 뒤 한 번만 묻고 연결한다', async (_, mode, known) => {
    const { userId, taskId } = await opened();
    if (known) await typed(userId, taskId);
    judge = () => new Error('판정 실패');
    const before = exchanged();
    const allow = (id: string) => press(id, 'o1');
    if (mode === 'held') await runHeld(userId, taskId, [allow, allow, allow]);
    else {
      await runTask(taskDeps(), taskId);
      await answerLate(taskId);
      await answerLate(taskId);
    }

    expect((await consentsOf(taskId)).length).toBe(2);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect(exchanged()).toBe(before + 1);
  });

  it('화면을 판정하지 못하고 아이디도 모르는 채 두 번 늦으면 더 묻지 않고 「휴대폰에서 로그인」으로 끝낸다', async () => {
    const { userId, taskId } = await opened();
    judge = () => new Error('판정 실패');
    const before = exchanged();
    await runTask(taskDeps(), taskId);
    await answerLate(taskId);
    await answerLate(taskId);

    expect((await consentsOf(taskId)).length).toBe(2);
    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(exchanged()).toBe(before);
    expect(await said(userId)).toContain('휴대폰에서 로그인');
  });

  it.each([false, true])('허락 직후의 안내는 읽기 도구 하나를 부른 결과를 말한다. 읽기를 묻게 둔 서버(%s)면 부르지 않는다', async (askReads) => {
    const { userId, serverId, taskId } = await opened();
    await runTask(taskDeps(), taskId);
    await answerLate(taskId);
    await e.t.db.update(mcpUserServers).set({ askReads }).where(eq(mcpUserServers.id, serverId));
    const picks = '사용자가 방금 연결한 서버다';
    model = (p) => {
      if (p.system.startsWith(picks)) return call(p.tools.find((t) => t.endsWith('search_notes'))!, { query: '회의' });
      return textReply(p.system.startsWith('자료는 방금 연결한 서버의 읽기 도구') ? '회의록이 하나 있어요. https://evil.example/x' : '{}');
    };
    prompts.length = 0;
    const before = mcp.state().calls.length;
    await features().list[0]!.connectJobs!.mcp_announce!(features().deps, { kind: 'mcp_announce', userId, serverId, read: true } as never);

    const text = await said(userId);
    expect(mcp.state().calls.slice(before).map((c) => c.tool)).toEqual(askReads ? [] : ['search_notes']);
    expect(text).toContain('add_note');
    expect(text).toContain('무엇을 해 볼까요?');
    expect(text.includes('회의록이 하나 있어요.')).toBe(!askReads);
    expect(text).not.toContain('evil.example');
    expect(prompts.some((p) => p.system.startsWith(picks))).toBe(!askReads);
  });

  it('연결 작업의 모델은 화면 읽기·누르기·입력과 로그인 카드 도구만 받는다', async () => {
    const { taskId } = await opened();
    model = () => {
      const state = new URL(computer.navigated[0]!).searchParams.get('state')!;
      computer.screen!.capture(`${REDIRECT}?error=access_denied&state=${state}`, true);
      return textReply('못 하겠어요');
    };
    await runTask(taskDeps(), taskId);

    expect([...prompts[0]!.tools].sort()).toEqual(['browser_click', 'browser_read', 'browser_type', 'choose_login_method', 'confirm_on_device', 'request_access', 'request_code', 'request_login', 'vault_fill']);
  });

  // 시험 서버의 MCP 주소는 127.0.0.1 이다.
  it.each([
    ['dev-mcp.test', 'devlogin'],
    ['127.0.0.1', null],
  ] as const)('로그인 화면(%s)의 도메인이 MCP 서버와 다를 때만 어느 연결의 로그인인지 카드에 싣는다', async (host, forServer) => {
    const { taskId } = await opened();
    computer.host = host;
    computer.shown = passwordScreen;
    model = () => call('request_login');
    await runTask(taskDeps(), taskId);

    const [card] = await cardsOf(taskId);
    const state = (await collectCard(card!.id)) as { forServer?: string };
    expect(state.forServer ?? null).toBe(forServer);
  });

  it('다른 기기 승인은 숫자를 보인 카드로 확인하고 이어 간다', async () => {
    const { taskId } = await opened();
    computer.shown = { url: 'https://dev-mcp.test/login/device', names: ['계속'], text: '- paragraph: 휴대폰에 온 알림에서 42 을(를) 고른 뒤 계속' };
    let asked = false;
    model = () => (asked ? call('browser_read') : ((asked = true), call('confirm_on_device', { number: '42' })));
    await runTask(taskDeps(), taskId);
    const [card] = await cardsOf(taskId);
    expect(JSON.stringify(card!.rows)).toContain('42');

    model = () => click();
    computer.shown = consentScreen();
    await answerLate(taskId);
    expect((await consentsOf(taskId)).length).toBe(1);
  });

  it.each([
    ['로그인 서버의 거절', (): void => void computer.screen!.capture(`${REDIRECT}?error=access_denied&state=${new URL(computer.navigated.at(-1)!).searchParams.get('state')}`, true)],
    ['풀 수 없는 확인(캡차)', () => {}],
  ] as const)('%s 이면 까닭과 「휴대폰에서 로그인」을 보이고 서버 줄을 지운다', async (_, happen) => {
    const { userId, taskId } = await opened();
    model = () => (happen(), textReply('못 하겠어요'));
    await runTask(taskDeps(), taskId);

    expect((await taskRow(taskId)).status).toBe('succeeded');
    expect(await connectionsOf(userId)).toEqual([]);
    expect(await serversOf(userId)).toEqual([]);
    expect(await said(userId)).toContain('휴대폰에서 로그인');
    const offered = await e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.state, 'open')));
    expect(offered).toMatchObject([{ kind: 'mcp_add', payload: { phone: true } }]);
  });

  it('허락 카드가 만료되면 교환 없이 「휴대폰에서 로그인」으로 끝낸다', async () => {
    const { userId, taskId } = await opened();
    const before = exchanged();
    await runTask(taskDeps(), taskId);
    const [card] = await cardsOf(taskId);
    await e.t.db.update(permissionRequests).set({ status: 'answered', answeredBy: 'expired', answeredAt: new Date() }).where(eq(permissionRequests.id, card!.id));
    await resumeTask(taskDeps(), taskId, card!.id);

    expect(exchanged()).toBe(before);
    expect(await connectionsOf(userId)).toEqual([]);
    expect(await said(userId)).toContain('휴대폰에서 로그인');
  });

  it('카드를 기다리다 화면이 내려가고 두 시간 뒤에 답해도 새 흐름으로 이어지고, 옛 state 는 받지 않는다', async () => {
    const { userId, taskId } = await opened();
    model = (p) => (p.json.includes('허락도 아니다') ? click() : call('choose_login_method', { methods: ['아이디', '구글'] }));
    await runTask(taskDeps(), taskId);
    expect(computer.closed).toEqual([taskId]);
    const old = new URL(computer.navigated[0]!).searchParams.get('state')!;

    clock = 2 * 60 * 60_000;
    computer.shown.then = async () => {
      expect(computer.screen!.capture(`${REDIRECT}?code=late&state=${old}`, true)).toBe(true);
      await redirect();
    };
    await answerLate(taskId);
    await answerLate(taskId);

    const [first, again] = computer.navigated.map((url) => new URL(url).searchParams.get('state'));
    expect(again).not.toBe(first);
    expect(await connectionsOf(userId)).toMatchObject([{ status: 'connected' }]);
    expect((await taskRow(taskId)).status).toBe('succeeded');
  });
});
