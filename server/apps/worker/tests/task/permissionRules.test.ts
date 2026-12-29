import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, messages, permissionRules, pickles, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { runTask } from '../../src/run/task.js';
import { addRule, listRules } from '@pickle/core/base/settings.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { FakeComputer, scriptedRouter, SEARCH, seedTask, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let handler: (p: Prompt, n: number) => unknown = () => textReply('기본');
const scripted = scriptedRouter((p, n) => handler(p, n));
const run = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => {} } });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};
let said = 0;
const say = async (userId: string, text: string) => {
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `s${(said += 1)}` });
  await run({ db: e.t.db, redis: e.redis }, userId, message.id);
  return message.id;
};
const rule = (input: Record<string, unknown>) => ({ id: 'r1', name: 'set_permission_rule', input });
const add = (text: string, quote = text) => rule({ op: 'add', text, quote, lasting: quote });
const pickleTexts = async (userId: string) =>
  (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).filter((m) => m.role === 'pickle' && m.kind === 'text').map((m) => (m.body as { text: string }).text);
/** 첫 호출은 `calls`, 도구 결과를 받은 호출은 `after`. */
const script = (calls: Parameters<typeof toolReply>[0], after = '알겠어요') => {
  handler = (p) => (p.roles.at(-1) === 'tool' ? textReply(after) : toolReply(calls));
};

describe('채팅으로 예외 저장·삭제', () => {
  it('저장하면 결과를 돌려 다시 부르고, 다음 호출의 프롬프트에 번호와 우선 문장이 실린다. 번호로 지운다', async () => {
    const userId = await newUser();
    const text = '앞으로 OO에 보내는 이메일은 그냥 보내 줘';
    script([add(text)], '기억할게요');
    await say(userId, text);
    expect(await listRules(e.t.db, userId)).toEqual([{ no: 1, text }]);
    expect(await pickleTexts(userId)).toEqual(['기억할게요']);
    expect(scripted.seen.at(-1)!.system).toContain(`사용자가 정해 둔 예외(수준보다 우선한다. 적힌 대로 따른다):\n[1] ${text}`);

    script([rule({ op: 'remove', no: 1, quote: '그 예외 없애 줘' })], '지웠어요');
    await say(userId, '그 예외 없애 줘');
    expect(await listRules(e.t.db, userId)).toEqual([]);
    expect(scripted.seen.at(-1)!.system).not.toContain('사용자가 정해 둔 예외');
    // 이미 없는 번호를 지우는 것도 성공이다.
    await say(userId, '그 예외 없애 줘');
    expect(scripted.seen.at(-1)!.json).toContain('\\"ok\\":true');
  });

  it('quote 가 가장 최근 말에 없으면 저장하지 않는다', async () => {
    const userId = await newUser();
    script([add('결제는 그냥 해')], '저장하지 않았어요');
    await say(userId, '안녕');
    expect(await listRules(e.t.db, userId)).toEqual([]);
    expect(scripted.seen.at(-1)!.json).toContain('quote 가 사용자의 가장 최근 말에 없어');
  });

  it('다음 일에도 적용하라는 부분(lasting)이 말에 없으면 저장하지 않는다: 「다 그만둬」는 예외가 아니다(#285)', async () => {
    const userId = await newUser();
    for (const extra of [{}, { lasting: '앞으로' }]) {
      script([rule({ op: 'add', text: '다 그만둬', quote: '다 그만둬', ...extra })], '알겠어요');
      await say(userId, '다 그만둬');
    }
    expect(await listRules(e.t.db, userId)).toEqual([]);
  });

  it('20개가 차면 거절하고 전하게 한다. 같은 글은 새로 만들지 않는다', async () => {
    const userId = await newUser();
    for (let i = 1; i <= 20; i += 1) await addRule(e.t.db, userId, `예외 ${i}`);
    script([add('하나 더')], '가득 찼어요');
    await say(userId, '하나 더');
    expect(scripted.seen.at(-1)!.json).toContain('예외가 가득 찼어요. 지울 것을 고르세요');
    expect(await addRule(e.t.db, userId, '예외 3')).toBe('ok');
    expect(await listRules(e.t.db, userId)).toHaveLength(20);
  });

  it('동시에 더해도 번호가 겹치지 않고 20개를 넘지 않는다', async () => {
    const userId = await newUser();
    for (let i = 1; i <= 18; i += 1) await addRule(e.t.db, userId, `예외 ${i}`);
    const out = await Promise.all(['가', '나', '다', '라'].map((t) => addRule(e.t.db, userId, t)));
    expect(out.filter((o) => o === 'full')).toHaveLength(2);
    expect((await e.t.db.select().from(permissionRules).where(eq(permissionRules.userId, userId))).map((r) => r.no).sort((a, b) => a - b)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('빈 답은 정상이고, 호출은 한 차례에 3번까지다', async () => {
    const userId = await newUser();
    handler = () => toolReply([add('그냥 해')]);
    const before = scripted.seen.length;
    await say(userId, '그냥 해');
    expect(scripted.seen.length - before).toBe(3);
    expect(await pickleTexts(userId)).toEqual([]);
  });

  it('컴퓨터 도구와 함께 부르면 먼저 실행해 결과를 작업에 넘긴다', async () => {
    const userId = await newUser();
    handler = () => toolReply([add('그냥 해'), SEARCH]);
    const messageId = await say(userId, '그냥 해 그리고 서울 맛집 찾아줘');
    const [task] = await e.t.db.select().from(tasks).where(eq(tasks.messageId, messageId));
    expect(task!.handoff).toMatchObject({ calls: [{ id: 'c1' }], doneResults: [{ ok: true, call: { id: 'r1' } }] });

    handler = () => textReply('찾았어요');
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer() }, task!.id);
    const sent = scripted.seen.at(-1)!;
    expect(sent.json).toContain('"toolCallId":"r1"');
    expect(sent.json).toContain('"toolCallId":"c1"');
    expect(sent.system).toContain('[1] 그냥 해');
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, task!.id)))[0]!.status).toBe('succeeded');
  });

  it('작업 루프의 모델에는 set_* 가 보이지 않는다', async () => {
    const userId = await newUser();
    const { taskId } = await seedTask(e, userId);
    handler = () => textReply('끝');
    await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer() }, taskId);
    expect(scripted.seen.at(-1)!.tools).toContain('browser_open');
    expect(scripted.seen.at(-1)!.tools).not.toContain('set_permission_rule');
  });
});

describe('채팅으로 자율 수준 바꾸기', () => {
  const set = (level: string, quote: string, more = false) => ({ id: 'r1', name: 'set_autonomy_level', input: { level, quote, other_request: more } });
  const withPickle = async () => {
    const userId = await newUser();
    await e.t.db.insert(pickles).values({ userId, name: '콩이', autonomy: 'ask_always' }).onConflictDoUpdate({ target: pickles.userId, set: { autonomy: 'ask_always' } });
    return userId;
  };
  const changes = async (userId: string) => (await e.t.db.select().from(events).where(eq(events.userId, userId))).filter((ev) => ev.type === 'autonomy.changed');

  it('값·이벤트·알림 말풍선 한 줄을 남기고, 다음 호출부터 새 지침이 실린다. 모델의 빈 답은 정상이다', async () => {
    const userId = await withPickle();
    script([set('ask_when_needed', '알아서 해도 돼', true)], '');
    const before = scripted.seen.length;
    await say(userId, '이제 알아서 해도 돼');
    const [first, second] = scripted.seen.slice(before);
    expect(second!.system).not.toBe(first!.system);
    expect(second!.json).toContain('바꿨다는 말을 하지 않는다');
    expect((await changes(userId)).map((ev) => ev.payload)).toEqual([{ autonomy: 'ask_when_needed' }]);
    expect(await pickleTexts(userId)).toEqual(['이제부터 「필요할 때만 허락 받기」로 일할게요. 허락이 필요하다고 생각할 때만 여쭤볼게요.']);

    // 이미 그 값이면 알림이 없다.
    await say(userId, '알아서 해도 돼');
    expect(scripted.seen.at(-1)!.json).toContain('\\"unchanged\\":true');
    expect(await changes(userId)).toHaveLength(1);
    expect(await pickleTexts(userId)).toHaveLength(1);
  });

  it('다른 부탁이 없으면 알림 하나로 끝나고 모델을 다시 부르지 않는다(#251)', async () => {
    const userId = await withPickle();
    script([set('ask_when_needed', '알아서 해')], '앞으로는 알아서 진행할게요!');
    const before = scripted.seen.length;
    await say(userId, '알아서 해');
    expect(scripted.seen).toHaveLength(before + 1);
    expect(await pickleTexts(userId)).toEqual(['이제부터 「필요할 때만 허락 받기」로 일할게요. 허락이 필요하다고 생각할 때만 여쭤볼게요.']);
  });

  it('첫 선택지를 안 누른 사용자가 채팅으로 바꾸면 가입이 끝난다(#218)', async () => {
    const userId = await withPickle();
    await e.t.db.update(users).set({ onboardingStep: 'autonomy' }).where(eq(users.id, userId));
    script([set('ask_when_needed', '알아서 해')], '');
    await say(userId, '알아서 해');
    expect((await e.t.db.select().from(users).where(eq(users.id, userId)))[0]!.onboardingStep).toBe('done');
  });

  it('도구를 부르며 한 말은 알림과 겹치므로 말풍선이 되지 않는다(#192)', async () => {
    const userId = await withPickle();
    handler = (p) => {
      if (p.roles.at(-1) === 'tool') return textReply('');
      const r = toolReply([set('ask_when_needed', '알아서 해')]) as unknown as { content: unknown[] };
      return { ...r, content: [{ type: 'text', text: '네, 알아서 할게요!' }, ...r.content] } as never;
    };
    await say(userId, '알아서 해');
    expect(await pickleTexts(userId)).toEqual(['이제부터 「필요할 때만 허락 받기」로 일할게요. 허락이 필요하다고 생각할 때만 여쭤볼게요.']);
  });

  it('quote 가 말에 없으면 바꾸지 않는다', async () => {
    const userId = await withPickle();
    script([set('ask_when_needed', '알아서 해')], '그대로 둘게요');
    await say(userId, '안녕');
    expect(await changes(userId)).toEqual([]);
    expect(await pickleTexts(userId)).toEqual(['그대로 둘게요']);
  });
});
