// 관리자의 대화 열람(명세 21 §16.24, 24): 기록을 남긴 뒤에만 보이고 비밀값을 가린다.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { messages, staffAccessLogs, users } from '@pickle/db';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { maskPrivate } from '@pickle/protocol';
import { openTranscript } from '../src/admin/transcript.js';

const ADMIN = '11111111-2222-3333-4444-555555555555';
const at = new Date('2026-12-21T00:00:00Z');
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.drop();
});

async function talker() {
  const [user] = await t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
  const said = (seq: number, role: string, text: string) => t.db.insert(messages).values({ userId: user!.id, seq, role: role as 'user', kind: 'text', body: { text } });
  await said(1, 'user', '<b>안녕</b> 카드는 4111 1111 1111 1111');
  await said(2, 'pickle', '비밀번호를 알려 주세요');
  await said(3, 'user', 'hunter2!');
  await said(4, 'user', '인증번호 482913');
  return user!.id;
}
const logs = (userId: string) => t.db.select({ staff: staffAccessLogs.staff, reason: staffAccessLogs.reason }).from(staffAccessLogs).where(eq(staffAccessLogs.targetUserId, userId));

describe('대화 열람', () => {
  it('까닭이 비면 열리지 않고 기록도 없다', async () => {
    const id = await talker();
    expect(await openTranscript(t.db, { by: ADMIN, userId: id, reason: '  ', at })).toBeNull();
    expect(await logs(id)).toEqual([]);
  });

  it('관리자 id 로 열람을 기록하고 오래된 것부터 비밀번호·카드 번호·인증번호를 가려 준다', async () => {
    const id = await talker();
    const bubbles = (await openTranscript(t.db, { by: ADMIN, userId: id, reason: ' 문의 확인 ', at }))!;
    expect(bubbles.map((b) => b.role)).toEqual(['user', 'pickle', 'user', 'user']);
    expect(bubbles[0]!.text).toContain('<b>안녕</b>');
    for (const secret of ['4111', 'hunter2', '482913']) expect(bubbles.map((b) => b.text).join('\n')).not.toContain(secret);
    expect(await logs(id)).toEqual([{ staff: ADMIN, reason: '문의 확인' }]);
  });

  it('최근 200개만 보인다', async () => {
    const id = await talker();
    await t.db.insert(messages).values(Array.from({ length: 200 }, (_, i) => ({ userId: id, seq: 10 + i, role: 'user' as const, kind: 'text' as const, body: { text: `말 ${i}` } })));
    const bubbles = (await openTranscript(t.db, { by: ADMIN, userId: id, reason: '문의', at }))!;
    expect([bubbles.length, bubbles[0]!.text, bubbles.at(-1)!.text]).toEqual([200, '말 0', '말 199']);
  });

  it('기록을 남기지 못하면 내용을 주지 않는다', async () => {
    const id = await talker();
    await t.db.execute(sql`ALTER TABLE staff_access_logs ADD CONSTRAINT refuse CHECK (false) NOT VALID`);
    try {
      await expect(openTranscript(t.db, { by: ADMIN, userId: id, reason: '문의', at })).rejects.toThrow();
    } finally {
      await t.db.execute(sql`ALTER TABLE staff_access_logs DROP CONSTRAINT refuse`);
    }
  });

  it('가림은 영어·일본어의 비밀번호와 코드에도 든다', () => {
    for (const [text, secret] of [['my password is Abc!2345', 'Abc!2345'], ['認証コード 5521', '5521'], ['the code: 9034', '9034']]) expect(maskPrivate(text!, false)).not.toContain(secret);
    expect(maskPrivate('3시에 12명이 모여', false)).toBe('3시에 12명이 모여');
  });
});
