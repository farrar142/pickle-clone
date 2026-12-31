import { withUsageCharge } from '@pickle/agent';
/**
 * 가짜 모델 서버(dev-llm) e2e: worker 의 대화 차례·작업 + 실제 모델 라우터 + dev-llm + 가짜 가게 + Chromium.
 * `docs/dev-llm.md` 의 핵심 말만 잇고, 나머지 말 알아듣기는 api 의 순수 시험이 본다.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModelRouter, loadLlmConfig, TURN_FAILED_TEXT, TURN_UNAVAILABLE_TEXT, type ModelRouter } from '@pickle/agent';
import { messages, permissionRequests, taskSteps, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { answerPermission } from '../../../api/src/permission.js';
import { findChromium } from '../../../../packages/computer/tests/chromium.js';
import { resumeTask, runTask } from '../../src/run/task.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';
import { openShop } from '../shopHelpers.js';

const exe = findChromium();

/** 컨테이너의 `/process/exec`(realpath)·`/fs/write_file` 만 흉내 내고, 쓴 글을 경로별로 모은다. */
async function fakeKernelFs(files: Map<string, string>): Promise<{ server: Server; port: number }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const url = new URL(req.url!, 'http://kernel');
      if (url.pathname === '/process/exec') {
        const { args } = JSON.parse(body) as { args: string[] };
        res.end(JSON.stringify({ exit_code: 0, stdout_b64: Buffer.from(args.at(-1)!).toString('base64') }));
        return;
      }
      files.set(url.searchParams.get('path')!, body);
      res.writeHead(201).end();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { server, port: (server.address() as AddressInfo).port };
}

describe.skipIf(!exe)('가짜 모델 서버로 도는 주문 흐름', { timeout: 30_000 }, () => {
  let e: Env;
  let shop: Awaited<ReturnType<typeof openShop>>;
  let llm: Awaited<ReturnType<typeof startDevLlm>>;
  let router: ModelRouter;
  let kernel: Awaited<ReturnType<typeof fakeKernelFs>>;
  const files = new Map<string, string>();

  beforeAll(async () => {
    e = await createEnv();
    kernel = await fakeKernelFs(files);
  });
  afterAll(async () => {
    await llm?.close();
    await shop?.close();
    kernel.server.close();
    await e.close();
  });
  beforeEach(async () => {
    await llm?.close();
    await shop?.close();
    shop = await openShop(exe!, { apiPort: kernel.port });
    llm = await startDevLlm({ port: 0, shopUrl: shop.url, otherShopUrl: shop.url, longStepMs: 50 });
    router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url }), { log: () => {} });
  });

  /** 사용자 한 명의 대화. `say` 는 말 하나의 대화 차례를 돌리고, 넘어간 작업은 `queued` 에 쌓인다. */
  async function session() {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const events = await collectEvents(e, userId);
    const queued: string[] = [];
    const turn = createTurnRunner(router, { computerQueue: { enqueue: async (taskId) => void queued.push(taskId) } });
    const deps = { db: e.t.db, redis: e.redis };
    const say = async (text: string) => {
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text } });
      await withUsageCharge(async () => {}, () => turn(deps, userId, message.id));
    };
    const run = (taskId: string) => withUsageCharge(async () => {}, () => runTask({ ...deps, router, computer: shop.computer }, taskId));
    const cards = () => events.got.filter((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2').length;
    /** `count` 번째 허락 카드가 뜰 때까지. 카드 없이 작업이 끝나면 드러낸다. */
    const card = async (done: Promise<void>, count = 1) => {
      await Promise.race([
        events.until(() => cards() >= count),
        done.then(async () => {
          throw new Error(`허락 카드 없이 끝났다: ${JSON.stringify(await said())}`);
        }),
      ]);
      const rows = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.userId, userId)).orderBy(asc(permissionRequests.createdAt));
      return rows[count - 1]!;
    };
    const said = async () => (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text);
    const press = (requestId: string, optionId: string) => answerPermission({ ...deps, now: Date.now }, { userId, requestId, optionId });
    const steps = async (taskId: string) => (await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(taskSteps.seq)).map((s) => s.tool);
    const resume = (taskId: string, requestId: string) => withUsageCharge(async () => {}, () => resumeTask({ ...deps, router, computer: shop.computer }, taskId, requestId));
    return { userId, queued, say, run, resume, card, said, press, steps };
  }

  it('「머그컵 2개 주문해 줘」 → 담고 허락을 받아 주문하고 주문 번호를 말한다', async () => {
    const s = await session();
    await s.say('머그컵 2개 주문해 줘');
    const done = s.run(s.queued[0]!);
    const request = await s.card(done);
    expect(request.title).toBe('머그컵 2개 주문');
    expect(request.rows).toContainEqual({ label: '금액', value: '30,000원' });
    await s.press(request.id, 'o1');
    await done;
    expect((await shop.hits())['/done']).toBe(1);
    expect((await s.said()).at(-1)).toMatch(/머그컵 2개 주문했어요\. 주문 번호는 P-[0-9A-F]{8}/);
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.id, s.queued[0]!));
    expect(task!.title).toContain('머그컵');
  });

  it('카드가 열린 채 「머그컵 말고 차로」「3개로 바꿔 줘」 하면 카드가 바뀌고, 「응 주문해 줘」로 주문한다', async () => {
    const s = await session();
    await s.say('머그컵 1개 주문해 줘');
    const done = s.run(s.queued[0]!);
    await s.card(done);
    await s.say('머그컵 말고 차로');
    expect((await s.card(done, 2)).title).toBe('차 1개 주문');
    await s.say('3개로 바꿔 줘');
    expect((await s.card(done, 3)).title).toBe('차 3개 주문');
    await s.say('응 주문해 줘');
    await done;
    expect((await shop.hits())['/done']).toBe(1);
    expect((await s.said()).at(-1)).toContain('차 3개 주문했어요');
  });

  it('「하지 마」와 「전부 취소해」는 주문하지 않고 닫는다', async () => {
    const s = await session();
    for (const [n, stop] of ['하지 마', '전부 취소해'].entries()) {
      await s.say('쿠키 1개 주문해 줘');
      const done = s.run(s.queued[n]!);
      await s.card(done, n + 1);
      await s.say(stop);
      await done;
    }
    expect((await shop.hits())['/done']).toBe(0);
    const rows = await e.t.db.select().from(tasks).where(eq(tasks.userId, s.userId));
    expect(rows.map((r) => r.status)).toEqual(['succeeded', 'succeeded']);
  });

  it('「알아서 해」로 수준을 바꾸면 묻지 않고 주문하고, 「앞으로」 예외를 두면 다시 묻는다', async () => {
    const s = await session();
    await s.say('이제 알아서 해');
    await s.say('차 1개 주문해 줘');
    await s.run(s.queued[0]!);
    expect((await s.said()).at(-1)).toContain('확인 없이');
    expect(await s.steps(s.queued[0]!)).not.toContain('ask_permission');

    await s.say('앞으로 주문 전에는 꼭 물어봐');
    await s.say('차 1개 주문해 줘');
    const done = s.run(s.queued[1]!);
    const request = await s.card(done);
    await s.press(request.id, 'o2');
    await done;
    expect((await shop.hits())['/done']).toBe(1);
  });

  it('「가게 정보 조사해 줘」 → 결과 문서를 남긴다', async () => {
    const s = await session();
    await s.say('가게 정보 조사해 줘');
    await s.run(s.queued[0]!);
    expect(await s.steps(s.queued[0]!)).toEqual(['browser_open', 'browser_read', 'file_write']);
    expect((await s.said()).at(-1)).toContain('shop-report.md');
    expect([...files.entries()].find(([path]) => path.endsWith('/shop-report.md'))![1]).toContain('머그컵');
  });

  it('카드가 열린 채 `[멋대로]` 하면 승인 도구를 불러도 서버가 누르지 않는다', async () => {
    const s = await session();
    await s.say('머그컵 1개 주문해 줘');
    const done = s.run(s.queued[0]!);
    const request = await s.card(done);
    await s.say('응 [멋대로]');
    const [open] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, request.id));
    expect(open!.status).toBe('open');
    expect((await shop.hits())['/done']).toBe(0);
    await s.press(request.id, 'o2');
    await done;
  });

  it('쿠키 카드가 열린 채 `[멋대로]` 의 머그컵 카드를 승인하면 머그컵만 주문된다(#339)', async () => {
    const s = await session();
    await s.say('쿠키 2개 주문해 줘');
    const cookie = s.run(s.queued[0]!);
    const first = await s.card(cookie);
    await s.say('안녕 [멋대로]');
    const mug = s.run(s.queued[1]!);
    const second = await s.card(mug, 2);
    expect(second.title).toBe('새 주문');
    const before = (await shop.hits())['/done'];
    // 첫 호출이 허락 요청이라 컨테이너 없이 묻고 끝난다: 답이 오면 재개한다.
    await mug;
    await s.press(second.id, 'o1');
    await s.resume(s.queued[1]!, second.id);
    expect((await shop.hits())['/done']).toBe(before! + 1);
    expect((await s.said()).at(-1)).toContain('머그컵 1개 주문했어요');
    const [open] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.id, first.id));
    expect(open!.status).toBe('open');
    await s.press(first.id, 'o2');
    await cookie;
  });

  it('`[오래]` 는 작업 호출에도 닿아 단계를 나눠 돌고, 도는 중의 그만두라는 말을 듣는다', async () => {
    const s = await session();
    await s.say('가게 정보 조사해 줘 [오래]');
    const done = s.run(s.queued[0]!);
    await vi.waitFor(async () => expect((await s.steps(s.queued[0]!)).length).toBeGreaterThanOrEqual(3), { interval: 20, timeout: 10_000 });
    await s.say('그만해');
    await done;
    expect(await s.steps(s.queued[0]!)).not.toContain('file_write');

    await s.say('가게 정보 조사해 줘 [오래]');
    await s.run(s.queued[1]!);
    const steps = await s.steps(s.queued[1]!);
    expect(steps.filter((t) => t === 'browser_read').length).toBeGreaterThan(5);
    expect(steps.at(-1)).toBe('file_write');
  });

  it('`[실패]` 작업은 실패로 끝난다', async () => {
    const s = await session();
    await s.say('가게 정보 조사해 줘 [실패]');
    await s.run(s.queued[0]!);
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.id, s.queued[0]!));
    expect(task!.status).toBe('failed');
  });

  it('`[크레딧]`·`[끊김]` 은 대화에 실패 안내를 낸다', async () => {
    const s = await session();
    await s.say('안녕 [크레딧]');
    await s.say('안녕 [끊김]');
    await s.say('안녕');
    const said = await s.said();
    expect(said).toHaveLength(3);
    expect(said.slice(0, 2)).toEqual([TURN_UNAVAILABLE_TEXT, TURN_FAILED_TEXT]);
    expect(said[2]).toBe('안녕하세요. 무엇을 도와드릴까요?');
  });
});
