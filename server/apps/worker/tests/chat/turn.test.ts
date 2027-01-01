import { eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHANGE_MISSED_TEXT, createModelRouter, loadLlmConfig, NOT_CONFIGURED_TEXT, TURN_FAILED_TEXT, TURN_NO_RESPONSE_TEXT, type ModelRouter } from '@pickle/agent';
import { messages, tasks, users } from '@pickle/db';
import { createTaskCard, postMessage } from '@pickle/events';
import { AUTONOMY_OPTIONS } from '@pickle/protocol';
import { startWorkers, type Workers } from '../../src/workers.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { collectEvents, createEnv, newSettingUser, withoutNow, type Env } from '../helpers.js';

let e: Env;
let workers: Workers;
let router: ModelRouter;
const prompts: Array<Array<{ role: string; content: unknown }>> = [];
const nowLines: string[] = [];
let nextReply: () => string | Error | 'hang' = () => '안녕하세요!';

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
      const prompt = o.prompt as Array<{ role: string; content: unknown }>;
      // 이어 보낸 말을 나누는 판정은 차례의 호출로 세지 않는다. 답이 어긋나면 처리 중에 온 말만 따로 본다.
      if (String(prompt[0]!.content).includes('starts 에')) return reply('{}');
      nowLines.push(JSON.stringify(prompt.at(-1)?.content));
      prompts.push(withoutNow(prompt) as never);
      const r = nextReply();
      if (r instanceof Error) throw r;
      if (r === 'hang') {
        // 응답이 오지 않는 연결: 차례의 시간 한도 신호가 끊을 때까지 붙잡힌다.
        // 부르기 전에 이미 끊긴 신호에는 abort 사건이 다시 오지 않는다.
        o.abortSignal?.throwIfAborted();
        await new Promise((_, reject) => o.abortSignal?.addEventListener('abort', () => reject(o.abortSignal!.reason), { once: true }));
      }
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

/** 대화가 열린 사용자(자율 수준 고르기 이후). */
const newChatUser = async (name = '지은') => {
  const userId = await newSettingUser(e, name);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};

describe('대화 차례', () => {
  it('사용자 말 → 큐 → 목 모델 → 피클 말풍선 message.created, 상태 줄은 생각 중... → 입력 중… → 없음', async () => {
    const userId = await newChatUser('지은');
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '자기소개' }, clientId: 'intro' });
    const c = await collectEvents(e, userId);
    nextReply = () => '네, 지은님! 무엇을 도와드릴까요?';
    const msg = await userSays(userId, '안녕 피클', 'c1');
    await e.queues.chatQueue.enqueueTurn(userId, msg.id);

    const bubble = await c.until(() => c.got.find((g) => g.type === 'message.created' && (g.payload as { message: { role: string } }).message.role === 'pickle'));
    expect((bubble.payload as { message: { body: { text: string } } }).message.body.text).toBe('네, 지은님! 무엇을 도와드릴까요?');
    await c.until(() => c.got.filter((g) => g.type === 'status.changed').length >= 3);
    expect(c.got.filter((g) => g.type === 'status.changed').map((g) => (g.payload as { text: string | null }).text)).toEqual(['생각 중...', '입력 중…', null]);
    // 집으면 전달, 그 말을 넣어 답을 만들기 시작하면 읽음이다.
    expect(c.got.filter((g) => g.type === 'message.receipt').map((g) => g.payload)).toEqual([{ messageIds: [msg.id], state: 'delivered' }, { messageIds: [msg.id], state: 'read' }]);

    // 모델이 받은 입력: 시스템 프롬프트 + 이력(맨 앞 피클 자기소개는 자리표시 사용자 말 뒤에 남김) + 방금 한 말
    const p = prompts.at(-1)!;
    expect(nowLines.at(-1)).toMatch(/\[지금\] \d{4}년 \d+월 \d+일 \(.\) \d\d:\d\d \(한국 시간\)/);
    expect(String(p[0]!.content)).toContain('지은님 대신 일하는');
    expect(p.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'user']); // 자리표시 · 자기소개 · 방금 한 말
    expect(JSON.stringify(p.at(-1))).toContain('안녕 피클');
  });

  it('처리 중에 온 말을 차례로 답할 때, 답의 언어는 그 차례의 말을 따른다', async () => {
    const userId = await newChatUser();
    const first = await userSays(userId, 'What can you do?', 'c1');
    const second = await userSays(userId, '그리고 뭐가 더 돼?', 'c2');
    // 앞 말을 처리하는 사이에 뒤 말이 왔다.
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '자기소개' }, clientId: 'intro' });
    nextReply = () => '네';
    const from = prompts.length;
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, second.id);
    const said = prompts.slice(from).map((p) => [String(p.at(-1)!.role), String(p[0]!.content).includes('Reply in English only')]);
    expect(said).toEqual([['user', true], ['user', false]]);
    expect(JSON.stringify(prompts[from]!.at(-1))).toContain(first.body.text as string);
  });

  it('같은 말에 대한 차례가 다시 돌아도 답은 한 번', async () => {
    const userId = await newChatUser();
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

  it('도구 없이 바꿨다고 하면 한 번 다시 시키고, 그래도면 못 바꿨다고 한다', async () => {
    const userId = await newChatUser();
    nextReply = () => '알림을 3시로 바꿨어요.';
    const calls = prompts.length;
    const msg = await userSays(userId, '알림 3시로 바꿔 줘', 'c1');
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, msg.id);
    expect(prompts.length).toBe(calls + 2);
    const said = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((r) => r.role === 'pickle');
    expect(said.map((r) => (r.body as { text: string }).text)).toEqual([CHANGE_MISSED_TEXT]);
  });

  it('모델이 실패하면 안내 말풍선을 낸다', async () => {
    const userId = await newChatUser();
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
    expect(r!.body).toEqual({ text: TURN_FAILED_TEXT, system: true, interrupted: true });
  });

  it('자격이 없으면 앱에 보일 안내 말풍선을 낸다', async () => {
    const userId = await newChatUser();
    const msg = await userSays(userId, '질문', 'c1');
    await createTurnRunner(createModelRouter(loadLlmConfig({})))({ db: e.t.db, redis: e.redis }, userId, msg.id);
    const [r] = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle');
    expect(r!.body).toEqual({ text: NOT_CONFIGURED_TEXT, system: true });
  });

  it('온보딩 전에는 모델을 부르지 않는다', async () => {
    const userId = await newSettingUser(e); // setting 단계
    const msg = await userSays(userId, '질문', 'c1');
    const calls = prompts.length;
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, msg.id);
    expect(prompts.length).toBe(calls);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle')).toHaveLength(0);
  });

  it('연달아 보낸 말은 마지막 말의 차례가 한 번만 답한다(앞 말의 차례는 건너뜀)', async () => {
    const userId = await newChatUser();
    nextReply = () => '모두 봤어요';
    const first = await userSays(userId, '하나', 'c1');
    const second = await userSays(userId, '둘', 'c2');
    const third = await userSays(userId, '셋', 'c3');
    const run = createTurnRunner(router);
    const deps = { db: e.t.db, redis: e.redis };
    const calls = prompts.length;
    await run(deps, userId, first.id);
    await run(deps, userId, second.id);
    expect(prompts.length).toBe(calls); // 뒤에 말이 더 있으니 모델을 부르지 않는다
    await run(deps, userId, third.id);
    expect(prompts.length).toBe(calls + 1);
    const last = JSON.stringify(prompts.at(-1)!.at(-1));
    for (const t of ['하나', '둘', '셋']) expect(last).toContain(t);
    expect((await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle')).toHaveLength(1);
  });

  it('앞 차례의 답은 다음 차례의 이력에 들어가 같은 말에 거듭 답하지 않는다', async () => {
    const userId = await newChatUser();
    const run = createTurnRunner(router);
    const deps = { db: e.t.db, redis: e.redis };
    nextReply = () => '첫 답';
    await run(deps, userId, (await userSays(userId, '질문1', 'c1')).id);
    nextReply = () => '둘째 답';
    await run(deps, userId, (await userSays(userId, '질문2', 'c2')).id);
    expect(prompts.at(-1)!.slice(1).map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(prompts.at(-1))).toContain('첫 답');
  });

  it('응답이 오지 않으면 차례의 시간 한도에서 끊고 실패 말풍선을 낸다(F12)', async () => {
    const userId = await newChatUser();
    nextReply = () => 'hang';
    const msg = await userSays(userId, '고마워. 다 되면 알려줘', 'c1');
    const err = console.error;
    const logged: string[] = [];
    console.error = (line: string) => void logged.push(String(line));
    try {
      await createTurnRunner(router, { deadlineMs: 30 })({ db: e.t.db, redis: e.redis }, userId, msg.id);
    } finally {
      console.error = err;
    }
    const [r] = (await e.t.db.select().from(messages).where(eq(messages.userId, userId))).filter((x) => x.role === 'pickle');
    expect(r!.body).toEqual({ text: TURN_NO_RESPONSE_TEXT, system: true });
    expect(JSON.parse(logged.find((l) => l.includes('turn_failed'))!)).toMatchObject({ deadlineHit: true });
  });

  it('실패 안내 원문은 이력에 넣지 않고, 답하지 못한 차례는 「답하지 못함」 기록으로 닫는다(F12)', async () => {
    const userId = await newChatUser();
    const run = createTurnRunner(router);
    const deps = { db: e.t.db, redis: e.redis };
    nextReply = () => new Error('boom');
    const err = console.error;
    console.error = () => {};
    try {
      await run(deps, userId, (await userSays(userId, '질문1', 'c1')).id);
    } finally {
      console.error = err;
    }
    nextReply = () => '정상';
    await run(deps, userId, (await userSays(userId, '질문2', 'c2')).id);
    expect(JSON.stringify(prompts.at(-1))).not.toContain(TURN_FAILED_TEXT);
    const last = prompts.at(-1)!.slice(1);
    expect(last.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(JSON.stringify(last[1])).toContain('[기록] 이 말에는 오류로 답하지 못했다.');
  });
});

describe('선택 질문 이력(#118)', () => {
  it('선택 말풍선의 질문과 번호 붙은 선택지가 모델 입력에 들어가 번호 답을 알아듣는다', async () => {
    const userId = await newChatUser();
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'choice', body: { purpose: 'autonomy', text: '어디까지 알아서 해도 될까요?', options: [...AUTONOMY_OPTIONS] }, clientId: 'setup:choice' });
    nextReply = () => '2번으로 할게요';
    const msg = await userSays(userId, '2', 'c1');
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, msg.id);
    const sent = JSON.stringify(prompts.at(-1));
    expect(sent).toContain('어디까지 알아서 해도 될까요?');
    expect(sent).toContain('2. 되돌리기 힘든 일만 허락 받기');
  });
});

describe('끝난 웹 일 이력(#124)', () => {
  it('웹 일을 끝낸 다음 차례의 모델 입력에 그 작업이 연 페이지가 [기록] 으로 들어간다', async () => {
    const userId = await newChatUser();
    await userSays(userId, '서울 인구를 웹에서 찾아줘', 'c1');
    const [t] = await e.t.db.insert(tasks).values({ userId, title: '👥 서울 인구 조사', status: 'succeeded' }).returning({ id: tasks.id });
    const steps = [{ seq: 1, tool: 'browser_open', label: 'jumin.mois.go.kr 페이지를 읽었어요' }];
    await createTaskCard(e.t.db, e.redis, { userId, taskId: t!.id, state: { title: '👥 서울 인구 조사', status: 'succeeded', currentLabel: null, startedAt: null, finishedAt: null, steps } });
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '서울 인구는 약 930만 명이에요.' }, clientId: 'task-done:1' });
    nextReply = () => 'jumin.mois.go.kr 를 봤어요';
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, (await userSays(userId, '어느 사이트를 열었어?', 'c2')).id);
    const sent = JSON.stringify(prompts.at(-1));
    expect(sent).toContain('[기록] 작업 「👥 서울 인구 조사」 — 완료. 컴퓨터 도구로 한 일: jumin.mois.go.kr 페이지를 읽었어요');
    expect(sent).toContain('「[기록]」 줄은 시스템이 남긴 사실 기록');
  });
});

describe('허락 대기인 작업', () => {
  it('다음 차례의 「진행 중인 작업」에 「허락 대기」로 실린다', async () => {
    const userId = await newChatUser();
    await e.t.db.insert(tasks).values({ userId, title: '🛒 귤 주문', status: 'awaiting_permission' });
    nextReply = () => '답을 기다리고 있어요';
    await createTurnRunner(router)({ db: e.t.db, redis: e.redis }, userId, (await userSays(userId, '어떻게 됐어?', 'c1')).id);
    expect(String(prompts.at(-1)![0]!.content)).toMatch(/귤 주문[^\n]*허락 대기/);
  });
});
