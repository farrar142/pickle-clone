// 명세 21 §16.20: 「함께한 추억」 읽기·고치기·지우기. 남의 것과 지운 것은 없는 것이다.
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { diaries } from '@pickle/db';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(() => h.close());

describe('함께한 추억', () => {
  it('최근 날짜부터 보이고, 고치고 지운다. 비밀 값과 남의 것은 받지 않는다', async () => {
    const [a, b]: Session[] = [await newSession(h), await newSession(h)];
    const call = (s: Session, method: 'GET' | 'PATCH' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const add = async (title: string, day: string, endSeq: number) => (await h.t.db.insert(diaries).values({ userId: a!.user.id, title, body: '글', fromDate: day, toDate: day, endSeq }).returning())[0]!.id;
    const old = await add('봄', '2026-03-01', 1);
    await add('가을', '2026-10-01', 2);
    const list = async (s: Session) => (await call(s, 'GET', '/v1/diaries')).json().diaries as Array<{ title: string; body: string }>;
    expect((await list(a!)).map((d) => d.title)).toEqual(['가을', '봄']);
    expect(await list(b!)).toEqual([]);

    expect((await call(b!, 'PATCH', `/v1/diaries/${old}`, { title: '가', body: '나' })).statusCode).toBe(404);
    expect((await call(a!, 'PATCH', `/v1/diaries/${old}`, { title: '가', body: '비밀번호는 1234' })).statusCode).toBe(400);
    expect((await call(a!, 'PATCH', `/v1/diaries/${old}`, { title: '', body: '나' })).statusCode).toBe(400);
    expect((await call(a!, 'PATCH', `/v1/diaries/${old}`, { title: '봄 소풍', body: '꽃을 봤어요.' })).statusCode).toBe(204);
    expect((await list(a!))[1]).toMatchObject({ title: '봄 소풍', body: '꽃을 봤어요.' });

    expect((await call(a!, 'DELETE', `/v1/diaries/${old}`)).statusCode).toBe(204);
    expect((await call(a!, 'DELETE', `/v1/diaries/${old}`)).statusCode).toBe(404);
    expect((await list(a!)).map((d) => d.title)).toEqual(['가을']);
    const [gone] = await h.t.db.select().from(diaries).where(eq(diaries.id, old));
    expect(gone).toMatchObject({ title: '', body: '' });
  });
});
