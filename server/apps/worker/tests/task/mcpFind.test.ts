// MCP 주소 찾기 작업(명세 23 §3): 읽은 페이지에 있는 주소만 카드가 된다. 브라우저와 모델은 가짜다.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, pendingActions, tasks } from '@pickle/db';
import { createTaskCard, type TaskCardState } from '@pickle/events';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { loadMcpSettings } from '@pickle/core/mcp/servers.js';
import { runTask, type Handoff } from '../../src/run/task.js';
import { FakeComputer, scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const ADDRESS = 'https://mcp.memoland.test/mcp';
const READ = { id: 'r', name: 'browser_read', input: {} };
const report = (urls: string[]) => toolReply([{ id: 'x', name: 'report_mcp_address', input: { urls } }]);

let e: Env;
beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

/** 「메모랜드」를 찾는 작업을 돌린다. 읽은 페이지에는 [ADDRESS] 가 있고, 모델은 [urls] 를 알린다. */
async function find(urls: string[]) {
  const userId = await newSettingUser(e);
  const handoff: Handoff = { messages: [{ role: 'user', content: '「메모랜드」 (memoland)의 MCP 서버 주소를 찾아 줘.' }], calls: [], find: { name: '메모랜드', spelling: 'memoland' } };
  const [task] = await e.t.db.insert(tasks).values({ userId, title: '메모랜드 연결 주소 찾기', status: 'queued', handoff }).returning({ id: tasks.id });
  const state: TaskCardState = { title: '메모랜드 연결 주소 찾기', status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
  await createTaskCard(e.t.db, e.redis, { userId, taskId: task!.id, state });
  const replies = [toolReply([{ id: 'o', name: 'browser_open', input: { url: 'https://docs.memoland.test/mcp' } }]), toolReply([READ]), report(urls)];
  const scripted = scriptedRouter((_p, n) => replies[n - 1] ?? textReply('끝'));
  const computer = new FakeComputer();
  computer.outcome = (tool) => ({ ok: true, label: `${tool} 했어요`, text: `메모랜드 안내 (https://docs.memoland.test/mcp)\n주소는 ${ADDRESS} 입니다.`, pageUrl: 'https://docs.memoland.test/mcp' });
  const deps = { db: e.t.db, redis: e.redis, now: () => new Date(), router: scripted.router, queues: e.queues } as unknown as FeatureDeps;
  await runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, features: { list: [], deps }, mcp: loadMcpSettings({}) }, task!.id);

  const cards = await e.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add')));
  const said = await e.t.db.select().from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text')));
  const [done] = await e.t.db.select().from(tasks).where(eq(tasks.id, task!.id));
  return { tools: scripted.seen[0]!.tools, cards: cards.map((c) => c.payload as { url: string; source?: string }), said: said.map((m) => (m.body as { text: string }).text), done: done! };
}

describe('MCP 주소 찾기 작업', () => {
  it('읽은 페이지의 주소는 출처를 적은 카드가 된다. 주는 도구는 열기·읽기·알리기뿐이다', async () => {
    const { tools, cards, said, done } = await find([ADDRESS]);
    expect(tools).toEqual(['browser_open', 'browser_read', 'report_mcp_address']);
    expect(cards).toEqual([expect.objectContaining({ url: ADDRESS, source: 'docs.memoland.test' })]);
    expect(said).toEqual(['「메모랜드」 주소를 찾았어요. 카드에서 확인하고 「연결」을 눌러 주세요.']);
    expect(done).toMatchObject({ status: 'succeeded', errorCode: null });
  });

  it('읽은 글에 없는 주소를 알리면 카드 없이 못 찾았다고 말한다', async () => {
    const { cards, said, done } = await find(['https://mcp.memoland.test/guessed']);
    expect(cards).toEqual([]);
    expect(said[0]).toContain('「메모랜드」의 주소를 찾지 못했어요.');
    expect(done).toMatchObject({ status: 'succeeded', errorCode: 'unable' });
  });
});
