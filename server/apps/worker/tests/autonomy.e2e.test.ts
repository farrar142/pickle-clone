import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { messages, permissionRequests, pickles, tasks, users } from '@pickle/db';
import { AUTONOMY_GUIDES, type ModelRouter } from '@pickle/agent';
import { postMessage } from '@pickle/events';
import { findChromium } from '../../../packages/computer/tests/chromium.js';
import { listRules } from '../src/settings.js';
import { runTask } from '../src/task.js';
import { createTurnRunner } from '../src/turn.js';
import { textReply, toolReply, type Prompt } from './computerHelpers.js';
import { collectEvents, createEnv, newSettingUser, withoutNow, type Env } from './helpers.js';
import { firstRef, lastRef, openShop } from './shopHelpers.js';

/**
 * 채팅으로 하는 허락 답·예외·수준 변경 e2e(둘째 조각 명세 §6·§12): 대화 차례 → 작업 → 가짜 가게 + 실제 Chromium.
 * 모델만 대본이다. 작업 모델은 받은 시스템 프롬프트의 예외를 보고 물을지 정한다.
 */
const exe = findChromium();
const ORDER = '쿠키 세트 주문해 줘';
const EXCEPTION = '쿠키 가게 주문은 그냥 해 줘';
const call = (id: string, name: string, input: unknown = {}) => toolReply([{ id, name, input }]);

describe.skipIf(!exe)('채팅 답·예외·수준 변경 e2e', () => {
  let e: Env;
  let shop: Awaited<ReturnType<typeof openShop>>;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(async () => {
    await e.close();
  });
  beforeEach(async () => {
    shop = await openShop(exe!);
  });
  afterEach(async () => {
    await shop.close();
  });

  /** 대화 차례가 부를 `set_*`. 없으면 말풍선으로 답한다. */
  let setting: { name: string; input: unknown } | null = null;
  let orders = 0;
  let step = 0;
  let taskSystem = '';

  /** 작업: 담기 → 장바구니 → (예외가 없으면 허락) → 주문. */
  const work = (p: Prompt) => {
    const id = `t${orders}-${(step += 1)}`;
    taskSystem = p.system;
    const free = p.system.includes(`[1] ${EXCEPTION}`);
    switch (step) {
      case 1:
        return call(id, 'browser_read');
      case 2:
        return call(id, 'browser_click', { ref: firstRef(p, '장바구니 담기') });
      case 3:
        return call(id, 'browser_open', { url: `${shop.url}/cart` });
      case 4:
        return call(id, 'browser_read');
      case 5:
        return free
          ? call(id, 'browser_click', { ref: lastRef(p, 'button', '주문하기') })
          : call(id, 'ask_permission', { emoji: '🛒', title: '쿠키 세트를 주문할까요?', rows: [{ label: '합계', value: '12,000원' }], options: [{ label: '주문하기' }, { label: '그만두기' }] });
      case 6:
        if (free) return call(id, 'browser_read');
        return p.json.includes('「주문하기」에 해당') ? call(id, 'browser_click', { ref: lastRef(p, 'button', '주문하기') }) : textReply('주문하지 않았어요');
      case 7:
        return free ? textReply('주문했어요') : call(id, 'browser_read');
      default:
        return textReply('주문했어요');
    }
  };

  /** 대화 차례와 작업이 같은 모델을 쓴다. 대화 차례에만 `set_*` 도구가 있다. */
  const main = new MockLanguageModelV4({
    doGenerate: async (o) => {
      const prompt = withoutNow(o.prompt as Array<{ role: string; content: unknown }>);
      const p: Prompt = { system: String(prompt[0]!.content), roles: prompt.slice(1).map((m) => m.role), json: JSON.stringify(prompt), tools: (o.tools ?? []).map((t) => t.name) };
      if (!p.tools.includes('set_permission_rule')) return work(p) as never;
      const said = JSON.stringify(prompt.filter((m) => m.role === 'user').at(-1)!.content);
      if (p.roles.at(-1) === 'tool') return textReply(setting?.name === 'set_permission_rule' ? '기억할게요' : '') as never;
      if (said.includes(ORDER)) {
        orders += 1;
        step = 0;
        return call(`t${orders}-0`, 'browser_open', { url: `${shop.url}/` }) as never;
      }
      if (setting) return toolReply([{ id: 's', ...setting }]) as never;
      return textReply('주문할까요, 그만둘까요?') as never;
    },
  });
  /** 가벼운 모델: 채팅 답 판정, 작업 제목. */
  const light = new MockLanguageModelV4({
    doGenerate: async (o) => {
      const names = (o.tools ?? []).map((t) => t.name);
      if (names.includes('judge')) {
        const json = JSON.stringify(o.prompt);
        const requestId = /requestId=([0-9a-f-]{36})/.exec(json)![1]!;
        const optionId = json.includes('응 주문해') ? 'o1' : json.includes('아니 그만둬') ? 'o2' : null;
        return toolReply([{ id: 'j', name: 'judge', input: { kind: optionId ? 'answer' : 'other', requestId: optionId ? requestId : null, optionId } }]);
      }
      return textReply(names.length > 0 ? '' : '쿠키 주문');
    },
  });
  const router: ModelRouter = { model: (role) => (role === 'main' ? main : light) };

  async function newChat() {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy: 'ask_irreversible' }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy: 'ask_irreversible' } });
    const events = await collectEvents(e, userId);
    const queued: string[] = [];
    const turn = createTurnRunner(router, { computerQueue: { enqueue: async (taskId) => void queued.push(taskId) } });
    let said = 0;
    const say = async (text: string) => {
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `s${(said += 1)}` });
      await turn({ db: e.t.db, redis: e.redis }, userId, message.id);
    };
    const bubbles = async () =>
      (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text);
    const cards = () => events.got.filter((g) => g.type === 'card.created' && (g.payload as { bundleRef: string }).bundleRef === 'permission-card@1').length;

    /** 주문을 시켜 작업을 돌린다. `asked` 는 허락 카드가 뜨면 true, 카드 없이 끝나면 false 다. */
    const order = async () => {
      const before = cards();
      await say(ORDER);
      const taskId = queued.at(-1)!;
      const done = runTask({ db: e.t.db, redis: e.redis, router, computer: shop.computer }, taskId);
      const asked = await Promise.race([events.until(() => cards() > before), done.then(() => cards() > before)]);
      const request = async () => (await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId)))[0];
      const status = async () => (await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]!.status;
      return { asked, done, request, status };
    };
    return { userId, say, order, bubbles };
  }

  const done = async () => (await shop.hits())['/done'];

  it('채팅의 모호한 말에는 되묻고 카드를 둔 채, 분명한 승인에 주문한다', async () => {
    setting = null;
    const chat = await newChat();
    const o = await chat.order();
    expect(o.asked).toBe(true);

    await chat.say('음 글쎄');
    expect(await chat.bubbles()).toContain('주문할까요, 그만둘까요?');
    expect((await o.request())!.status).toBe('open');
    expect(await done()).toBe(0);

    await chat.say('응 주문해');
    await o.done;
    expect(await o.request()).toMatchObject({ answeredBy: 'chat', optionId: 'o1' });
    expect(await done()).toBe(1);
    expect(await o.status()).toBe('succeeded');
  }, 20_000);

  it('채팅으로 거절하면 주문하지 않고 작업은 성공으로 끝난다', async () => {
    setting = null;
    const chat = await newChat();
    const o = await chat.order();
    await chat.say('아니 그만둬');
    await o.done;
    expect(await o.request()).toMatchObject({ answeredBy: 'chat', optionId: 'o2' });
    expect(await done()).toBe(0);
    expect(await o.status()).toBe('succeeded');
  }, 20_000);

  it('예외를 저장하면 허락 없이 주문하고, 지우면 다시 묻는다', async () => {
    const chat = await newChat();
    setting = { name: 'set_permission_rule', input: { op: 'add', text: EXCEPTION, quote: EXCEPTION, lasting: EXCEPTION } };
    await chat.say(EXCEPTION);
    expect(await listRules(e.t.db, chat.userId)).toEqual([{ no: 1, text: EXCEPTION }]);

    const free = await chat.order();
    expect(free.asked).toBe(false);
    await free.done;
    expect(await done()).toBe(1);
    expect(await free.status()).toBe('succeeded');

    setting = { name: 'set_permission_rule', input: { op: 'remove', no: 1, quote: '그 예외 없애 줘' } };
    await chat.say('그 예외 없애 줘');
    expect(await listRules(e.t.db, chat.userId)).toEqual([]);

    const again = await chat.order();
    expect(again.asked).toBe(true);
    await chat.say('아니 그만둬');
    await again.done;
    expect(await done()).toBe(1);
  }, 20_000);

  it('수준을 채팅으로 바꾸면 알림 한 줄이 남고 다음 작업의 지침이 바뀐다', async () => {
    const chat = await newChat();
    setting = { name: 'set_autonomy_level', input: { level: 'ask_when_needed', quote: '알아서 해도 돼' } };
    await chat.say('이제 알아서 해도 돼');
    expect(await chat.bubbles()).toEqual(['이제부터 「필요할 때만 허락 받기」로 일할게요. 허락이 필요하다고 생각할 때만 여쭤볼게요.']);

    setting = null;
    const o = await chat.order();
    expect(taskSystem).toContain(AUTONOMY_GUIDES.ask_when_needed.guide);
    expect(taskSystem).not.toContain(AUTONOMY_GUIDES.ask_irreversible.guide);
    await chat.say('아니 그만둬');
    await o.done;
  }, 20_000);
});
