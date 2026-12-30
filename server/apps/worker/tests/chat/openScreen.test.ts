import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, contacts, users } from '@pickle/db';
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
});
