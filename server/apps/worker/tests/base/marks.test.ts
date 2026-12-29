import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, scheduleRuns, schedules, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import type { Features } from '@pickle/core/base/feature.js';
import { historyMarks, markTask } from '@pickle/core/base/marks.js';
import { createRunTaskTx } from '@pickle/core/schedule/taskRun.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { runTask } from '../../src/run/task.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

// 명세 08 §10: 표시가 새 일로 넘어가는 자리.
let e: Env;
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => {
  const call = next.find((c) => !p.json.includes(`"${c.id}"`));
  return call ? toolReply([call]) : textReply('알겠어요');
});
const now = new Date('2026-12-22T23:00:00Z');
let features: Features;

beforeAll(async () => {
  e = await createEnv();
  features = { list: [scheduleToolsFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router: scripted.router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};
let n = 0;
/** 웹을 읽고 끝난 작업 하나: 마지막 말풍선이 대화에 남는다. */
async function browsed(userId: string) {
  const call = { id: `b${++n}`, name: 'browser_open', input: { url: 'https://example.com' } };
  next = [call];
  const { taskId } = await seedTask(e, userId, [call]);
  await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer: new FakeComputer() }, taskId);
  return taskId;
}
async function say(userId: string, text: string, calls: typeof next = []) {
  next = calls;
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `m${++n}` });
  await createTurnRunner(scripted.router, { features, computerQueue: { enqueue: async () => {}, resume: async () => {} } as never })({ db: e.t.db, redis: e.redis }, userId, message.id);
  return message;
}
const replyTo = async (userId: string, messageId: string) => (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, `turn:${messageId}`))))[0]!;

describe('표시 넘김', () => {
  it('웹을 읽은 작업의 말이 이력에 있으면 답과 채팅에서 새로 넘긴 일이 켠 채 시작한다', async () => {
    const userId = await newUser();
    await browsed(userId);
    const asked = await say(userId, '고마워, 그거 설명해 줘');
    expect(await replyTo(userId, asked.id)).toMatchObject({ tainted: true });

    const work = await say(userId, '정리한 파일을 만들어 줘', [{ id: `w${n}`, name: 'file_write', input: { path: 'a.txt', content: '정리' } }]);
    const [t] = await e.t.db.select().from(tasks).where(eq(tasks.messageId, work.id));
    expect(t).toMatchObject({ status: 'queued', tainted: true });
  });

  it('표시 있는 말이 없으면 켜지 않는다', async () => {
    const userId = await newUser();
    const asked = await say(userId, '안녕하세요 반가워요');
    expect(await replyTo(userId, asked.id)).toMatchObject({ tainted: false });
  });

  it('PC 를 읽은 일의 말이 이력에 있어도 새로 넘긴 일에는 「PC 파일 읽음」을 켜지 않는다', async () => {
    const userId = await newUser();
    await markTask(e.t.db, await browsed(userId), { tainted: false, outsideAt: null, pcRead: true });
    const work = await say(userId, '정리한 파일을 만들어 줘', [{ id: `w${n}`, name: 'file_write', input: { path: 'a.txt', content: '정리' } }]);
    const [t] = await e.t.db.select().from(tasks).where(eq(tasks.messageId, work.id));
    expect(t).toMatchObject({ status: 'queued', tainted: true, pcRead: false });
  });

  it('메일·일정을 옮긴 말은 오염이다', async () => {
    const row = { kind: 'text', clientId: 'x', tainted: false, outsideAt: null, createdAt: new Date(5_000) };
    expect(await historyMarks(e.t.db, [{ ...row, body: { text: '요약', external: true } }])).toEqual({ tainted: true, outsideAt: 5_000 });
  });

  it('물려받는 번호는 가장 새것을 그대로 옮긴다', async () => {
    const row = { kind: 'text', clientId: 'x', tainted: true, body: {}, createdAt: new Date(9_000) };
    expect(await historyMarks(e.t.db, [{ ...row, outsideAt: 7 }, { ...row, outsideAt: 3 }])).toEqual({ tainted: true, outsideAt: 7 });
  });

  it('표시가 켜진 대화에서 만든 예약과 그 예약의 작업이 물려받는다', async () => {
    const userId = await newUser();
    await browsed(userId);
    await say(userId, '매일 9시에 상영 시간표 찾아 줘', [{ id: `s${n}`, name: 'create_schedule', input: { quotes: ['상영 시간표 찾아 줘'], rule: { every: 'daily', time: '09:00' } } }]);
    const [s] = await e.t.db.select().from(schedules).where(eq(schedules.userId, userId)).orderBy(asc(schedules.createdAt));
    expect(s).toMatchObject({ tainted: true });
    const taskId = await e.t.db.transaction(async (tx) => {
      const [run] = await tx.insert(scheduleRuns).values({ scheduleId: s!.id, slot: now, status: 'queued' }).returning();
      return createRunTaskTx(tx, features.deps, { userId, runId: run!.id, title: s!.title, instruction: s!.instruction, marks: s! });
    });
    expect((await e.t.db.select().from(tasks).where(eq(tasks.id, taskId)))[0]).toMatchObject({ tainted: true });
  });
});
