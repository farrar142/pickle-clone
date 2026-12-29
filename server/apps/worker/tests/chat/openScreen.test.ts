import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, users } from '@pickle/db';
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
});
