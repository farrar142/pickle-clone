import { and, asc, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { messages, schedules, users } from '@pickle/db';
import { postMessage, removeSchedule, updateSchedule } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import type { Features } from '@pickle/core/base/feature.js';
import { instructionOf, scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

describe('할 일은 사용자 말 조각으로만', () => {
  const said = ['영화 시간표 찾아 줘 매주', '월요일 9시에 그리고 예매율도'];

  it('말한 순서대로 잇는다', () => {
    expect(instructionOf(['예매율도', '영화 시간표 찾아 줘'], said)).toEqual({ ok: true, text: '영화 시간표 찾아 줘 예매율도' });
  });

  it('없는 말·짧은 조각·넷 이상·빈 목록은 거절한다', () => {
    for (const quotes of [['영화표 예매해 줘'], ['영화'], ['영화 시간', '시간표 찾', '월요일 9', '예매율도'], [], '영화 시간표']) expect(instructionOf(quotes, said).ok).toBe(false);
  });
});

describe('대화의 예약 도구', () => {
  let e: Env;
  const now = new Date('2026-12-22T23:00:00Z'); // 서울 12-23 08:00
  /** 다음 차례에 모델이 부를 도구. */
  type Calls = Array<{ id: string; name: string; input: unknown }>;
  let next: Calls = [];
  /** 도구 결과를 받은 뒤 이어서 부를 것. 다 쓰면 글을 낸다. */
  let again: Calls[] = [];
  let silent = false;
  const scripted = scriptedRouter((p) => {
    if (p.roles.at(-1) !== 'tool') return toolReply(next);
    const more = again.shift();
    if (more) return toolReply(more);
    return textReply(silent || p.json.includes('알림 말풍선은 서버가 이미 냈다') ? '' : '알겠어요');
  });
  let features: Features;

  beforeAll(async () => {
    e = await createEnv();
    features = { list: [scheduleToolsFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router: scripted.router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
  });
  afterAll(() => e.close());

  const newUser = async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    return userId;
  };
  let n = 0;
  const say = async (userId: string, body: Record<string, unknown>, name: string, input: unknown) => {
    next = [{ id: `s${++n}`, name, input }];
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body, clientId: `c${n}` });
    await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
  };
  const mine = (userId: string) => e.t.db.select().from(schedules).where(and(eq(schedules.userId, userId), isNull(schedules.deletedAt))).orderBy(asc(schedules.createdAt));
  const bubbles = async (userId: string) =>
    (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; scheduleId?: string });
  const daily = { every: 'daily', time: '09:00' };
  const NEWS = '상영 시간표 찾아 줘';

  it('만들면 할 일 전문과 「지우기」가 붙는 말풍선 하나만 낸다', async () => {
    const userId = await newUser();
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily });
    const [s] = await mine(userId);
    expect(s).toMatchObject({ kind: 'task', madeBy: 'user', instruction: NEWS, title: NEWS });
    expect(await bubbles(userId)).toEqual([{ text: `예약했어요: ${NEWS} · 매일 09:00 · 다음 12월 23일 (수) 09:00`, scheduleId: s!.id, shown: expect.any(String) }]);

    // 같은 말을 다시 해도 하나다.
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily });
    expect(await mine(userId)).toHaveLength(1);
    expect(scripted.seen.at(-1)!.system).toContain(`[예약 ${s!.id}] 「${NEWS}」 · 매일 09:00`);
  });

  it('시각을 되묻고 받은 답에서 앞의 말을 옮길 수 있다', async () => {
    const userId = await newUser();
    await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: `매일 ${NEWS}` }, clientId: 'before' });
    await say(userId, { text: '9시' }, 'create_schedule', { quotes: [NEWS], rule: daily });
    expect(await mine(userId)).toHaveLength(1);
  });

  it('「제안」에서 온 말은 조각으로 치지 않는다', async () => {
    const userId = await newUser();
    await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: `매일 ${NEWS}` }, clientId: 'before' });
    await say(userId, { text: `매일 9시에 ${NEWS}`, fromExplore: true }, 'create_schedule', { quotes: [NEWS], rule: daily });
    expect(await mine(userId)).toEqual([]);
  });

  it('고치기·멈추기·다시 시작·지우기는 이번 말의 quote 가 있어야 한다', async () => {
    const userId = await newUser();
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily });
    const id = (await mine(userId))[0]!.id;

    await say(userId, { text: '고마워 그런데 말이야' }, 'delete_schedule', { id, quote: '예약 지워' });
    expect(await mine(userId)).toHaveLength(1);

    await say(userId, { text: '예약 멈춰' }, 'pause_schedule', { id, quote: '예약 멈춰' });
    expect((await mine(userId))[0]).toMatchObject({ state: 'paused' });

    await say(userId, { text: '10시로 다시 시작해' }, 'update_schedule', { id, quote: '다시 시작', rule: { every: 'daily', time: '10:00' }, resume: true });
    expect((await mine(userId))[0]).toMatchObject({ state: 'on', rule: { every: 'daily', time: '10:00' } });

    await say(userId, { text: '예약 지워' }, 'delete_schedule', { id, quote: '예약 지워' });
    expect(await mine(userId)).toEqual([]);
  });

  it('remind_later 는 피클이 만든 것이고 14일 안만, 지운 것은 되살리지 않는다', async () => {
    const userId = await newUser();
    const once = (date: string, quote = '내일 알려 줘') => ({ text: '우산 챙기기', quote, rule: { every: 'once', date, time: '09:00' } });
    // 근거로 옮긴 부분이 이번 말에 없으면 만들지 않는다.
    await say(userId, { text: '비가 온대' }, 'remind_later', once('2026-12-24'));
    expect(await mine(userId)).toEqual([]);
    await say(userId, { text: '우산 챙기라고 내일 알려 줘' }, 'remind_later', once('2027-02-01'));
    expect(await mine(userId)).toEqual([]);

    await say(userId, { text: '우산 챙기라고 내일 알려 줘' }, 'remind_later', once('2026-12-24'));
    const [s] = await mine(userId);
    expect(s).toMatchObject({ kind: 'reminder', madeBy: 'pickle', instruction: '우산 챙기기' });
    expect(s!.expiresAt).not.toBeNull();
    expect((await bubbles(userId)).at(-1)).toMatchObject({ scheduleId: s!.id });

    await say(userId, { text: '예약 지워' }, 'delete_schedule', { id: s!.id, quote: '예약 지워' });
    await say(userId, { text: '아까 그거 말이야' }, 'remind_later', once('2026-12-24', '아까 그거'));
    expect(await mine(userId)).toEqual([]);
  });

  it('알려 달라는 말 하나로 remind_later 를 부르면 예약 안내로 답이 끝난다', async () => {
    const userId = await newUser();
    const before = scripted.seen.length;
    await say(userId, { text: '1분 뒤에 물 마시라고 알려 줘' }, 'remind_later', { text: '물 마시기', quote: '물 마시라고 알려 줘', rule: { every: 'once', date: '2026-12-23', time: '08:01' } });
    expect(scripted.seen.length - before).toBe(1);
    expect(await bubbles(userId)).toHaveLength(1);
  });

  it('채팅의 예약 말풍선은 고치고 멈추고 지운 상태를 보이고, 시각을 고치면 옛 시각을 남기지 않는다', async () => {
    const userId = await newUser();
    await say(userId, { text: '매일 아침 8시에 서울 날씨 알려 줘' }, 'create_schedule', { quotes: ['매일 아침 8시에 서울 날씨 알려 줘'], rule: { every: 'daily', time: '08:00' } });
    const [s] = await e.t.db.select().from(schedules).where(eq(schedules.userId, userId));
    const bubble = async () => (await bubbles(userId))[0]!.text;
    const mine = { userId, id: s!.id };
    const changed = await updateSchedule(e.t.db, e.redis, { ...mine, rule: { every: 'daily', time: '07:30' } }, now);
    expect(changed.instruction).not.toContain('8시');
    expect(await bubble()).toContain('매일 07:30 · 다음');
    expect(await bubble()).not.toContain('8시');
    await updateSchedule(e.t.db, e.redis, { ...mine, state: 'paused' }, now);
    expect(await bubble()).toMatch(/^예약을 멈췄어요: .* · 매일 07:30$/);
    await removeSchedule(e.t.db, e.redis, mine, now);
    expect(await bubble()).toMatch(/^지운 예약이에요: /);
  });

  const made = (id: string, what: string, time = '09:00') => ({ id, name: 'create_schedule', input: { quotes: [what], rule: { every: 'daily', time } } });
  const run = async (text: string, first: Calls, ...rest: Calls[]) => {
    const userId = await newUser();
    again = rest;
    silent = true;
    next = first;
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `r${++n}` });
    await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
    silent = false;
    return (await bubbles(userId)).map((b) => b.text.split(' · ')[0]);
  };

  it('만든 것을 다시 부르고 글이 없어도 「못 했어요」·「이미」를 내지 않는다', async () => {
    const bad = { id: 'b', name: 'create_schedule', input: { quotes: [NEWS], rule: { every: 'daily' } } };
    expect(await run(`매일 9시에 ${NEWS}`, [made('a', NEWS)], [made('b', NEWS)])).toEqual([`예약했어요: ${NEWS}`]);
    expect(await run(`매일 9시에 ${NEWS}`, [made('a', NEWS)], [bad])).toEqual([`예약했어요: ${NEWS}`]);
    expect(await run(`매일 9시에 ${NEWS}`, [bad], [made('a', NEWS)])).toEqual([`예약했어요: ${NEWS}`]);
  });

  it('만든 뒤에 모델을 다시 불러 「이미 있다」고 답하지 않는다', async () => {
    const userId = await newUser();
    const calls = scripted.seen.length;
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily });
    expect(scripted.seen.length).toBe(calls + 1);
  });

  it('남은 부탁이 있어 이어 부를 때, 방금 만든 것을 또 만들면 이미 있었다고 알리지 않는다', async () => {
    const other = '환율 알려 줘';
    expect(await run(`매일 9시에 ${NEWS} 그리고 ${other}`, [made('a', NEWS)], [made('b', NEWS)])).toEqual([`예약했어요: ${NEWS}`]);
    expect(scripted.seen.at(-1)!.json).toContain('방금 만들었다');
    expect(scripted.seen.at(-1)!.json).not.toContain('같은 예약이 이미 있어');
  });

  it('하나는 만들고 다른 하나가 실패하면 실패한 것을 말한다', async () => {
    const other = '환율 알려 줘';
    const past = { id: 'b', name: 'create_schedule', input: { quotes: [other], rule: { every: 'once', date: '2020-01-01', time: '09:00' } } };
    const bad = { id: 'b', name: 'create_schedule', input: { quotes: [other], rule: { every: 'daily' } } };
    const said = await run(`매일 9시에 ${NEWS} 그리고 ${other}`, [made('a', NEWS)], [bad]);
    expect(said).toEqual([`예약했어요: ${NEWS}`, '다른 하나는 예약하지 못했어요. 그것만 다시 말해 주세요.']);
    expect((await run(`매일 9시에 ${NEWS} 그리고 ${other}`, [made('a', NEWS), past])).length).toBeGreaterThan(1);
  });

  it('이름과 말풍선에서 때를 되풀이하지 않는다', async () => {
    const words = '내일 아침 9시에 한 번만 회의 자료 챙기라고 알려줘';
    const once = { id: 'a', name: 'create_schedule', input: { quotes: [words], rule: { every: 'once', date: '2026-12-24', time: '09:00' } } };
    expect(await run(words, [once])).toEqual(['예약했어요: 회의 자료 챙기라고 알려줘']);
  });

  it('지운 예약은 모델에게 「없음」과 지워짐 표시로 보이고, 말풍선도 지운 것을 보인다', async () => {
    const userId = await newUser();
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily, title: '상영 시간표' });
    const [s] = await mine(userId);
    expect(s).toMatchObject({ title: '상영 시간표', instruction: NEWS });
    await removeSchedule(e.t.db, e.redis, { userId, id: s!.id }, now);
    scripted.seen.length = 0;
    await say(userId, { text: `매일 9시에 ${NEWS}` }, 'create_schedule', { quotes: [NEWS], rule: daily });
    const seen = scripted.seen[0]!;
    expect(seen.system).toContain('지금 있는 예약: 없음');
    expect(seen.json).toContain('[기록] (여기서 말한 것은 지금 지워졌다) 지운 예약이에요: 상영 시간표');
    expect((await bubbles(userId))[0]!.text).toBe('지운 예약이에요: 상영 시간표');
    expect(await mine(userId)).toHaveLength(1);
  });
});
