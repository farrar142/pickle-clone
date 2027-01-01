import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { exploreCards, memories, schedules, tasks, users } from '@pickle/db';
import { explorePendingKey } from '@pickle/protocol';
import { cleanExploreCards, drainExploreRequests, parseSuggestions, suggestFor, textKey } from '../../src/chat/explore.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const NOW = new Date('2026-12-23T03:00:00Z');
const card = (title: string, message = `${title} 해 줘`) => ({ title, body: '까닭', message });

describe('parseSuggestions', () => {
  it('설명이 평서체(「~다」)인 제안은 버린다', () => {
    const body = (body: string) => JSON.stringify([{ ...card('가격 보기'), body }]);
    expect(parseSuggestions(body('값을 놓치기 쉽다.'))).toEqual([]);
    expect(parseSuggestions(body('값을 놓치기 쉬워요.'))).toHaveLength(1);
    expect(parseSuggestions(body('값을 놓치지 않습니다.'))).toHaveLength(1);
  });

  it('분류는 정해 둔 것만 받는다', () => {
    const list = [{ ...card('가'), category: 'travel' }, { ...card('나'), category: '여행' }, card('다')];
    expect(parseSuggestions(JSON.stringify(list)).map((s) => s.category)).toEqual(['travel', null, null]);
  });

  it('셋까지, 길이를 넘거나 주소·긴 숫자·비밀 꼴이면 버린다', () => {
    const list = [card('가'), card('나', 'https://x.test 열어 줘'), card('다', '010-1234-5678 로 알려 줘'), card('라', '비밀번호 바꿔 줘'), card('마'.repeat(31)), card('바'), card('바2', '바  해줘!'), card('사'), card('아')];
    expect(parseSuggestions(`답: ${JSON.stringify(list)}`).map((s) => s.title)).toEqual(['가', '바', '사']);
    expect(parseSuggestions('제안 없음')).toEqual([]);
  });
});

describe('둘러보기 「제안」', () => {
  let e: Env;
  let reply = JSON.stringify([card('새 소식'), card('장보기')]);
  // 「제안」은 가벼운 모델을 쓴다. 가짜 라우터의 main 을 모든 역할에 준다.
  const scripted = scriptedRouter(() => textReply(reply));
  const router = { model: () => scripted.router.model('main') };
  let deps: FeatureDeps;
  beforeAll(async () => {
    e = await createEnv();
    deps = { db: e.t.db, redis: e.redis, now: () => NOW, router } as unknown as FeatureDeps;
  });
  afterAll(() => e.close());

  const cardsOf = async (userId: string) => (await e.t.db.select().from(exploreCards).where(eq(exploreCards.userId, userId))).map((c) => c.title).sort();

  it('자료가 없으면 모델을 부르지 않는다', async () => {
    const userId = await newSettingUser(e);
    await suggestFor(deps, userId);
    expect(scripted.seen).toHaveLength(0);
  });

  it('확인한 기억, 직접 맡긴 작업 제목, 켜진 예약만 보고 도구 없이 만든다', async () => {
    const userId = await newSettingUser(e);
    const memory = { userId, kind: 'interest', source: 'gmail' };
    await e.t.db.insert(memories).values([
      { ...memory, text: '클라이밍을 좋아함', textHash: 'a', confirmedAt: NOW },
      { ...memory, text: '확인전기억', textHash: 'b' },
    ]);
    await e.t.db.insert(tasks).values({ userId, title: '맛집 조사' });
    const planned = { userId, madeBy: 'user' as const, rule: {} };
    await e.t.db.insert(schedules).values([
      { ...planned, kind: 'task', title: '시간표 찾기' },
      { ...planned, kind: 'check_reply', title: '메일답장확인' },
      { ...planned, kind: 'task', title: '멈춘예약', state: 'paused' },
    ]);
    await e.redis.set(explorePendingKey(userId), '1');
    const key = `${e.prefix}:explore`;
    await e.redis.sadd(key, userId);
    await drainExploreRequests(deps, key);

    const sent = scripted.seen.at(-1)!;
    for (const seen of ['클라이밍을 좋아함', '맛집 조사', '시간표 찾기']) expect(sent.json).toContain(seen);
    for (const hidden of ['확인전기억', '메일답장확인', '멈춘예약']) expect(sent.json).not.toContain(hidden);
    expect(sent.tools).toEqual([]);
    expect(await cardsOf(userId)).toEqual(['새 소식', '장보기']);
    expect(await e.redis.exists(explorePendingKey(userId))).toBe(0);

    // 다시 만들면 바꾸되, 지운 것과 같은 글은 만들지 않는다.
    await e.t.db.update(exploreCards).set({ dismissedAt: NOW }).where(eq(exploreCards.textKey, textKey('새 소식 해 줘')));
    reply = JSON.stringify([card('새 소식'), card('산책')]);
    await suggestFor(deps, userId);
    expect(await cardsOf(userId)).toEqual(['산책', '새 소식']);
  });

  it('좋아한 제안과 지운 제안을 알려 주고, 좋아한 오늘 카드는 남긴다', async () => {
    const userId = await newSettingUser(e);
    const row = (title: string, mark: { likedAt?: Date; dismissedAt?: Date }) => ({ userId, group: 'suggestion', ...card(title), createdOn: '2026-12-23', textKey: textKey(`${title} 해 줘`), ...mark });
    await e.t.db.insert(memories).values({ userId, kind: 'interest', source: 'gmail', text: '산을 좋아함', textHash: 'c', confirmedAt: NOW });
    await e.t.db.insert(exploreCards).values([row('마음에 든 것', { likedAt: NOW }), row('치운 것', { dismissedAt: NOW })]);
    reply = JSON.stringify([{ ...card('마음에 든 것'), category: 'travel' }, { ...card('등산로'), category: 'travel' }]);
    await suggestFor(deps, userId);
    const sent = scripted.seen.at(-1)!;
    for (const seen of ['[좋아한 제안]', '마음에 든 것', '[지운 제안]', '치운 것']) expect(sent.json).toContain(seen);
    expect(await cardsOf(userId)).toEqual(['등산로', '마음에 든 것', '치운 것']);
  });

  it('7일 지난 카드는 지우고, 지운 제안은 30일 동안 해시만 남긴다', async () => {
    const userId = await newSettingUser(e);
    const row = (title: string, createdOn: string, dismissedAt: Date | null = null) => ({ userId, group: 'suggestion', ...card(title), createdOn, textKey: title, dismissedAt });
    await e.t.db.insert(exploreCards).values([row('오늘', '2026-12-23'), row('옛것', '2026-12-10'), row('옛지움', '2026-12-10', new Date('2026-12-10T00:00:00Z')), row('아주옛지움', '2026-11-01', new Date('2026-11-01T00:00:00Z'))]);
    await cleanExploreCards(deps);
    const left = await e.t.db.select().from(exploreCards).where(eq(exploreCards.userId, userId));
    expect(left.map((c) => [c.textKey, c.message]).sort()).toEqual([['옛지움', ''], ['오늘', '오늘 해 줘']]);
    await e.t.db.delete(users).where(eq(users.id, userId));
  });
});
