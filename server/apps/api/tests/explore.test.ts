import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { exploreCards, messages, tasks, taskSteps, users, serverLimits } from '@pickle/db';
import { explorePendingKey, loadConnectSettings, type ExploreResponse } from '@pickle/protocol';
import { storeLimits } from '@pickle/events/testing';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const connect = loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate.test' });

describe('둘러보기', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { connect });
  });
  afterAll(() => h.close());

  const setup = async () => {
    const s = await newSession(h);
    const me = s.user.id;
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, me));
    const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const list = async () => (await call('GET', '/v1/explore')).json() as ExploreResponse;
    return { me, call, list };
  };
  const suggestion = async (userId: string) => {
    const [c] = await h.t.db.insert(exploreCards).values({ userId, group: 'suggestion', title: '제안', body: '까닭', message: '제안한 일을 해 줘', createdOn: '2026-12-21', textKey: 'k' }).returning();
    return c!;
  };

  it('처음 보면 정해 둔 카드 셋이고 「제안」을 한 번 부탁한다', async () => {
    const { me, list } = await setup();
    const first = await list();
    expect(first.cards.map((c) => c.group)).toEqual(['starter', 'starter', 'starter']);
    expect(first).toMatchObject({ pending: true, refreshesLeft: 2_147_483_647 });
    await h.redis.del(explorePendingKey(me));
    const again = await list();
    expect(again.pending).toBe(false);
    expect(again.cards).toEqual(first.cards);
  });

  it('시작하면 보이는 글이 내 말로 들어간다. 표시는 「제안」에만 단다', async () => {
    const { me, call, list } = await setup();
    const fixed = (await list()).cards[0]!;
    const made = await suggestion(me);
    const clientId = randomUUID();
    const res = await call('POST', `/v1/explore/${made.id}/start`, { clientId });
    expect(res.statusCode).toBe(200);
    expect((await call('POST', `/v1/explore/${made.id}/start`, { clientId })).json()).toEqual(res.json());
    expect((await call('POST', `/v1/explore/${fixed.id}/start`, { clientId: randomUUID() })).statusCode).toBe(200);
    const sent = await h.t.db.select().from(messages).where(and(eq(messages.userId, me), eq(messages.role, 'user'))).orderBy(messages.seq);
    expect(sent.map((m) => m.body)).toEqual([{ text: '제안한 일을 해 줘', fromExplore: true }, { text: fixed.message }]);
    expect(h.chatJobs.filter((j) => j.userId === me)).toHaveLength(2);
    expect((await call('POST', `/v1/explore/${made.id}/start`, {})).statusCode).toBe(400);
  });

  it('지우고 되돌린다. 늦으면 되돌리지 못하고, 남의 카드는 404', async () => {
    const { me, call, list } = await setup();
    const made = await suggestion(me);
    const has = async () => (await list()).cards.some((c) => c.id === made.id);
    expect((await call('DELETE', `/v1/explore/${made.id}`)).statusCode).toBe(204);
    expect(await has()).toBe(false);
    expect((await call('POST', `/v1/explore/${made.id}/start`, { clientId: randomUUID() })).statusCode).toBe(404);
    expect((await call('POST', `/v1/explore/${made.id}/restore`)).statusCode).toBe(204);
    expect(await has()).toBe(true);
    await call('DELETE', `/v1/explore/${made.id}`);
    h.clock.now += 61_000;
    expect((await call('POST', `/v1/explore/${made.id}/restore`)).statusCode).toBe(409);
    const other = await setup();
    expect((await other.call('DELETE', `/v1/explore/${made.id}`)).statusCode).toBe(404);
  });

  it('분류 탭의 정해 둔 카드는 따로 주고, 바로 시작하고 지운다', async () => {
    const { call, list } = await setup();
    const first = await list();
    expect(new Set(first.categoryCards.map((c) => c.category))).toEqual(new Set(['shopping', 'travel', 'family', 'schedule']));
    expect(first.cards.some((c) => c.category)).toBe(false);
    const card = first.categoryCards[0]!;
    expect((await call('POST', `/v1/explore/${card.id}/start`, { clientId: randomUUID() })).statusCode).toBe(200);
    expect((await call('DELETE', `/v1/explore/${card.id}`)).statusCode).toBe(204);
    expect((await list()).categoryCards.map((c) => c.id)).toEqual(first.categoryCards.slice(1).map((c) => c.id));
  });

  it('「제안」에만 좋아요를 하고 다시 풀며, 분류를 싣는다', async () => {
    const { me, call, list } = await setup();
    const fixed = (await list()).cards[0]!;
    const made = await suggestion(me);
    await h.t.db.update(exploreCards).set({ category: 'travel' }).where(eq(exploreCards.id, made.id));
    const shown = async () => (await list()).cards.find((c) => c.id === made.id)!;
    expect((await call('POST', `/v1/explore/${made.id}/like`)).statusCode).toBe(204);
    expect(await shown()).toMatchObject({ liked: true, category: 'travel' });
    expect((await call('DELETE', `/v1/explore/${made.id}/like`)).statusCode).toBe(204);
    expect((await shown()).liked).toBeUndefined();
    expect((await call('POST', `/v1/explore/${fixed.id}/like`)).statusCode).toBe(404);
    const other = await setup();
    expect((await other.call('POST', `/v1/explore/${made.id}/like`)).statusCode).toBe(404);
  });

  it('EXPLORE_REFRESHES_PER_DAY 가 없으면 새로 고침을 막지 않는다', async () => {
    const { me, call } = await setup();
    for (let i = 0; i < 4; i += 1) {
      await h.redis.del(explorePendingKey(me));
      expect((await call('POST', '/v1/explore/refresh')).json()).toMatchObject({ pending: true });
    }
  });

  it('EXPLORE_REFRESHES_PER_DAY=3 이면 하루 3번까지 새로 만든다', async () => {
    h.config.exploreRefreshesPerDay = 3;
    const { me, call } = await setup();
    const refresh = async () => (await call('POST', '/v1/explore/refresh')).json() as ExploreResponse;
    for (const left of [2, 1, 0]) expect(await refresh()).toMatchObject({ refreshesLeft: left, pending: true });
    await h.redis.del(explorePendingKey(me));
    expect(await refresh()).toMatchObject({ refreshesLeft: 0, pending: false });
  });

  it('저장한 하루 새로 고침 수를 1분 안에 따른다', async () => {
    h.config.exploreRefreshesPerDay = null;
    const { me, call } = await setup();
    const refresh = async () => (await call('POST', '/v1/explore/refresh')).json() as ExploreResponse;
    expect(await refresh()).toMatchObject({ pending: true });
    try {
      await storeLimits(h.t.db, { exploreRefreshesPerDay: 1 });
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 61_000 });
      await h.redis.del(explorePendingKey(me));
      expect(await refresh()).toMatchObject({ refreshesLeft: 0, pending: false });
    } finally {
      vi.useRealTimers();
      await h.t.db.delete(serverLimits);
    }
  });

  it('분류 셋이 문턱을 넘으면 「많이 맡긴 일」이 정해 둔 카드를 대신한다. 부탁 작업은 세지 않고 수도 없다', async () => {
    const { list } = await setup();
    for (let i = 0; i < 5; i++) {
      const [u] = await h.t.db.insert(users).values({ name: `n${i}` }).returning();
      for (const url of ['https://www.coupang.com', 'https://map.naver.com', 'https://weather.go.kr']) {
        const [t] = await h.t.db.insert(tasks).values({ userId: u!.id, title: '비밀 제목', queuedAt: new Date(h.clock.now) }).returning();
        await h.t.db.insert(taskSteps).values([
          { taskId: t!.id, seq: 1, tool: 'browser_open', label: 'x', input: { url } },
          { taskId: t!.id, seq: 2, tool: 'browser_open', label: 'x', input: { url: 'https://news.naver.com' } },
        ]);
      }
    }
    const res = await list();
    expect(res.cards.map((c) => [c.group, c.title])).toEqual([['popular', '가격 비교하기'], ['popular', '갈 만한 곳 찾기'], ['popular', '날씨 확인']]);
    expect(JSON.stringify(res)).not.toContain('비밀 제목');
  });
});

describe('둘러보기(연결 기능이 꺼진 배포)', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { connect: loadConnectSettings({}) });
  });
  afterAll(() => h.close());

  it('비어 있고 아무것도 만들지 않는다', async () => {
    const s = await newSession(h);
    const get = await h.app.inject({ method: 'GET', url: '/v1/explore', headers: bearer(s) });
    expect(get.json()).toEqual({ cards: [], categoryCards: [], pending: false, refreshesLeft: 0 });
    expect((await h.app.inject({ method: 'POST', url: '/v1/explore/refresh', headers: bearer(s) })).statusCode).toBe(404);
    expect(await h.t.db.select().from(exploreCards)).toEqual([]);
  });
});
