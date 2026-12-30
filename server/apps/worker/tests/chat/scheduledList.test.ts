// 「뭐 켜 놨지?」와 「[지금]」 줄, 켠 뒤의 헛답, 빈 답(명세 11 §4). 모델은 목 모델.
import { MockLanguageModelV4 } from 'ai/test';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { automations, connections, messages, schedules, users } from '@pickle/db';
import { postMessage, removeAutomation, removeSchedule } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import { automationFeature } from '../../src/automation/feature.js';
import { mailWatcher } from '../../src/automation/mail.js';
import type { Features } from '@pickle/core/base/feature.js';
import { onlyOneRequest } from '@pickle/core/base/oneRequest.js';
import { asksList, NONE_TEXT, scheduledListFeature } from '@pickle/core/chat/scheduledList.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

type Calls = Array<{ id: string; name: string; input: unknown }>;
/** 모델이 차례로 낼 것. 다 쓰면 빈 답이다. */
let replies: Array<Calls | string> = [];
const scripted = scriptedRouter(() => {
  const r = replies.shift() ?? '';
  return typeof r === 'string' ? textReply(r) : toolReply(r);
});

let e: Env;
let features: Features;
const now = new Date('2026-12-22T23:00:00Z'); // 서울 12-23 08:00

beforeAll(async () => {
  e = await createEnv();
  features = { list: [scheduleToolsFeature, automationFeature({ enabled: true, watchers: [mailWatcher] }), scheduledListFeature], deps: { db: e.t.db, redis: e.redis, now: () => now, router: scripted.router, push: undefined as never, connect: loadConnectSettings({}), queues: e.queues } };
});
afterAll(() => e.close());

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: `google:${userId}`, mailOn: true, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
  return userId;
}
async function say(userId: string, text: string, ...script: Array<Calls | string>) {
  replies = script;
  scripted.seen.length = 0;
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
  await createTurnRunner(scripted.router, { features, now: () => now })({ db: e.t.db, redis: e.redis }, userId, message.id);
}
const bubbles = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
/** 첫 호출의 「[지금]」 줄(`seen` 은 이 줄을 뺀다). */
const nowSent = (): string => {
  const sent = (scripted.router.model('main') as MockLanguageModelV4).doGenerateCalls.at(-scripted.seen.length)!.prompt;
  return /\[지금\] \d[^"\\]*/.exec(JSON.stringify(sent))![0];
};

const NEWS = '상영 시간표 찾아 줘';
const PARCEL = '택배 메일 2시간 동안 오면 알려줘';
const schedule: Calls = [{ id: 's1', name: 'create_schedule', input: { quotes: [NEWS], rule: { every: 'daily', time: '09:00' } } }];
const watch: Calls = [{ id: 'a1', name: 'create_automation', input: { quotes: [PARCEL], trigger: { type: 'mail', from: ['택배'] }, action: 'notify', options: { period: '2시간 동안' } } }];
const show: Calls = [{ id: 'l1', name: 'show_scheduled', input: {} }];
const look: Calls = [{ id: 'k1', name: 'look_up', input: { kind: 'mail', query: '택배' } }];

describe('켜 둔 것', () => {
  it('목록은 서버가 말풍선 하나로 답하고, 지운 뒤의 모델은 마지막 글에서 「없음」을 받는다', async () => {
    const userId = await newUser();
    await say(userId, `매일 9시에 ${NEWS}`, schedule);
    await say(userId, PARCEL, watch, '');
    const [a] = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    await e.t.db.update(automations).set({ state: 'paused' }).where(eq(automations.id, a!.id));

    await say(userId, '뭐 켜 놨지?', show, '이 글은 나가지 않는다');
    expect(scripted.seen).toHaveLength(1);
    expect(nowSent()).toBe(`[지금] 2026년 12월 23일 (수) 08:00 (한국 시간) · 오늘 12월 23일 (수), 내일 12월 24일 (목), 모레 12월 25일 (금), 12월 26일 (토), 12월 27일 (일), 12월 28일 (월), 12월 29일 (화), 12월 30일 (수) · 켜 둔 것: 「${NEWS}」, 「${a!.title}」(멈춤)`);
    expect((await bubbles(userId)).at(-1)).toBe(`예약·자동화 2개예요.\n· ${NEWS} · 매일 09:00\n· ${a!.title} · 오전 10:00까지 · 멈춤`);

    const [s] = await e.t.db.select().from(schedules).where(eq(schedules.userId, userId));
    await removeSchedule(e.t.db, e.redis, { userId, id: s!.id }, now);
    await removeAutomation(e.t.db, e.redis, { userId, id: a!.id }, now);
    await say(userId, '뭐 켜 놨지?', show);
    expect(nowSent()).toContain('켜 둔 것: 없음');
    expect((await bubbles(userId)).at(-1)).toBe(NONE_TEXT);
  });

  it('다른 부탁이 함께 있으면 목록 뒤에 모델을 다시 부른다', async () => {
    const userId = await newUser();
    await say(userId, '뭐 켜 놨지? 그리고 인사해 줘', show, '안녕하세요');
    expect((await bubbles(userId)).slice(-2)).toEqual([NONE_TEXT, '안녕하세요']);
    expect(['뭐 켜 놨지?', '켜 놓고 있는 거 뭐야', '자동화 목록 보여줘'].every(onlyOneRequest)).toBe(true);
    expect(['메일 알림 지우고 뭐 남았는지 보여줘', '뭐 켜 놨지? 다 지워'].some(onlyOneRequest)).toBe(false);
  });

  it('켠 뒤에 부탁하지 않은 look_up 만 부르면 모델을 더 부르지 않는다', async () => {
    const userId = await newUser();
    await say(userId, PARCEL, watch, look, '해당 없음.');
    expect(scripted.seen).toHaveLength(2);
    expect(await bubbles(userId)).toHaveLength(1);
  });

  it('켠 뒤에 묻지 않은 목록은 내지 않고 차례를 끝낸다', async () => {
    const userId = await newUser();
    await say(userId, PARCEL, watch, show, '해당 없음.');
    expect(scripted.seen).toHaveLength(2);
    expect(await bubbles(userId)).toHaveLength(1);
    // 같은 응답에 함께 불러도 내지 않는다. 이미 있다는 답 뒤에도 같다.
    await say(userId, PARCEL, [...watch, ...show], show);
    expect(await bubbles(userId)).toHaveLength(2);
    expect((await bubbles(userId)).at(-1)).toBe('이미 켜 둔 일이에요.');
    // 목록도 물었으면 둘 다 한다.
    const [a] = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    const words = '뭐 켜 놨는지 보여주고 택배 메일 알림은 꺼줘';
    await say(userId, words, [{ id: 'd1', name: 'delete_automation', input: { id: a!.id, quote: '택배 메일 알림은 꺼줘' } }, ...show], '');
    expect((await bubbles(userId)).slice(-2)).toEqual([NONE_TEXT, '자동화를 지웠어요.']);
    expect(['뭐 켜 놨지?', '그거 말고 켜 둔 거', '자동화 몇 개 있어?'].every(asksList)).toBe(true);
    expect([PARCEL, `매일 9시에 ${NEWS}`, '결제 메일 온 거 있나 찾아보고 앞으로 오면 알려줘'].some(asksList)).toBe(false);
  });

  it('글자·숫자·그림 문자가 없는 답은 빈 답이다', async () => {
    const userId = await newUser();
    await say(userId, '그거 말고 켜 둔 거', show, '.');
    expect((await bubbles(userId)).at(-1)).toBe(NONE_TEXT);
    await say(userId, '고마워 잘 했어', '👍');
    expect((await bubbles(userId)).at(-1)).toBe('👍');
    // 첫 호출의 「…」는 빈 답이라 한 번 더 부른다.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await say(userId, '거기 있어?', ' … ', '네, 있어요');
    expect((await bubbles(userId)).at(-1)).toBe('네, 있어요');
    warn.mockRestore();
  });

  it('첫 호출이 비면 한 번만 다시 부른다', async () => {
    const userId = await newUser();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await say(userId, '안녕', '', '반가워요');
    expect((await bubbles(userId)).at(-1)).toBe('반가워요');
    expect(warn.mock.calls.filter((c) => String(c[0]).includes('turn_empty_retry'))).toHaveLength(1);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await say(userId, '거기 있어?', '', '');
    expect(scripted.seen).toHaveLength(2);
    expect((await bubbles(userId)).at(-1)).toContain('문제가 생겼어요');

    // 서버가 지우는 답(기록 줄 옮겨 적기), 받을 곳 없는 도구 호출도 한 번 다시 부른다. 로그에는 종류만 남는다.
    const record = '[기록] 이 말에는 오류로 답하지 못했다.';
    const unknown: Calls = [{ id: 'x1', name: 'no_such_tool', input: {} }];
    for (const [kind, ...script] of [['filtered', record], ['unhandled_call', unknown]] as const) {
      warn.mockClear();
      await say(userId, '민수 피클 써?', ...script, '네, 써요');
      expect((await bubbles(userId)).at(-1)).toBe('네, 써요');
      const logged = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('turn_empty_retry'));
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0]!)).toMatchObject({ kind });
      expect(logged[0]).not.toContain('오류로 답하지');
    }
    await say(userId, '거기 있어?', record, record);
    expect(scripted.seen).toHaveLength(2);
    expect((await bubbles(userId)).at(-1)).toContain('문제가 생겼어요');
    warn.mockRestore();
    error.mockRestore();
  });
});
