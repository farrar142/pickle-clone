import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig, NOT_CONFIGURED_TEXT, TURN_FAILED_TEXT, type ModelRouter } from '@pickle/agent';
import { messages, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { startWorkers, type Workers } from '../src/workers.js';
import { createTurnRunner } from '../src/turn.js';
import { collectEvents, createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
let workers: Workers;
let router: ModelRouter;
const prompts: Array<Array<{ role: string; content: unknown }>> = [];
let nextReply: () => string | Error = () => '안녕하세요!';

const reply = (text: string) =>
  ({
  content: [{ type: 'text' as const, text }],
  finishReason: { unified: 'stop' as const, raw: 'stop' },
  usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
  warnings: [],
  }) as never;

beforeAll(async () => {
  e = await createEnv();
  const model = new MockLanguageModelV4({
    doGenerate: async (o) => {
      prompts.push(o.prompt as never);
      const r = nextReply();
      if (r instanceof Error) throw r;
      return reply(r);
    },
  });
  router = { model: () => model };
  workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, runTurn: createTurnRunner(router) });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const userSays = async (userId: string, text: string, clientId: string) => (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId })).message;

describe('대화 차례', () => {
  it('사용자 말 → 큐 → 목 모델 → 피클 말풍선 message.created, 상태 줄은 생각 중 → 입력 중 → 없음', async () => {
    const userId = await newSettingUser(e, '지은');
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '자기소개' }, clientId: 'intro' });
    const c = await collectEvents(e, userId);
    nextReply = () => '네, 지은님! 무엇을 도와드릴까요?';
    const msg = await userSays(userId, '안녕 피클', 'c1');
    await e.queues.chatQueue.enqueueTurn(userId, msg.id);

    const bubble = await c.until(() => c.got.find((g) => g.type === 'message.created' && (g.payload as { message: { role: string } }).message.role === 'pickle'));
    expect((bubble.payload as { message: { body: { text: string } } }).message.body.text).toBe('네, 지은님! 무엇을 도와드릴까요?');
    await c.until(() => c.got.filter((g) => g.type === 'status.changed').length >= 3);
    expect(c.got.filter((g) => g.type === 'status.changed').map((g) => (g.payload as { text: string | null }).text)).toEqual(['생각 중...', '입력 중…', null]);

    // 모델이 받은 입력: 시스템 프롬프트 + 이력(맨 앞 피클 자기소개는 뗌) + 방금 한 말
    const p = prompts.at(-1)!;
    expect(String(p[0]!.content)).toContain('지은님 대신 일하는');
    expect(p.slice(1).map((m) => m.role)).toEqual(['user']);
    expect(JSON.stringify(p.at(-1))).toContain('안녕 피클');
  });

  it('같은 말에 대한 차례가 다시 돌아도 답은 한 번', async () => {
    const userId = await newSettingUser(e);
    nextReply = () => '한 번만';
    const msg = await userSays(userId, '질문', 'c1');
    const deps = { db: e.t.db, redis: e.redis };
    const run = createTurnRunner(router);
    await run(deps, userId, msg.id);
    const calls = prompts.length;
    await run(deps, userId, msg.id);
    expect(prompts.length).toBe(calls); // 두 번째는 모델을 부르지도 않는다
    const rows = await e.t.db.select().from(messages).where(eq(messages.userId, userId));
    expect(rows.filter((r) => r.role === 'pickle')).toHaveLength(1);
  });

  it('모델이 실패하면 안내 말풍선을 낸다', async () => {
    const userId = await newSettingUser(e);
    nextReply = () => new Error('boom');
    const msg = await userSays(userId, '질문', 'c1');
    const err = console.error;
    console.error = () => {};
    try {
      await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, msg.id);
    } finally {
      console.error = err;
    }
    const [r] = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle');
    expect(r!.body).toEqual({ text: TURN_FAILED_TEXT });
  });

  it('자격이 없으면 앱에 보일 안내 말풍선을 낸다', async () => {
    const userId = await newSettingUser(e);
    const msg = await userSays(userId, '질문', 'c1');
    await createTurnRunner(createModelRouter(loadLlmConfig({})))({ db: e.t.db, redis: e.redis }, userId, msg.id);
    const [r] = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle');
    expect(r!.body).toEqual({ text: NOT_CONFIGURED_TEXT });
  });
});
