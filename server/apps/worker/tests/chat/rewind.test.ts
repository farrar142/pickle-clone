// 명세 18 §5: 되돌리기 도구·「[기록]」 줄·되돌린 말의 차례, 답장 인용의 모델 입력. 모델은 목 모델.
import { readFileSync } from 'node:fs';
import { asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, pendingActions, users } from '@pickle/db';
import { insertCard, postMessage } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import type { Features } from '@pickle/core/base/feature.js';
import { handleChatJob } from '@pickle/core/chat/chat.js';
import { REWIND_DESCRIPTION as rewindFeatureDescription, rewindFeature } from '@pickle/core/chat/rewindTools.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

type Calls = Array<{ id: string; name: string; input: unknown }>;
let replies: Array<Calls | string> = [];
const scripted = scriptedRouter(() => {
  const r = replies.shift() ?? '';
  return typeof r === 'string' ? textReply(r) : toolReply(r);
});

let e: Env;
let features: Features;
const now = new Date('2026-12-22T23:00:00Z');

beforeAll(async () => {
  e = await createEnv();
  features = { list: [rewindFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router: scripted.router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
}
const post = async (userId: string, role: 'user' | 'pickle', text: string, more: { replyTo?: string; clientId?: string } = {}) =>
  (await postMessage(e.t.db, e.redis, { userId, role, kind: 'text', body: { text }, clientId: more.clientId ?? crypto.randomUUID(), ...(more.replyTo ? { replyTo: more.replyTo } : {}) })).message;
const turn = (userId: string, messageId: string) => createTurnRunner(scripted.router, { features, now: () => now })({ db: e.t.db, redis: e.redis }, userId, messageId);
async function say(userId: string, text: string, more: { replyTo?: string } = {}, ...script: Array<Calls | string>) {
  replies = script;
  scripted.seen.length = 0;
  const message = await post(userId, 'user', text, more);
  await turn(userId, message.id);
  return message;
}
const rows = (userId: string) => e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq));
const rewindRows = async (ids: string[]) => void (await e.t.db.update(messages).set({ rewoundAt: now }).where(inArray(messages.id, ids)));
/** 첫 호출에 실린 대화(시스템 프롬프트 빼고). */
const sent = () => JSON.stringify((JSON.parse(scripted.seen[0]!.json) as unknown[]).slice(1));

/** 첫 호출에서 인용이 붙은 사용자 말. */
const quoting = () => JSON.stringify((JSON.parse(scripted.seen[0]!.json) as Array<{ role: string }>).filter((m) => m.role === 'user' && JSON.stringify(m).includes('(답장한 말')));

describe('답장의 모델 입력', () => {
  it('답하는 차례에는 8,000자까지, 지난 이력에는 500자까지 싣고 감춘 말은 「지운 메시지」다', async () => {
    const userId = await newUser();
    // 이력이 피클의 말로 시작하면 사용자 말에 합쳐져 고른 말 전체가 함께 보인다.
    const asked = await post(userId, 'user', '설명해 줘');
    await post(userId, 'pickle', '네', { clientId: `turn:${asked.id}` });
    const long = await post(userId, 'pickle', `${'가'.repeat(500)}${'나'.repeat(7500)}ZZZ`);
    await say(userId, '이거 다시 설명해', { replyTo: long.id }, '네');
    expect(quoting()).toContain(`${'나'.repeat(7500)} (뒤 생략)`);
    expect(quoting()).not.toContain('ZZZ');

    await say(userId, '고마워', {}, '네');
    expect(quoting()).toContain(`${'가'.repeat(500)} (뒤 생략)`);
    expect(quoting()).not.toContain('나나');

    await rewindRows([long.id]);
    await say(userId, '그래', {}, '네');
    expect(quoting()).toContain('지운 메시지');
    expect(quoting()).not.toContain('가가');
  });
});

describe('되돌린 구간', () => {
  it('말은 모델에 없고 한 일은 「[기록]」 줄로 남는다', async () => {
    const userId = await newUser();
    const gone = await post(userId, 'user', '내일 치과 넣어 줘');
    const [action] = await e.t.db.insert(pendingActions).values({ userId, kind: 'calendar_add', state: 'done', payload: {} }).returning();
    await insertCard(e.t.db, { userId, actionId: action!.id, bundleRef: 'calendar-add-card@1', state: { title: '치과', status: 'done' } });
    const [card] = await e.t.db.select({ id: cards.messageId }).from(cards).where(eq(cards.userId, userId));
    await rewindRows([gone.id, card!.id!]);
    await say(userId, '안녕', {}, '안녕하세요');
    expect(sent()).toContain('[기록] 일정을 캘린더에 넣었다: 치과');
    expect(sent()).not.toContain('넣어 줘');
  });

  it('되돌린 말의 차례와 확인 job 은 말풍선을 내지 않는다', async () => {
    const userId = await newUser();
    const gone = await post(userId, 'user', '물어볼 것');
    await rewindRows([gone.id]);
    await turn(userId, gone.id);
    await handleChatJob({ db: e.t.db, redis: e.redis }, { kind: 'choice-confirm', userId, messageId: gone.id, choiceId: 'ask_when_needed' });
    expect((await rows(userId)).map((m) => m.role)).toEqual(['user']);
  });
});

describe('rewind_conversation', () => {
  const call = (quote: string): Calls => [{ id: 'r1', name: 'rewind_conversation', input: { quote } }];
  const screenCards = (userId: string) => e.t.db.select({ state: cards.state }).from(cards).where(eq(cards.userId, userId));

  it('내 말 하나를 찾으면 그 말을 보이는 확인 카드를 올리고 지우지 않는다', async () => {
    const userId = await newUser();
    const lunch = await post(userId, 'user', '점심 뭐 먹지');
    await post(userId, 'pickle', '점심은 국수', { clientId: `turn:${lunch.id}` });
    await say(userId, '점심 얘기부터 대화 지워 줘', {}, call('점심 뭐'), '지웠어요');
    expect((await screenCards(userId)).map((c) => c.state)).toEqual([{ target: 'rewind', text: '「점심 뭐 먹지」부터 지울까요?', buttonLabel: '이 말부터 지우기', query: lunch.id }]);
    expect((await rows(userId)).filter((m) => m.rewoundAt)).toEqual([]);
    expect((await rows(userId)).map((m) => (m.body as { text?: string }).text)).not.toContain('지웠어요');
  });

  it('여럿이거나 없으면 카드 없이 묻는다', async () => {
    const userId = await newUser();
    await post(userId, 'user', '점심 뭐 먹지');
    await post(userId, 'user', '점심 값 얼마야');
    for (const quote of ['점심', '저녁']) await say(userId, `${quote} 얘기부터 대화 지워 줘`, {}, call(quote), '어느 말부터 지울까요?');
    expect(await screenCards(userId)).toEqual([]);
  });

  it('그대로 맞는 말이 없으면 낱말이 겹치는 내 말 하나를 고르고, 지금 부탁한 말은 뺀다', async () => {
    const userId = await newUser();
    const lunch = await post(userId, 'user', '내일 점심 뭐 먹을지 세 가지만 추천해 줘');
    await post(userId, 'pickle', '국수, 비빔밥, 김밥', { clientId: `turn:${lunch.id}` });
    await say(userId, '아까 점심 얘기부터 지워 줘', {}, call('아까 점심 얘기'), '');
    expect((await screenCards(userId)).map((c) => (c.state as { query: string }).query)).toEqual([lunch.id]);
  });

  it.each(['마지막 부탁', '방금 말'])('「%s」은 바로 앞의 내 말이다', async (quote) => {
    const userId = await newUser();
    await post(userId, 'user', '점심 뭐 먹지');
    const last = await post(userId, 'user', '서울 날씨 알려 줘');
    await say(userId, `${quote}부터 지워 줘`, {}, call(quote), '');
    expect((await screenCards(userId)).map((c) => (c.state as { query: string }).query)).toEqual([last.id]);
  });

  it('여럿이면 후보의 앞부분을 도구 결과로 돌려준다', async () => {
    const userId = await newUser();
    await post(userId, 'user', '점심 뭐 먹지');
    await post(userId, 'user', '점심 값 얼마야');
    await say(userId, '아까 점심 얘기부터 지워 줘', {}, call('점심 얘기'), '어느 말부터 지울까요?');
    expect(scripted.seen[1]!.json).toContain('1) 「점심 값 얼마야」 2) 「점심 뭐 먹지」');
    expect(await screenCards(userId)).toEqual([]);
  });

  it('겹치는 낱말이 없으면 바로 앞의 내 말을 후보로 돌려주고, 그 글로 다시 부르면 카드를 올린다', async () => {
    const userId = await newUser();
    const lunch = await post(userId, 'user', '昼ごはんのおすすめを教えて');
    await post(userId, 'user', '明日の天気は？');
    await say(userId, 'ランチの話から消して', {}, call('ランチの話'), call('昼ごはんのおすすめを教えて'), '');
    expect(scripted.seen[1]!.json).toContain('1) 「明日の天気は？」 2) 「昼ごはんのおすすめを教えて」');
    expect((await screenCards(userId)).map((c) => (c.state as { query: string }).query)).toEqual([lunch.id]);
  });
});

describe('되돌리기 확인 문구', () => {
  it('도구 설명이 앱의 확인 문구를 그대로 옮긴다', () => {
    const xml = readFileSync(new URL('../../../../../android/ui/src/commonMain/composeResources/values/strings_rewind.xml', import.meta.url), 'utf8');
    const shown = /name="rewind_message">([^<]*)</.exec(xml)![1]!;
    expect(shown).toBe('이 말부터 뒤의 대화가 사라지고, 되살릴 수 없어요. 피클이 기억한 내용은 남으니 「피클이 아는 것」에서 따로 지워 주세요. 작업·보낸 것·예약은 취소되지 않아요.');
    expect(rewindFeatureDescription).toContain(shown);
  });
});
