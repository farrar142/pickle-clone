import { createTaskCard, postMessage } from '@pickle/events';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, tasks, users } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

/** 서버가 만드는 글의 언어(명세 16 §10). */
describe('Accept-Language', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness();
  });
  afterAll(() => h.close());

  it('알려 준 언어를 저장하고, 새 말풍선만 그 언어로 만든다', async () => {
    const s = await newSession(h);
    const [u] = await h.t.db.select({ id: users.id }).from(users);
    const say = (clientId: string) => postMessage(h.t.db, h.redis, { userId: u!.id, role: 'pickle', kind: 'text', body: { text: '통화 종료' }, clientId });
    const texts = async (language?: string) => {
      const res = await h.app.inject({ method: 'GET', url: '/v1/messages', headers: { ...bearer(s), ...(language ? { 'accept-language': language } : {}) } });
      return (res.json() as { messages: Array<{ body: { text?: string } }> }).messages.map((m) => m.body.text);
    };
    await say('a');
    await texts('en-US');
    await say('b');
    // 헤더가 없는 옛 앱의 요청은 저장한 언어를 지우지 않는다.
    await texts();
    await say('c');
    const after = await texts('ja');
    expect(after.filter((t) => t === '통화 종료' || t === 'Call ended')).toEqual(['통화 종료', 'Call ended', 'Call ended']);
    expect((await h.t.db.select({ locale: users.locale }).from(users).where(eq(users.id, u!.id)))[0]!.locale).toBe('ja');
  });

  it('더 새 서버가 적은 모르는 언어 값은 영어로 읽고, 앱이 그 말을 보내는 동안 덮지 않는다', async () => {
    const s = await newSession(h);
    await h.t.db.execute(sql`update users set locale = 'fr' where id = ${s.user.id}`);
    const stored = async () => (await h.t.db.execute<{ locale: string }>(sql`select locale from users where id = ${s.user.id}`)).rows[0]!.locale;
    const ask = (language: string) => h.app.inject({ method: 'GET', url: '/v1/messages', headers: { ...bearer(s), 'accept-language': language } });
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text: '통화 종료' }, clientId: 'u' });
    expect((await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id)))[0]!.body).toMatchObject({ text: 'Call ended' });
    await ask('fr-FR');
    expect(await stored()).toBe('fr');
    await ask('ko-KR');
    expect(await stored()).toBe('ko');
  });

  it('번체 중국어와 튀르키예어를 저장하고 서버 글을 그 말로 낸다', async () => {
    const s = await newSession(h);
    const ask = (language: string) => h.app.inject({ method: 'GET', url: '/v1/messages', headers: { ...bearer(s), 'accept-language': language } });
    const stored = async () => (await h.t.db.select({ locale: users.locale }).from(users).where(eq(users.id, s.user.id)))[0]!.locale;
    await ask('zh-Hant-TW');
    expect(await stored()).toBe('zh-Hant');
    await ask('tr-TR');
    expect(await stored()).toBe('tr');
    await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text: '통화 종료' }, clientId: 'z' });
    expect((await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id)))[0]!.body).toMatchObject({ text: 'Arama bitti' });
  });

  it('카드는 지금 화면의 언어로 낸다', async () => {
    const s = await newSession(h);
    const [task] = await h.t.db.insert(tasks).values({ userId: s.user.id, title: '로그인' }).returning({ id: tasks.id });
    const state = { title: 'shop.test 로그인 방법', rows: [{ label: '사이트', value: 'shop.test' }], myAnswer: '내 답: 하나만 해 줘' };
    const { cardId } = await createTaskCard(h.t.db, h.redis, { userId: s.user.id, taskId: task!.id, state: state as never });
    const res = await h.app.inject({ method: 'GET', url: `/v1/cards/${cardId}`, headers: { ...bearer(s), 'accept-language': 'en' } });
    expect(res.json()).toMatchObject({ state: { title: 'How to sign in to shop.test', rows: [{ label: 'Site', value: 'shop.test' }], myAnswer: 'My answer: 하나만 해 줘' } });
  });

  it('오류와 카드 번들을 요청의 언어로 낸다', async () => {
    const error = await h.app.inject({ method: 'GET', url: '/v1/messages', headers: { 'accept-language': 'en' } });
    expect(error.json()).toEqual({ error: { code: 'unauthorized', message: 'You need to sign in.' } });
    const ko = await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@5' });
    const en = await h.app.inject({ method: 'GET', url: '/v1/bundles/task-card@5', headers: { 'accept-language': 'en' } });
    expect(en.headers.etag).not.toBe(ko.headers.etag);
    expect(en.body).not.toMatch(/[가-힣]/);
  });
});
