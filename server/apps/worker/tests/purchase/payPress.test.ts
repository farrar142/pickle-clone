import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { permissionRequests, permissionRules, pickles } from '@pickle/db';
import { permissionChannel } from '@pickle/events';
import { PAY_APPROVAL_TEXT } from '@pickle/core/purchase/payGate.js';
import { runTask } from '../../src/run/task.js';
import { FakeComputer, fakePayVerdict, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const computer = new FakeComputer();
computer.outcome = (tool) => ({ ok: true, label: `${tool} 했어요`, text: '- heading "컵" [ref=e0]\n- button "결제하기" [ref=e1]' });
let handler: (p: Prompt) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p) => handler(p), '🛒 컵 주문', (i) => ({ ...fakePayVerdict(i), rule: i.rules.length }));

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const pay = (id: string) => toolReply([{ id, name: 'browser_click', input: { ref: 'e1' } }]);
const deps = (onCard: () => void = () => {}) => ({ db: e.t.db, redis: e.redis, router: scripted.router, computer, permission: { maxHolding: 100, slots: 101 }, push: { sendTaskFinished: async () => {}, sendPermissionRequest: async () => onCard() } as never });
const clicks = () => computer.runs.filter((r) => r.tool === 'browser_click').length;

async function userAt(autonomy: string, rule?: string) {
  const userId = await newSettingUser(e);
  await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy } });
  if (rule) await e.t.db.insert(permissionRules).values({ userId, no: 1, text: rule });
  computer.runs.length = 0;
  return seedTask(e, userId, [SEARCH]);
}

describe('결제 버튼은 허락한 뒤에만 누른다', () => {
  it.each(['ask_always', 'ask_irreversible'])('%s: 승인이 없으면 누르지 않고, 승인하면 한 번 누른다', async (level) => {
    const { taskId } = await userAt(level);
    handler = (p) => {
      if (p.json.includes('"k3"')) return textReply('주문했어요');
      if (p.json.includes('"k2"')) return pay('k3');
      if (p.json.includes('버튼을 눌렀다')) return pay('k2');
      if (p.json.includes('"k1"')) return toolReply([{ id: 'p1', name: 'ask_permission', input: { emoji: '🛒', title: '컵을 결제할까요?', rows: [{ label: '금액', value: '12,000원' }], options: [{ label: '결제하기' }, { label: '그만두기' }] } }]);
      return pay('k1');
    };
    let notify!: () => void;
    const asked = new Promise<void>((r) => (notify = r));
    const done = runTask(deps(notify), taskId);
    await asked;
    expect(clicks()).toBe(0);
    expect(scripted.seen.at(-1)!.json).toContain(PAY_APPROVAL_TEXT);
    await e.t.db.update(permissionRequests).set({ status: 'answered', optionId: 'o1', answerText: '결제하기', answeredBy: 'button', answeredAt: new Date() }).where(eq(permissionRequests.taskId, taskId));
    await e.redis.publish(permissionChannel(taskId), 'x');
    await done;
    // 승인 하나로는 한 번만 누른다.
    expect(clicks()).toBe(1);
  });

  it.each([
    ['ask_when_needed', undefined],
    ['ask_always', '컵 주문은 그냥 해 줘'],
  ])('%s, 예외 %s: 그대로 누른다', async (level, rule) => {
    const { taskId } = await userAt(level, rule);
    handler = (p) => (p.json.includes('"k1"') ? textReply('주문했어요') : pay('k1'));
    await runTask(deps(), taskId);
    expect(clicks()).toBe(1);
  });
});
