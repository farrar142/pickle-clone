// 하루 사용량 소진 중의 채팅(명세 21 §3).
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withUsageCharge } from '@pickle/agent';
import { messages, usageTickets, usageWindows, users } from '@pickle/db';
import { chargeUsage, postMessage } from '@pickle/events';
import { quotableText, UNANSWERED_MARK, loadUsageSettings } from '@pickle/protocol';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
const scripted = scriptedRouter(() => textReply('응'), () => JSON.stringify({ blocked: 'none' }));
const now = new Date('2026-12-21T10:00:00+09:00');
const run = createTurnRunner(scripted.router, { now: () => now });

beforeAll(async () => {
  e = await createEnv();
});
afterAll(async () => {
  await e.close();
});

describe('사용량 소진 중의 채팅', () => {
  it('모델 없이 고정 말풍선으로 답하고, 그 말은 다음 차례에서 근거가 아니다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, now);
    const say = async (text: string) => {
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text } });
      await withUsageCharge(async () => {}, () => run({ db: e.t.db, redis: e.redis }, userId, message.id));
    };
    const bodies = async () => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => m.body as { text: string });

    const calls = scripted.seen.length;
    await say('내일 8시에 깨워 줘');
    expect(scripted.seen.length).toBe(calls);
    const [asked, told] = await bodies();
    expect(quotableText(asked)).toBe('');
    expect(told).toMatchObject({ text: '오늘 한도를 다 썼어요. 18시간 0분 뒤에 다시 쓸 수 있어요.\n멈추기·취소는 단추로 할 수 있어요.', usageLimit: { resetAt: '2026-12-21T19:00:00.000Z', tickets: 0 } });

    await e.t.db.update(usageWindows).set({ used: 0 }).where(eq(usageWindows.userId, userId));
    await say('안녕');
    expect(scripted.seen.at(-1)!.json).toContain(UNANSWERED_MARK);
    expect((await bodies()).at(-1)!.text).toBe('응');
  });

  it('자동 사용을 켰으면 한 장을 쓰고 채팅에 알린 뒤 답한다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done', ticketAuto: true }).where(eq(users.id, userId));
    await e.t.db.insert(usageTickets).values({ userId, reason: 'onboarding', seq: 0 });
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, now);
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: '안녕' } });
    await withUsageCharge(async () => {}, () => run({ db: e.t.db, redis: e.redis }, userId, message.id));
    const texts = (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
    expect(texts).toEqual(['안녕', '티켓 1장을 자동으로 사용했어요', '응']);
  });
});
