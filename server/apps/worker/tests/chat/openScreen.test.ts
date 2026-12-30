import { and, eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, contacts, devices, messages, users } from '@pickle/db';
import type { ModelRouter } from '@pickle/agent';
import { postMessage } from '@pickle/events';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

describe('open_screen', () => {
  it('화면을 여는 카드를 채팅에 올리고 말을 잇는다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        (step += 1) === 1 ? toolReply([{ id: 's1', name: 'open_screen', input: { target: 'invite' } }]) : textReply('여기서 초대 링크를 만들 수 있어요.'),
    });
    const router: ModelRouter = { model: () => model };
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '친구 초대하고 싶어' } });
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, message.id);
    const [card] = await e.t.db.select().from(cards).where(eq(cards.userId, userId));
    expect(card).toMatchObject({ bundleRef: 'screen-card@1', state: { target: 'invite', buttonLabel: '초대 링크 열기' } });
    expect(step).toBe(2);
  });

  it('연락처 카드는 내 연락처의 id 일 때만 올리고, 단계는 바꾸지 않는다', async () => {
    const userId = await newSettingUser(e);
    const other = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const [mine] = await e.t.db.insert(contacts).values({ userId, peerUserId: other, alias: '민수' }).returning();
    const [theirs] = await e.t.db.insert(contacts).values({ userId: other, peerUserId: userId, alias: '지은' }).returning();
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () =>
        (step += 1) === 1
          ? toolReply([
              { id: 's1', name: 'open_screen', input: { target: 'contact', contactId: theirs!.id } },
              { id: 's2', name: 'open_screen', input: { target: 'contact', contactId: mine!.id } },
              { id: 's3', name: 'open_screen', input: { target: 'sharing' } },
            ])
          : textReply('여기서 바꿀 수 있어요.'),
    });
    const router: ModelRouter = { model: () => model };
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '민수한테는 더 알려 줘' } });
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, message.id);
    const rows = await e.t.db.select().from(cards).where(eq(cards.userId, userId));
    const states = rows.map((r) => r.state as { target: string; contactId?: string });
    expect(states.map((s) => [s.target, s.contactId]).sort()).toEqual([
      ['contact', mine!.id],
      ['sharing', undefined],
    ]);
    const [kept] = await e.t.db.select({ level: contacts.level }).from(contacts).where(eq(contacts.id, mine!.id));
    expect(kept!.level).toBe('stranger');
  });

  it('보낸 파일·사진이 어디 있냐는 말에는 보관함을 여는 카드를 올린다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    let step = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => ((step += 1) === 1 ? toolReply([{ id: 's1', name: 'open_screen', input: { target: 'archive' } }]) : textReply('보관함에 있어요.')),
    });
    const router: ModelRouter = { model: () => model };
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '내가 보낸 파일들은 어디서 봐?' } });
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, message.id);
    const [card] = await e.t.db.select().from(cards).where(eq(cards.userId, userId));
    expect(card).toMatchObject({ bundleRef: 'screen-card@1', state: { target: 'archive', buttonLabel: '보관함 열기' } });
    expect(JSON.stringify(model.doGenerateCalls[0]!.tools)).toContain('보낸 파일');
  });

  it('어둡게 해 달라는 말은 아이폰만 display 카드이고, 안드로이드는 휴대폰 설정을 말하게 한다', async () => {
    const cardsAfter = async (model: string) => {
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      await e.t.db.insert(devices).values({ userId, model });
      let step = 0;
      const llm = new MockLanguageModelV4({
        doGenerate: async () => ((step += 1) === 1 ? toolReply([{ id: 's1', name: 'open_screen', input: { target: 'display' } }]) : textReply('알겠어요.')),
      });
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '화면 어둡게 해 줘' } });
      await createTurnRunner({ model: () => llm })({ db: e.t.db, redis: e.redis }, userId, message.id);
      return { rows: await e.t.db.select().from(cards).where(eq(cards.userId, userId)), prompts: JSON.stringify(llm.doGenerateCalls.map((c) => c.prompt)) };
    };
    const android = await cardsAfter('SM-S921N');
    expect(android.rows).toEqual([]);
    expect(android.prompts).toContain('휴대폰 설정에서 바꾼다');
    expect((await cardsAfter('iPhone')).rows).toMatchObject([{ state: { target: 'display' } }]);
  });

  it('도구 없이 단추를 올렸다고 하면 한 번 다시 시키고, 그래도면 못 올렸다고 한다', async () => {
    const run = async (second: ReturnType<typeof toolReply>) => {
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      let step = 0;
      const llm = new MockLanguageModelV4({ doGenerate: async () => ((step += 1) === 2 ? second : textReply('단추를 올렸어요.')) });
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '주소록 다시 불러와 줘' } });
      await createTurnRunner({ model: () => llm })({ db: e.t.db, redis: e.redis }, userId, message.id);
      const texts = (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text')))).map((m) => (m.body as { text: string }).text);
      return { texts, rows: await e.t.db.select().from(cards).where(eq(cards.userId, userId)) };
    };
    const made = await run(toolReply([{ id: 's1', name: 'open_screen', input: { target: 'archive' } }]));
    expect(made.rows).toHaveLength(1);
    expect(made.texts).toContain('단추를 올렸어요.');
    const missed = await run(textReply('단추를 올렸어요.'));
    expect(missed.rows).toEqual([]);
    expect(missed.texts).toEqual(['단추를 올리지 못했어요. 부탁을 다시 말해 주세요.']);
  });

  it('앞에도 이번에도 없는 단추를 누르라고 하면 open_screen 만 주고 다시 시킨다. 올린 단추는 이력에 남아 다시 가리킬 수 있다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    let step = 0;
    const llm = new MockLanguageModelV4({
      doGenerate: async () => {
        step += 1;
        if (step === 2) return toolReply([{ id: 's1', name: 'open_screen', input: { target: 'archive' } }]);
        return textReply('아래 단추로 보관함을 열어 주세요.');
      },
    });
    const say = async (text: string) => {
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text } });
      await createTurnRunner({ model: () => llm })({ db: e.t.db, redis: e.redis }, userId, message.id);
    };
    await say('보낸 사진 보고 싶어');
    expect(llm.doGenerateCalls[1]!.tools!.map((t) => t.name)).toEqual(['open_screen']);
    expect(llm.doGenerateCalls[2]!.tools!.length).toBeGreaterThan(1);
    expect(await e.t.db.select().from(cards).where(eq(cards.userId, userId))).toHaveLength(1);
    await say('어디 있다고?');
    expect(step).toBe(4);
    expect(JSON.stringify(llm.doGenerateCalls[3]!.prompt)).toContain('도구를 불러 「보관함 열기」 단추를 올렸다');
  });

  it('화면을 열까 되묻기만 하면 한 번 다시 시킨다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    let step = 0;
    const llm = new MockLanguageModelV4({
      doGenerate: async () => ((step += 1) === 2 ? toolReply([{ id: 's1', name: 'open_screen', input: { target: 'archive' } }]) : textReply(step === 1 ? '보관함 화면을 열어 드릴까요?' : '여기서 볼 수 있어요.')),
    });
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '보관함 보여 줘' } });
    await createTurnRunner({ model: () => llm })({ db: e.t.db, redis: e.redis }, userId, message.id);
    expect(await e.t.db.select().from(cards).where(eq(cards.userId, userId))).toHaveLength(1);
  });
});
