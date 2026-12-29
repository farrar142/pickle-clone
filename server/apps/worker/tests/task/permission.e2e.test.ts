import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRequests, taskSteps, tasks } from '@pickle/db';
import { answerPermission } from '../../../api/src/permission.js';
import { findChromium } from '../../../../packages/computer/tests/chromium.js';
import { runTask } from '../../src/run/task.js';
import { scriptedRouter, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from '../helpers.js';
import { firstRef, lastRef, openShop } from '../shopHelpers.js';

/**
 * 허락 흐름 e2e: 가짜 가게 + 실제 Chromium 에 CDP 로 붙는 실제 컴퓨터 도구, 모델만 대본이다(둘째 조각 명세 §12).
 * launcher 는 이미 떠 있는 Chromium 의 주소를 돌려주는 것으로 갈음한다.
 */
const exe = findChromium();

const call = (id: string, name: string, input: unknown = {}) => toolReply([{ id, name, input }]);

/** 가게 열기(넘겨받은 첫 호출) → 읽기 → 담기 → 장바구니 → 읽기 → 허락 → 답에 따라 주문하거나 그만둔다. */
const script = (shop: string) => (p: Prompt, n: number) => {
  switch (n) {
    case 1:
      return call('e1', 'browser_read');
    case 2:
      return call('e2', 'browser_click', { ref: firstRef(p, '장바구니 담기') });
    case 3:
      return call('e3', 'browser_open', { url: `${shop}/cart` });
    case 4:
      return call('e4', 'browser_read');
    case 5:
      return call('e5', 'ask_permission', {
        emoji: '🛒',
        title: '쿠키 세트를 주문할까요?',
        rows: [{ label: '합계', value: '12,000원' }],
        options: [{ label: '주문하기' }, { label: '그만두기' }],
      });
    case 6:
      return p.json.includes('「주문하기」 버튼을 눌렀다') ? call('e6', 'browser_click', { ref: lastRef(p, 'button', '주문하기') }) : textReply('주문하지 않았어요');
    case 7:
      return call('e7', 'browser_read');
    default:
      return textReply('주문했어요');
  }
};

it.runIf(process.env.CI)('CI 에는 시험용 Chromium 이 있다', () => {
  expect(exe).toBeTruthy();
});

describe.skipIf(!exe)('허락 카드 e2e', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(async () => {
    await e.close();
  });

  /** 새 가게·새 브라우저에서 작업을 돌리고, 허락 카드가 뜨면 `optionId` 버튼을 누른다. */
  const runWithAnswer = async (optionId: 'o1' | 'o2') => {
    const shop = await openShop(exe!);
    try {
      const { router, seen } = scriptedRouter(script(shop.url));
      const userId = await newSettingUser(e);
      const { taskId } = await seedTask(e, userId, [{ id: 'e0', name: 'browser_open', input: { url: `${shop.url}/` } }]);
      const events = await collectEvents(e, userId);

      const done = runTask({ db: e.t.db, redis: e.redis, router, computer: shop.computer }, taskId);
      // 카드가 뜨기 전에 작업이 끝나면 기다리지 않고 바로 드러낸다.
      await Promise.race([
        events.until(() => events.got.some((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@2')),
        done.then(() => {
          throw new Error(`허락 카드 없이 끝났다: ${seen.at(-1)?.json.slice(-600)}`);
        }),
      ]);
      expect((await shop.hits())['/done']).toBe(0);
      const [request] = await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId));
      // 모델이 빠뜨린 가게 줄은 지금 연 페이지에서 채운다(#252).
      expect((request!.rows as unknown[])[0]).toEqual({ label: '사이트', value: new URL(shop.url).hostname });
      expect(await answerPermission({ db: e.t.db, redis: e.redis, now: Date.now }, { userId, requestId: request!.id, optionId })).toBe('ok');
      await done;

      const [task] = await e.t.db.select().from(tasks).where(eq(tasks.id, taskId));
      const steps = await e.t.db.select().from(taskSteps).where(eq(taskSteps.taskId, taskId)).orderBy(taskSteps.seq);
      return { status: task!.status, tools: steps.map((s) => s.tool), hits: await shop.hits(), last: seen.at(-1)!.json };
    } finally {
      await shop.close();
    }
  };

  const BEFORE = ['browser_open', 'browser_read', 'browser_click', 'browser_open', 'browser_read', 'ask_permission'];

  it('승인하면 「주문하기」까지 눌러 주문 완료에 닿는다', async () => {
    const r = await runWithAnswer('o1');
    expect(r.tools).toEqual([...BEFORE, 'browser_click', 'browser_read']);
    expect(r.hits['/done']).toBe(1);
    expect(r.last).toContain('주문 완료');
    expect(r.status).toBe('succeeded');
  }, 20_000);

  it('거절하면 주문하지 않고 작업은 성공으로 끝난다', async () => {
    const r = await runWithAnswer('o2');
    expect(r.tools).toEqual(BEFORE);
    expect(r.hits['/done']).toBe(0);
    expect(r.status).toBe('succeeded');
  }, 20_000);
});
