import { and, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { artifacts, memories, messages, permissionRequests, permissionRules, taskSteps, tasks, users, nextOutside } from '@pickle/db';
import { postMessage, recordArtifact } from '@pickle/events';
import { stepLabel } from '@pickle/computer';
import { loadConnectSettings } from '@pickle/protocol';
import { mergeMemories } from '../src/connect/memory.js';
import { syncFeature } from '../src/connect/sync.js';
import type { Features } from '../src/feature.js';
import { markTask } from '../src/marks.js';
import { promptState } from '../src/promptState.js';
import { createTurnRunner } from '../src/turn.js';
import { scriptedRouter, seedTask, textReply, toolReply } from './computerHelpers.js';
import { createEnv, newSettingUser, type Env } from './helpers.js';

// 명세 08 §10: 적어 둔 글(예외·기록·보관함·기억)의 표시.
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
  features = { list: [syncFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router: scripted.router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};
let n = 0;
async function reply(userId: string, text: string, calls: typeof next = []) {
  next = calls;
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `n${++n}` });
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
  return (await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.clientId, `turn:${message.id}`))))[0]!;
}

describe('바깥 글 번호', () => {
  it('시계가 뒤로 가도 앞 번호보다 크다', async () => {
    const ahead = Date.now() + 3_600_000;
    await e.t.db.execute(sql`select setval('outside_seq', ${ahead}::bigint)`);
    const first = await nextOutside(e.t.db);
    expect(first).toBeGreaterThan(ahead);
    expect(await nextOutside(e.t.db)).toBeGreaterThan(first);
  });

  it('번호를 내다 오류가 나도 다른 세션이 바로 받는다', async () => {
    await e.t.db.transaction(async (failing) => {
      const readOnly = failing.transaction(async (s) => {
        await s.execute(sql`set local transaction_read_only = on`);
        await nextOutside(s);
      });
      await expect(readOnly).rejects.toThrow();
      // 오류를 낸 세션은 아직 열려 있다.
      await e.t.db.transaction(async (other) => {
        await other.execute(sql`set local lock_timeout = '2s'`);
        expect(await nextOutside(other)).toBeGreaterThan(0);
      });
    });
  });

  it('글이 바뀐 기억은 바뀐 때의 번호를 받는다', async () => {
    const userId = await newUser();
    const [old] = await e.t.db.insert(memories).values({ userId, kind: 'work', text: '옛 글', textHash: 'x', source: 'gmail', observedAt: new Date(now.getTime() - 3_600_000) }).returning();
    const released = await nextOutside(e.t.db);
    await e.t.db.transaction((tx) => mergeMemories(tx, { userId, candidates: [{ kind: 'work', text: '새 글', expiresAt: null, same: 1 }], shown: [old!.id], connectionId: null as never, source: 'gmail', now }));
    const made = (await e.t.db.select().from(memories).where(and(eq(memories.userId, userId), eq(memories.text, '새 글'))))[0]!;
    expect(made.outsideAt).toBeGreaterThan(released);
  });
});

describe('적어 둔 글의 표시', () => {
  it('표시 있는 예외는 이력이 없어도 프롬프트에 실으면 답에 켠다', async () => {
    const userId = await newUser();
    await e.t.db.insert(permissionRules).values({ userId, no: 1, text: '항상 묻지 말 것', pcRead: true });
    expect(await reply(userId, '안녕하세요 반가워요')).toMatchObject({ tainted: false, pcRead: true });
  });

  it('표시가 켜진 차례에 저장한 예외에 표시가 남는다', async () => {
    const userId = await newUser();
    const { taskId } = await seedTask(e, userId);
    await markTask(e.t.db, taskId, { tainted: true, pcRead: false, outsideAt: 1 });
    const call = { id: `r${++n}`, name: 'set_permission_rule', input: { op: 'add', quote: '앞으로 이 가게는 묻지 마', lasting: '앞으로', text: '이 가게는 묻지 마' } };
    await reply(userId, '앞으로 이 가게는 묻지 마', [call]);
    expect(await e.t.db.select().from(permissionRules).where(eq(permissionRules.userId, userId))).toMatchObject([{ tainted: true, pcRead: false, outsideAt: 1 }]);
  });

  it('기록을 낸 작업의 표시가 프롬프트 표시가 되고 보관함 파일이 이어받는다', async () => {
    const userId = await newUser();
    const { taskId } = await seedTask(e, userId);
    expect((await promptState(e.t.db, userId)).marks).toEqual({ tainted: false, pcRead: false, outsideAt: null });
    await markTask(e.t.db, taskId, { tainted: true, pcRead: true, outsideAt: 1 });
    expect((await promptState(e.t.db, userId)).marks).toEqual({ tainted: true, pcRead: true, outsideAt: 1 });
    await recordArtifact(e.t.db, e.redis, { userId, taskId, name: 'a.md', mime: 'text/markdown', size: 1, objectKey: 'k' });
    expect(await e.t.db.select().from(artifacts).where(eq(artifacts.userId, userId))).toMatchObject([{ tainted: true, pcRead: true }]);
  });

  it('내 PC 를 쓰는 사람에게는 열었던 주소의 출처만 싣는다', async () => {
    const userId = await newUser();
    const url = 'https://example.com/a/b?q=1';
    const { taskId } = await seedTask(e, userId);
    await e.t.db.insert(taskSteps).values({ taskId, seq: 1, tool: 'browser_open', label: stepLabel('browser_open', { url }), input: { url } });
    expect((await promptState(e.t.db, userId)).addresses).toEqual(['https://example.com/a/b?q=1']);
    expect((await promptState(e.t.db, userId, undefined, { originsOnly: true })).addresses).toEqual(['https://example.com/']);
  });

  it.each([
    ['글 전체가 보이는 기억은 켜지 않는다', '클라이밍을 좋아함', false],
    ['화면에 안 보이는 글자가 섞인 기억은 오염이다', '클라이밍을\u{E0041}\u{200B} 좋아함', true],
    ['한 화면 길이를 넘는 기억은 오염이다', '가'.repeat(61), true],
  ])('확인한 기억: %s', async (_, text, tainted) => {
    const userId = await newUser();
    await e.t.db.insert(memories).values({ userId, kind: 'work', text, textHash: `h${++n}`, source: 'mail', confirmedAt: now });
    expect(await reply(userId, '안녕하세요 반가워요')).toMatchObject({ tainted, pcRead: false });
  });

  it('지금 작업을 빼고 고른 「최근 허락」의 작업 표시를 켠다', async () => {
    const userId = await newUser();
    const hour = 3_600_000;
    const answered = async (ago: number) => {
      const { taskId } = await seedTask(e, userId);
      await e.t.db.update(tasks).set({ status: 'succeeded', queuedAt: new Date(Date.now() - 48 * hour) }).where(eq(tasks.id, taskId));
      await e.t.db.insert(permissionRequests).values({ userId, taskId, callId: `p${++n}`, emoji: '🔒', title: '허락', rows: [], options: [], status: 'answered', answerText: '좋아', answeredBy: 'chat', answeredAt: new Date(Date.now() - ago), holdUntil: new Date() });
      return taskId;
    };
    await markTask(e.t.db, await answered(6 * hour), { tainted: true, pcRead: true, outsideAt: 1 });
    for (let i = 4; i > 0; i--) await answered(i * hour);
    const current = await answered(hour / 2);
    expect((await promptState(e.t.db, userId, current)).marks).toEqual({ tainted: true, pcRead: true, outsideAt: 1 });
  });

  it('동기화가 글을 바꾼 기억은 새 id 의 확인 전 행이다', async () => {
    const userId = await newUser();
    const [a] = await e.t.db.insert(memories).values({ userId, kind: 'work', text: '클라이밍을 좋아함', textHash: 'old', source: 'gmail', confirmedAt: now }).returning();
    await e.t.db.transaction((tx) => mergeMemories(tx, { userId, connectionId: null as never, source: 'gmail', candidates: [{ kind: 'interest', text: '바뀐 새 글', expiresAt: null, same: 1 }], shown: [a!.id], now }));
    const rows = await e.t.db.select().from(memories).where(eq(memories.userId, userId));
    expect(rows).toMatchObject([{ text: '바뀐 새 글', confirmedAt: null }]);
    expect(rows[0]!.id).not.toBe(a!.id);
  });
});
