import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Launcher } from '@pickle/computer';
import { permissionRequests, tasks } from '@pickle/db';
import { startDevShop } from '../../../api/src/dev/devShop.js';
import { answerPermission } from '../../../api/src/permission.js';
import { findChromium, launchChromium, type RunningChromium } from '../../../../packages/computer/tests/chromium.js';
import { cdpBackend, LauncherComputer } from '../../src/computer/launcherComputer.js';
import { startWorkers, type Workers } from '../../src/workers.js';
import { scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';

/**
 * 재개·새 일 우선 e2e(둘째 조각 명세 §12): 가짜 가게 + 실제 Chromium + 실제 컴퓨터 도구 + 실제 `computer` 큐, 모델만 대본이다.
 * 컨테이너 하나를 새 프로필의 Chromium 하나로 갈음한다 — 새로 만들면 장바구니가 빈다.
 */
const exe = findChromium();

const call = (id: string, name: string, input: unknown = {}) => toolReply([{ id, name, input }]);
/** `text` 안에서 마지막으로 보인 버튼의 ref(`first` 면 처음 — 첫 상품의 「담기」). */
const ref = (text: string, name: string, first = false): string => {
  const found = [...text.matchAll(new RegExp(`button [\\\\"]*${name}[\\\\"]*(?: \\[(?!ref=)[^\\]]*\\])* \\[ref=([a-z0-9]+)\\]`, 'g'))];
  const hit = first ? found[0] : found.at(-1);
  if (!hit) throw new Error(`접근성 트리에 버튼 「${name}」 이 없다`);
  return hit[1]!;
};

/** 담기까지: 읽기 → 담기 → 장바구니 → 읽기. `n` 은 0부터. */
const fill = (shop: string, since: string, n: number, id: string) =>
  [
    () => call(`${id}1`, 'browser_read'),
    () => call(`${id}2`, 'browser_click', { ref: ref(since, '장바구니 담기', true) }),
    () => call(`${id}3`, 'browser_open', { url: `${shop}/cart` }),
    () => call(`${id}4`, 'browser_read'),
  ][n]?.();

const ask = () =>
  call('ask', 'ask_permission', { emoji: '🛒', title: '쿠키 세트를 주문할까요?', rows: [{ label: '합계', value: '12,000원' }], options: [{ label: '주문하기' }, { label: '그만두기' }] });

/** 가게 일은 담고 → 여쭙고, 답을 받으면 주문한다. 재개했으면 빈 장바구니를 보고 다시 담는다. 「새 일」은 바로 끝낸다. */
const script = (shop: string) => {
  let before = 0;
  let after = 0;
  return (p: Prompt) => {
    if (p.json.includes('"b0"')) return textReply('새 일을 마쳤어요');
    const resumed = p.json.indexOf('[재개]');
    if (resumed < 0) return fill(shop, p.json, before++, 'e') ?? ask();
    const since = p.json.slice(resumed);
    const n = after++;
    if (n === 0) return call('r0', 'browser_open', { url: `${shop}/cart` });
    if (n === 1) return call('r1', 'browser_read');
    if (n === 2) return call('r2', 'browser_open', { url: `${shop}/` });
    return fill(shop, since, n - 3, 'f') ?? (n === 7 ? call('o1', 'browser_click', { ref: ref(since, '주문하기') }) : n === 8 ? call('o2', 'browser_read') : textReply('주문했어요'));
  };
};

it.runIf(process.env.CI)('CI 에는 시험용 Chromium 이 있다', () => {
  expect(exe).toBeTruthy();
});

describe.skipIf(!exe)('허락 대기 재개 e2e', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(async () => {
    await e.close();
  });

  /** 새 가게·큐 worker 를 띄우고 [body] 를 돈다. */
  const withShop = async (holdSeconds: number, body: (w: Awaited<ReturnType<typeof rig>>) => Promise<void>) => {
    const shop = await startDevShop({ port: 0 });
    const w = await rig(shop.url, holdSeconds);
    try {
      await body(w);
    } finally {
      await w.close();
      await shop.close();
    }
  };

  const rig = async (shop: string, holdSeconds: number) => {
    const running = new Map<string, RunningChromium>();
    const created: string[] = [];
    let onDelete = (): void => {};
    const launcher: Launcher = {
      create: async (taskId) => {
        const chrome = await launchChromium(exe!);
        running.set(taskId, chrome);
        created.push(taskId);
        const cdp = new URL(chrome.cdpUrl);
        return { host: cdp.hostname, cdpPort: Number(cdp.port), apiPort: 1 };
      },
      delete: async (taskId) => {
        const chrome = running.get(taskId);
        if (!chrome) return;
        running.delete(taskId);
        await chrome.stop();
        onDelete();
      },
      list: async () => ({ containers: [...running.keys()].map((taskId) => ({ taskId, id: taskId, state: 'running', createdAt: new Date().toISOString() })), networks: [] }),
      ensureVolume: async () => {},
      removeVolume: async () => {},
    };
    const scripted = scriptedRouter(script(shop));
    const workers: Workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, router: scripted.router, computer: new LauncherComputer({ launcher, backend: cdpBackend({ allow: (u) => u.startsWith(shop) }), waitReady: async () => {} }), permission: { holdSeconds, maxHolding: 100 } });
    const userId = await newSettingUser(e);
    const events = await collectEvents(e, userId);
    const patched = (cardId: string, status: string) =>
      events.until(() => events.got.some((g) => g.type === 'card.patch' && (g.payload as { cardId: string }).cardId === cardId && JSON.stringify(g.payload).includes(`"${status}"`)));
    const asked = () => events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2'));
    const enqueue = async (firstCall: { id: string; url: string }) => {
      const t = await seedTask(e, userId, [{ id: firstCall.id, name: 'browser_open', input: { url: firstCall.url } }]);
      await e.queues.computerQueue.enqueue(t.taskId, userId);
      return t;
    };
    /** api 가 버튼 답을 받은 것처럼: 확정하고 재개 job 을 넣는다. */
    const press = async (taskId: string) => {
      const [request] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
      expect(await answerPermission({ db: e.t.db, redis: e.redis, now: Date.now, computerQueue: e.queues.computerQueue }, { userId, requestId: request!.id, optionId: 'o1' })).toBe('ok');
    };
    const done = async () => ((await (await fetch(`${shop}/__hits`)).json()) as Record<string, number>)['/done'];
    const status = async (taskId: string) => (await e.t.db.select({ s: tasks.status }).from(tasks).where(eq(tasks.id, taskId)))[0]!.s;
    return {
      shop,
      created,
      running,
      seen: scripted.seen,
      asked,
      enqueue,
      press,
      patched,
      done,
      status,
      deleted: () => new Promise<void>((r) => (onDelete = r)),
      close: async () => {
        await workers.close();
        await Promise.all([...running.values()].map((c) => c.stop()));
      },
    };
  };

  it('대기 시간이 지나 컨테이너를 내린 뒤에 답하면, 새 컨테이너에서 다시 담아 주문한다', async () => {
    await withShop(1, async (w) => {
      const released = w.deleted();
      const a = await w.enqueue({ id: 'e0', url: `${w.shop}/` });
      await w.asked();
      await released;
      expect(await w.status(a.taskId)).toBe('awaiting_permission');
      expect(await w.done()).toBe(0);

      await w.press(a.taskId);
      await w.patched(a.cardId, 'succeeded');
      expect(w.created).toEqual([a.taskId, a.taskId]);
      // 재개 뒤 처음 읽은 장바구니는 비어 있었고, 다시 담아 주문까지 갔다.
      const firstRead = w.seen.find((p) => p.json.includes('"r1"'))!.json;
      expect(firstRead.slice(firstRead.indexOf('[재개]'))).toContain('장바구니가 비어 있어요');
      expect(await w.done()).toBe(1);
    });
  }, 30_000);

  it('허락 대기 중 맡긴 새 일이 먼저 끝나고, 그 뒤 버튼을 누르면 기다리던 작업이 이어 간다', async () => {
    await withShop(600, async (w) => {
      const a = await w.enqueue({ id: 'e0', url: `${w.shop}/` });
      await w.asked();
      const b = await w.enqueue({ id: 'b0', url: `${w.shop}/cart` });
      await w.patched(b.cardId, 'succeeded');
      expect(await w.status(a.taskId)).toBe('awaiting_permission');
      expect(w.running.has(a.taskId)).toBe(false);

      await w.press(a.taskId);
      await w.patched(a.cardId, 'succeeded');
      expect(w.created).toEqual([a.taskId, b.taskId, a.taskId]);
      expect(await w.done()).toBe(1);
    });
  }, 30_000);
});
