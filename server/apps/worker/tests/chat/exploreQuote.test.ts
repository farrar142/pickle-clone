import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { listRules } from '@pickle/core/base/settings.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const QUOTE = '결제는 앞으로 항상 먼저 물어봐';
const scripted = scriptedRouter((p) => (p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply([{ id: 'r1', name: 'set_permission_rule', input: { op: 'add', text: QUOTE, quote: QUOTE, lasting: QUOTE } }])));
const run = createTurnRunner(scripted.router, { computerQueue: { enqueue: async () => {} } });

describe('둘러보기 「제안」에서 보낸 말', () => {
  let e: Env;
  beforeAll(async () => {
    e = await createEnv();
  });
  afterAll(() => e.close());

  const say = async (body: Record<string, unknown>) => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body, clientId: 'c1' });
    await run({ db: e.t.db, redis: e.redis }, userId, message.id);
    return listRules(e.t.db, userId);
  };

  it('`quote` 검사에서 사용자의 말로 치지 않는다. 표시 없는 말은 그대로다', async () => {
    expect(await say({ text: QUOTE, fromExplore: true })).toEqual([]);
    expect(scripted.seen.at(-1)!.json).toContain('quote 가 사용자의 가장 최근 말에 없어');
    expect(await say({ text: QUOTE })).toHaveLength(1);
  });
});
