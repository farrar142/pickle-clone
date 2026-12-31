import { withUsageCharge } from '@pickle/agent';
/**
 * 넘기기 e2e(넷째 조각 명세 04): 대화 차례·작업(worker) + dev-llm + 가짜 캡차 + Chromium + api + live 를 실제로 잇는다.
 * 컨테이너의 neko 만 가짜다: live 가 보낸 조작 말을 같은 Chromium 의 마우스·키보드로 옮긴다. 영상은 보지 않는다.
 */
import { answerPermission } from '../../../api/src/permission.js';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig } from '@pickle/agent';
import { NekoLiveStream, type LiveStream } from '@pickle/computer';
import { FakeComputerHost } from '@pickle/computer/testing';
import { cards, messages, permissionRequests, tasks, users } from '@pickle/db';
import { postMessage, Subscriber } from '@pickle/events';
import { liveConnKey, type LiveViewResponse } from '@pickle/protocol';
import { FakeMediaRelay } from '@pickle/protocol/testing';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { bearer, createHarness, newSession, type Harness } from '../../../api/tests/helpers.js';
import { httpLiveApi } from '../../../live/src/api.js';
import { Hub } from '../../../live/src/hub.js';
import { nekoSignaling } from '../../../live/src/neko.js';
import { createLiveServer } from '../../../live/src/server.js';
import { redisLiveStore } from '../../../live/src/store.js';
import { fakeNeko, ORIGIN, pageClient, type NekoEvent } from '../../../live/tests/fakes.js';
import { chromium, findChromium, type Page } from '../../../../packages/computer/tests/chromium.js';
import { runTask } from '../../src/run/task.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { collectEvents, type Env } from '../helpers.js';
import { openShop } from '../shopHelpers.js';

const exe = findChromium();
const INTERNAL_TOKEN = 'fake-internal-token';
const WORD = '피클';

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
};

/** 컨테이너의 `/process/exec` 만 흉내 낸다: `supervisorctl` 로 neko 를 켜고 끈다. */
function fakeKernel() {
  const neko = { running: false };
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const { args } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { args: string[] };
      if (args[0] === 'start') neko.running = true;
      if (args[0] === 'stop') neko.running = false;
      const stdout = args[0] === 'status' ? `neko ${neko.running ? 'RUNNING' : 'STOPPED'}` : '';
      res.end(JSON.stringify({ exit_code: 0, stdout_b64: Buffer.from(stdout).toString('base64') }));
    });
  });
  return { neko, server };
}

/** neko 의 조작 말을 화면에 옮긴다. 말은 온 차례대로 하나씩 한다. */
function inputTo(screen: () => Page) {
  let last = Promise.resolve();
  return (e: NekoEvent): void => {
    const p = e.payload as { x: number; y: number; keysym: number };
    const run: Record<string, () => Promise<unknown>> = {
      'control/move': () => screen().mouse.move(p.x, p.y),
      'control/buttondown': () => screen().mouse.down(),
      'control/buttonup': () => screen().mouse.up(),
      // 유니코드 keysym = 0x01000000 + 코드 포인트.
      'control/keydown': () => screen().keyboard.insertText(String.fromCodePoint(p.keysym - 0x01000000)),
    };
    const next = run[e.event];
    if (next) last = last.then(async () => void (await next()));
  };
}

describe.skipIf(!exe)('직접 조작 e2e', { timeout: 30_000 }, () => {
  let h: Harness;
  let e: Env;
  const closers: Array<() => unknown> = [];

  beforeAll(async () => {
    h = await createHarness(
      { live: { publicUrl: ORIGIN, internalToken: INTERNAL_TOKEN, turnUrls: ['turn:turn.example.test:3478'], turnSecret: 'fake-turn-secret', driveSeconds: 600 } },
      { relay: new FakeMediaRelay() },
    );
    e = { t: h.t, redis: h.redis, subscriber: new Subscriber(h.redis.duplicate()) } as unknown as Env;
    // api 와 worker 가 같은 DB 마감을 본다.
    h.clock.now = Date.now();
  });
  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });
  afterAll(async () => {
    await e.subscriber.close();
    await h.close();
  });

  /** 「가짜 캡차 열어」부터 넘기기 카드가 뜰 때까지. */
  async function handOver(holdSeconds: number) {
    const kernel = fakeKernel();
    const apiPort = await listen(kernel.server);
    closers.push(() => kernel.server.close());
    const shop = await openShop(exe!, {
      apiPort,
      endpoint: { expiresAt: new Date(Date.now() + 3600_000).toISOString(), neko: { adminPassword: 'fake-admin', userPassword: 'fake-user' } },
    });
    closers.push(shop.close);
    const llm = await startDevLlm({ port: 0, shopUrl: shop.url, otherShopUrl: shop.url, longStepMs: 50 });
    closers.push(() => llm.close());
    const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url }), { log: () => {} });

    let page: Page | undefined;
    const neko = await fakeNeko(inputTo(() => page!));
    closers.push(neko.close);
    // neko 의 포트는 고정이라 가짜의 포트로 바꿔 준다.
    const real = new NekoLiveStream({ fetch: (url, init) => fetch(String(url).replace(/:8080\//, `:${neko.connection.port}/`), init) });
    const stream: LiveStream = { start: async (ep) => ({ ...(await real.start(ep)), port: neko.connection.port }), stop: (ep) => real.stop(ep) };

    const session = await newSession(h);
    const userId = session.user.id;
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const events = await collectEvents(e, userId);
    const queued: string[] = [];
    const turn = createTurnRunner(router, { computerQueue: { enqueue: async (taskId) => void queued.push(taskId) } });
    const deps = { db: h.t.db, redis: h.redis };
    const { message } = await postMessage(h.t.db, h.redis, { userId, role: 'user', kind: 'text', body: { text: '가짜 캡차 열어' } });
    await withUsageCharge(async () => {}, () => turn(deps, userId, message.id));
    const taskId = queued[0]!;
    const host = new FakeComputerHost();
    const done = withUsageCharge(async () => {}, () => runTask(
      { ...deps, router, computer: shop.computer, live: { host, stream, holdSeconds, driveSeconds: 600, maxPerTask: 3 }, permission: { maxHolding: 100, slots: 101 } },
      taskId,
    ));
    const said = async () => (await h.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text).join('\n');
    await Promise.race([
      events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'takeover-card@1')),
      done.then(async () => {
        throw new Error(`넘기기 카드 없이 끝났다: ${await said()}`);
      }),
    ]);
    const [request] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
    const taskCard = async () => (await h.t.db.select().from(cards).where(eq(cards.taskId, taskId))).find((c) => !c.requestId)!.state as Record<string, unknown>;
    const task = async () => (await h.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!;
    return {
      shop,
      kernel,
      host,
      neko,
      session,
      requestId: request!.id,
      done,
      said,
      task,
      taskCard,
      /** 넘겨받은 뒤의 주문 누름은 허락 카드를 거친다. */
      async approveOrder(): Promise<void> {
        await events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef.startsWith('permission-card@')));
        const ask = (await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).find((r) => r.id !== request!.id)!;
        const [card] = await h.t.db.select().from(cards).where(eq(cards.requestId, ask.id));
        const optionId = (card!.state as { options: Array<{ id: string }> }).options[0]!.id;
        expect(await answerPermission({ db: h.t.db, redis: h.redis, now: Date.now }, { userId, requestId: ask.id, optionId })).toBe('ok');
      },
      /** 작업이 쓰는 Chromium 에 붙어 캡차 화면을 조작 대상으로 삼는다. */
      async screen(): Promise<Page> {
        const browser = await chromium.connectOverCDP(shop.cdpUrl);
        closers.push(() => browser.close());
        page = browser.contexts()[0]!.pages().find((p) => p.url().endsWith('/captcha'))!;
        return page;
      },
    };
  }

  it('카드 → live 세션 → 조작 말로 확인란·슬라이더·한글 → 「다 했어요」 → 주문', async () => {
    const w = await handOver(600);
    const api = await h.app.listen({ port: 0, host: '127.0.0.1' });
    const store = redisLiveStore(h.redis);
    const hub = new Hub({ api: httpLiveApi({ apiUrl: api, internalToken: INTERNAL_TOKEN }), signaling: nekoSignaling, store, leaseCheckMs: 20 });
    await hub.start();
    const live = createLiveServer({ hub, publicOrigin: ORIGIN, taskPool: '10.240.0.0/16' });
    const port = await listen(live);
    closers.push(async () => {
      await hub.close();
      store.close();
      live.close();
      live.closeAllConnections();
    });

    const call = (method: 'GET' | 'POST', path: string) => h.app.inject({ method, url: `/v1/requests/${w.requestId}${path}`, headers: bearer(w.session) });
    expect((await call('POST', '/live-view/prepare')).statusCode).toBe(202);
    // worker 가 접속 정보를 쓸 때까지 되풀이 읽는다(고정 대기 없이).
    while (!(await h.redis.get(liveConnKey(w.requestId)))?.includes('ready')) await new Promise<void>((r) => setImmediate(r));
    expect(w.kernel.neko.running).toBe(true);
    const view = (await call('GET', '/live-view')).json() as LiveViewResponse;
    expect(view.status).toBe('ready');

    const screen = await w.screen();
    const client = await pageClient(port);
    closers.push(() => client.ws.terminate());
    client.send({ t: 'auth', token: view.url!.split('#')[1]! });
    const { who } = await w.neko.got.next((m) => m.event === 'control/request');
    w.neko.send(who, 'signal/provide', { sdp: 'v=0\r\n' });
    await client.got.next((m) => m.t === 'offer');
    await client.got.next((m) => m.t === 'host' && m.host === new URL(w.shop.url).host);

    const at = async (selector: string) => {
      const box = (await screen.locator(selector).boundingBox())!;
      return { left: Math.round(box.x), right: Math.round(box.x + box.width), x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
    };
    const press = async (selector: string) => {
      const { x, y } = await at(selector);
      client.send({ t: 'move', x, y });
      client.send({ t: 'down' });
      client.send({ t: 'up' });
    };
    await press('input[name=human]');
    const handle = await at('[data-handle]');
    const track = await at('.track');
    client.send({ t: 'move', x: handle.x, y: handle.y });
    client.send({ t: 'down' });
    client.send({ t: 'move', x: track.right, y: handle.y });
    client.send({ t: 'up' });
    await press('input[name=word]');
    for (const char of WORD) {
      const keysym = 0x01000000 + char.codePointAt(0)!;
      client.send({ t: 'keydown', keysym });
      client.send({ t: 'keyup', keysym });
    }
    await screen.getByRole('button', { name: '주문하기' }).waitFor();

    expect((await call('POST', '/takeover/done')).json()).toEqual({ request: 'answered' });
    await client.done;
    // 허락하기 전에는 주문이 들어가지 않는다.
    expect((await w.shop.hits())['/done']).toBe(0);
    await w.approveOrder();
    await w.done;
    expect(await w.shop.hits()).toMatchObject({ '/captcha/ok': 1, '/done': 1 });
    expect(await w.said()).toContain('주문 번호');
    expect(await w.task()).toMatchObject({ status: 'succeeded' });
    expect((await w.taskCard()).declined).toBeUndefined();
    expect(w.kernel.neko.running).toBe(false);
    expect(w.host.attached.size).toBe(0);
  });

  it('TAKEOVER_HOLD_SECONDS 가 지나면 컨테이너를 지우고 「못 함」 이다', async () => {
    const w = await handOver(1);
    await w.done;
    expect(w.shop.containers()).toEqual([]);
    expect(await w.taskCard()).toMatchObject({ declined: true, unable: true });
    expect((await w.shop.hits())['/done']).toBe(0);
    const [request] = await h.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, w.requestId));
    expect(request!.takeover).toMatchObject({ result: 'timeout' });
  });
});
