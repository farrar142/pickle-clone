// 명세 21 §16.20: 밀려난 대화가 일기가 되고, 답할 때 기억으로 들어가고, 대화로 잊는다. 모델은 목 모델.
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diaries, facts, messages, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import type { Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { CHANGE_MEMORY, diaryFeature, parseDiary, writeDiary } from '../../src/chat/diary.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

type Calls = Array<{ id: string; name: string; input: unknown }>;
let replies: Array<Calls | string> = [];
const scripted = scriptedRouter(() => {
  const r = replies.shift() ?? '';
  return typeof r === 'string' ? textReply(r) : toolReply(r);
});
const router = { model: () => scripted.router.model('main') };

let e: Env;
let features: Features;
const now = new Date('2026-12-22T23:00:00Z');

beforeAll(async () => {
  e = await createEnv();
  features = { list: [diaryFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
}
const post = async (userId: string, role: 'user' | 'pickle', text: string) =>
  (await postMessage(e.t.db, e.redis, { userId, role, kind: 'text', body: { text }, clientId: crypto.randomUUID() })).message;
const written = (userId: string) => e.t.db.select().from(diaries).where(eq(diaries.userId, userId)).orderBy(asc(diaries.endSeq));

describe('일기 읽기', () => {
  it('제목·글이 없으면 버리고 비밀 줄과 번호는 뺀다', () => {
    expect(parseDiary('모르겠어요')).toBeNull();
    expect(parseDiary(JSON.stringify({ title: '산책', body: '' }))).toBeNull();
    const made = parseDiary(JSON.stringify({ title: '산책', body: '공원에 갔어요.\n비밀번호는 1234예요.\n번호 123456 을 받았어요.' }));
    expect(made?.body).not.toMatch(/비밀번호|123456/);
    expect(made?.body).toContain('공원에 갔어요.');
  });
});

describe('함께한 추억', () => {
  it('최근 30개 밖으로 밀려난 말이 쌓이면 한 번만 쓰고, 지운 말과 비밀 줄은 재료에 넣지 않는다', async () => {
    const userId = await newUser();
    const rewound = await post(userId, 'user', '지운 말이에요');
    await e.t.db.update(messages).set({ rewoundAt: now }).where(inArray(messages.id, [rewound.id]));
    const read = await post(userId, 'user', '제주도 여행을 가려고 해');
    await post(userId, 'user', '비밀번호는 qwer1234 야');
    await post(userId, 'pickle', '좋은 계획이에요');
    await e.t.db.update(messages).set({ tainted: true, outsideAt: 7 }).where(eq(messages.id, read.id));
    for (let i = 0; i < 29; i++) await post(userId, 'user', `잡담 ${i}`);
    const deps = features.deps;
    replies = [JSON.stringify({ title: '제주 여행 계획', body: '제주도 여행 이야기를 했어요.' })];
    scripted.seen.length = 0;
    // 아직 밀려난 말이 둘뿐이다.
    expect(await writeDiary(deps, userId, 3)).toBe(false);
    expect(scripted.seen).toHaveLength(0);
    expect(await writeDiary(deps, userId, 2)).toBe(true);
    const sent = scripted.seen[0]!.json;
    expect(sent).toContain('제주도 여행을 가려고 해');
    expect(sent).not.toMatch(/지운 말이에요|qwer1234|잡담 28/);
    const [d] = await written(userId);
    expect(d).toMatchObject({ title: '제주 여행 계획', fromDate: d!.toDate });
    // 바깥 글 표시는 일기로 옮긴다.
    expect(d).toMatchObject({ tainted: true, outsideAt: 7 });
    // 이미 일기가 된 말은 다시 쓰지 않는다. 지운 일기도 같다.
    await e.t.db.update(diaries).set({ title: '', body: '', deletedAt: now }).where(eq(diaries.id, d!.id));
    expect(await writeDiary(deps, userId, 2)).toBe(false);
  });

  it('쓰는 사이에 되돌린 말이 들었으면 버린다', async () => {
    const userId = await newUser();
    const first = await post(userId, 'user', '곧 지울 말');
    for (let i = 0; i < 31; i++) await post(userId, 'user', `잡담 ${i}`);
    const slow = {
      model: () => {
        const model = scripted.router.model('main') as object;
        return new Proxy(model, {
          get: (target, key) =>
            key === 'doStream' || key === 'doGenerate'
              ? async (...args: unknown[]) => {
                  await e.t.db.update(messages).set({ rewoundAt: now }).where(eq(messages.id, first.id));
                  return (Reflect.get(target, key) as (...a: unknown[]) => unknown).apply(target, args);
                }
              : Reflect.get(target, key),
        });
      },
    };
    replies = [JSON.stringify({ title: '일', body: '이야기' })];
    expect(await writeDiary({ ...features.deps, router: slow as never }, userId, 2)).toBe(false);
    expect(await written(userId)).toEqual([]);
  });

  it('관련 있는 일기만 답에 넣고, 잊어 달라면 지운다. 여럿이면 묻는다', async () => {
    const userId = await newUser();
    const add = (title: string, body: string, endSeq: number) => e.t.db.insert(diaries).values({ userId, title, body, fromDate: '2026-12-20', toDate: '2026-12-20', endSeq });
    await add('제주 여행', '바다를 보러 가기로 했어요.', 1);
    await add('화분', '몬스테라에 물을 줬어요.', 2);
    await e.t.db.insert(facts).values({ userId, text: '바다를 좋아해', category: 'hobby', minLevel: 'close' });
    const say = async (text: string, ...script: Array<Calls | string>) => {
      replies = script;
      scripted.seen.length = 0;
      const m = await post(userId, 'user', text);
      await createTurnRunner(router as never, { features, now: () => now })({ db: e.t.db, redis: e.redis }, userId, m.id);
    };
    const last = async () => ((await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).at(-1)!.body as { text: string }).text;

    await say('제주 여행 언제였지?', '바다를 보러 가기로 했어요.');
    expect(scripted.seen[0]!.json).toContain('바다를 보러 가기로 했어요');
    expect(scripted.seen[0]!.json).not.toContain('몬스테라');

    const forget = (about: string, quote: string): Calls => [{ id: 'f', name: CHANGE_MEMORY, input: { action: 'forget', about, quote } }];
    const [fact] = await e.t.db.select().from(facts).where(eq(facts.userId, userId));
    const pick = (quote: string): Calls => [{ id: 'p', name: CHANGE_MEMORY, input: { action: 'forget', about: '바다', quote, id: fact!.id } }];
    // 묻기 전에 넣은 id 는 받지 않는다.
    await say('바다 얘기는 잊어 줘', [...forget('바다', '잊어 줘'), ...pick('잊어 줘')], '어느 것을 잊을까요?');
    expect((await written(userId)).filter((d) => d.deletedAt)).toHaveLength(0);
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, userId))).toHaveLength(1);
    // 되물은 뒤에는 고른 것만 지운다.
    await say('두 번째 거요', pick('두 번째 거요'), '좋아한다는 걸 지웠어요.');
    expect(await e.t.db.select().from(facts).where(eq(facts.userId, userId))).toHaveLength(0);
    expect((await written(userId)).filter((d) => d.deletedAt)).toHaveLength(0);
    // 비슷하기만 한 것은 묻기만 한다.
    await say('몬스테라 알레르기는 잊어 줘', forget('몬스테라 알레르기', '잊어 줘'), '화분 이야기를 말씀하시나요?');
    expect((await written(userId)).filter((d) => d.deletedAt)).toHaveLength(0);

    await say('몬스테라 얘기는 잊어 줘', forget('몬스테라', '잊어 줘'), '화분 이야기를 지웠어요.');
    const [, plant] = await written(userId);
    expect(plant).toMatchObject({ title: '', body: '' });
    expect(plant!.deletedAt).not.toBeNull();
    expect(await last()).toBe('화분 이야기를 지웠어요.');
  });
});
