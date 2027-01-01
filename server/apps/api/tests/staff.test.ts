import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { messages, pickles, staffAccessLogs, users } from '@pickle/db';
import { maskPrivate } from '@pickle/protocol';
import { createHarness, newSession, type Harness } from './helpers.js';

const KEY = 'staff-test-key-0123456789';
let h: Harness;
let off: Harness;
beforeAll(async () => {
  h = await createHarness({ staff: new Map([['kim', createHash('sha256').update(KEY).digest('hex')]]) });
  off = await createHarness();
});
afterAll(async () => {
  await h.close();
  await off.close();
});

const basic = (name: string, key: string) => `Basic ${Buffer.from(`${name}:${key}`).toString('base64')}`;
const view = (app: Harness['app'], form: Record<string, string>, headers: Record<string, string> = { authorization: basic('kim', KEY) }) =>
  app.inject({ method: 'POST', url: '/staff/view', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, payload: new URLSearchParams(form).toString() });

async function talker() {
  const s = await newSession(h);
  await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
  await h.t.db.insert(pickles).values({ userId: s.user.id, name: '피클' });
  const said = (seq: number, role: string, text: string) => h.t.db.insert(messages).values({ userId: s.user.id, seq, role: role as 'user', kind: 'text', body: { text } });
  await said(1, 'user', '<b>안녕</b> 카드는 4111 1111 1111 1111');
  await said(2, 'pickle', '비밀번호를 알려 주세요');
  await said(3, 'user', 'hunter2!');
  await said(4, 'user', '인증번호 482913');
  return s.user.id;
}

describe('직원 열람', () => {
  it('직원을 설정하지 않으면 길이 없다', async () => {
    expect((await off.app.inject({ method: 'GET', url: '/staff' })).statusCode).toBe(404);
    expect((await view(off.app, { user: 'x', reason: 'y' })).statusCode).toBe(404);
  });

  it('인증이 틀리거나 남의 페이지에서 보내면 보이지 않는다', async () => {
    const id = await talker();
    expect((await view(h.app, { user: id, reason: '문의' }, {})).statusCode).toBe(401);
    expect((await view(h.app, { user: id, reason: '문의' }, { authorization: basic('kim', 'wrong') })).statusCode).toBe(401);
    expect((await view(h.app, { user: id, reason: '문의' }, { authorization: basic('kim', KEY), 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await view(h.app, { user: id, reason: ' ' })).statusCode).toBe(400);
    expect(await h.t.db.select().from(staffAccessLogs).where(eq(staffAccessLogs.targetUserId, id))).toEqual([]);
  });

  it('열람을 기록하고 비밀번호·카드 번호·인증번호를 가린다', async () => {
    const id = await talker();
    const r = await view(h.app, { user: id, reason: '문의 확인' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('&#60;b&#62;안녕');
    for (const secret of ['4111', 'hunter2', '482913']) expect(r.body).not.toContain(secret);
    expect(await h.t.db.select({ staff: staffAccessLogs.staff, reason: staffAccessLogs.reason }).from(staffAccessLogs).where(eq(staffAccessLogs.targetUserId, id))).toEqual([{ staff: 'kim', reason: '문의 확인' }]);
  });

  it('기록을 남기지 못하면 내용을 보이지 않는다', async () => {
    const id = await talker();
    await h.t.db.execute(sql`ALTER TABLE staff_access_logs ADD CONSTRAINT refuse CHECK (false) NOT VALID`);
    try {
      const r = await view(h.app, { user: id, reason: '문의' });
      expect(r.statusCode).toBe(500);
      expect(r.body).not.toContain('안녕');
    } finally {
      await h.t.db.execute(sql`ALTER TABLE staff_access_logs DROP CONSTRAINT refuse`);
    }
  });

  it('한 주소에서 많이 시도하면 맞는 키도 받지 않는다', async () => {
    const from = (key: string) => h.app.inject({ method: 'GET', url: '/staff', remoteAddress: '203.0.113.7', headers: { authorization: basic('kim', key) } });
    for (let i = 0; i < 30; i += 1) await from('wrong');
    expect((await from(KEY)).statusCode).toBe(429);
  });

  it('가림은 영어·일본어의 비밀번호와 코드에도 든다', () => {
    for (const [text, secret] of [['my password is Abc!2345', 'Abc!2345'], ['認証コード 5521', '5521'], ['the code: 9034', '9034']]) expect(maskPrivate(text!, false)).not.toContain(secret);
    expect(maskPrivate('3시에 12명이 모여', false)).toBe('3시에 12명이 모여');
  });
});
