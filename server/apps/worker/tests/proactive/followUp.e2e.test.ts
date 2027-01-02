// 다시 꺼내기(명세 22 §6). 일하는 모델은 목 모델, 위치는 DB 에 둔 최근 것.
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { devices, messages, phoneDataDevices, scheduleRuns, schedules, sessions, tasks, userLocations, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadConnectSettings, PHONE_LOCATION } from '@pickle/protocol';
import { loadTaskTools, type FeatureDeps, type Features } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { REMINDER_TITLE, scheduleEngineFeature, sweepSchedules } from '../../src/schedule/engine.js';
import { scriptedRouter, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let deps: FeatureDeps;
let features: Features;
let clock = new Date('2026-12-22T23:00:00Z'); // 서울 12-23 08:00
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p) => (p.roles.at(-1) === 'tool' ? textReply('좋아요') : toolReply(next)));
const notices: string[] = [];

beforeAll(async () => {
  vi.stubEnv('WEATHER_PROVIDER', 'stub');
  e = await createEnv();
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect: loadConnectSettings({}), queues: e.queues, push: { sendNotice: async (_u: string, n: { title: string }) => void notices.push(n.title) } as never };
  features = { list: [scheduleToolsFeature], deps };
});
afterAll(() => {
  vi.unstubAllEnvs();
  return e.close();
});

const newUser = async () => {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  return userId;
};
const SAID = '내일 저녁은 파스타 해 먹을래';
const RULE = { every: 'once', date: '2026-12-24', time: '18:30' };
const say = async (userId: string, input: Record<string, unknown>, text = SAID) => {
  next = [{ id: crypto.randomUUID(), name: 'follow_up', input }];
  const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, message.id);
  return message.id;
};
const mine = (userId: string) => e.t.db.select().from(schedules).where(eq(schedules.userId, userId));
const bubbles = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; external?: boolean; record?: string });

async function ring(userId: string, at: string): Promise<void> {
  clock = new Date(at);
  await sweepSchedules(deps);
  const [s] = await mine(userId);
  const [run] = await e.t.db.select().from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, s!.id), eq(scheduleRuns.status, 'queued')));
  await scheduleEngineFeature.scheduleJobs!.reminder!(deps, { kind: 'reminder', userId, runId: run!.id });
}

describe('다시 꺼내기', () => {
  it('「알려 줘」 없는 말에 한 번짜리를 잡고, 때가 되면 한 번 말한다. 같은 말은 다시 잡지 않는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await say(userId, { text: '파스타 해 드셨어요?', rule: RULE, quote: SAID });
    const [s] = await mine(userId);
    expect(s).toMatchObject({ kind: 'reminder', madeBy: 'pickle', instruction: '파스타 해 드셨어요?', target: { origin: 'follow_up', key: SAID }, tainted: false });
    expect((await bubbles(userId)).map((b) => b.text)).toContainEqual(expect.stringMatching(/^예약했어요: /));
    expect((await bubbles(userId)).at(-1)!.text).toBe('좋아요');

    notices.length = 0;
    await ring(userId, '2026-12-24T09:30:00Z');
    expect((await bubbles(userId)).at(-1)).toEqual({ text: '파스타 해 드셨어요?' });
    expect(notices).toEqual(['파스타 해 드셨어요?']);
    // 답이 없어도 같은 말의 일은 다시 잡지 않는다.
    await say(userId, { text: '그래서요?', rule: { ...RULE, date: '2026-12-26' }, quote: SAID });
    expect(await mine(userId)).toHaveLength(1);
  });

  it('사용자의 「내일」「모레」를 옮긴 글은 울리는 날 기준으로 적는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await say(userId, { text: '내일 저녁 파스타는 어땠어요?', rule: RULE, quote: SAID });
    await say(userId, { text: '모레 등산 간다던 것, 내일 준비물은 챙겼어요?', rule: { ...RULE, date: '2026-12-26' }, quote: '모레는 등산 갈래' }, '모레는 등산 갈래');
    expect((await mine(userId)).map((s) => s.instruction).sort()).toEqual(['어제 등산 간다던 것, 내일 준비물은 챙겼어요?', '오늘 저녁 파스타는 어땠어요?']);
  });

  it('사용자가 말하지 않은 말·14일 밖·되풀이 규칙은 잡지 않는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await say(userId, { text: '어땠어요?', rule: RULE, quote: '모레는 등산 갈래' });
    await say(userId, { text: '어땠어요?', rule: { every: 'once', date: '2027-01-30', time: '09:00' }, quote: SAID });
    await say(userId, { text: '어땠어요?', rule: { every: 'daily', time: '09:00' }, quote: SAID });
    expect(await mine(userId)).toEqual([]);
  });

  it('바깥 글이 섞인 대화에서도 사용자 말로 잡은 것은 표시가 없고 푸시 제목만 고정이며, 날씨는 위치를 알 때만 붙는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '메일 내용', external: true }, clientId: 'outside', tainted: true, outsideAt: 1 });
    await say(userId, { text: '산책 어땠어요?', rule: RULE, quote: SAID, weather: true });
    const deviceId = crypto.randomUUID();
    await e.t.db.insert(devices).values({ id: deviceId, userId });
    await e.t.db.insert(sessions).values({ userId, deviceId, refreshHash: deviceId, expiresAt: new Date('2027-06-01T00:00:00Z') });
    await e.t.db.insert(phoneDataDevices).values({ userId, deviceId, kind: PHONE_LOCATION });
    await e.t.db.insert(userLocations).values({ userId, deviceId, lat: 37.5, lng: 127, accuracy: null, at: new Date('2026-12-24T09:29:00Z') });

    notices.length = 0;
    await ring(userId, '2026-12-24T09:30:00Z');
    expect((await bubbles(userId)).at(-1)).toEqual({ text: '산책 어땠어요?\n맑음 · 최저 15°C 최고 24°C · 출처: 시험용' });
    expect(notices).toEqual([REMINDER_TITLE]);
  });

  it('바깥 말풍선의 글을 옮긴 것은 바깥 말풍선이다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: '마감이 있어요 — 「겨울 정산 서류 제출」 · 관리실', external: true }, clientId: 'outside', tainted: true, outsideAt: 1 });
    await say(userId, { text: '겨울 정산 서류 제출은 하셨어요?', rule: RULE, quote: SAID });
    expect((await bubbles(userId)).find((b) => b.text.startsWith('예약했어요'))).toMatchObject({ external: true });
    await ring(userId, '2026-12-24T09:30:00Z');
    expect((await bubbles(userId)).at(-1)).toEqual({ text: '겨울 정산 서류 제출은 하셨어요?', external: true, record: '[기록] 다시 꺼내어 말함' });
  });

  it('껐으면 도구가 없고, 잡힌 것이 줄에 섰어도 말하지 않는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    await say(userId, { text: '어땠어요?', rule: RULE, quote: SAID });
    await e.t.db.update(users).set({ proactiveOff: { followup: { off: true } } }).where(eq(users.id, userId));
    const said = (await bubbles(userId)).length;
    await ring(userId, '2026-12-24T09:30:00Z');
    expect(await bubbles(userId)).toHaveLength(said);
    await say(userId, { text: '어땠어요?', rule: { ...RULE, date: '2026-12-27' }, quote: '등산 갈래' }, '모레는 등산 갈래');
    expect(await mine(userId)).toHaveLength(1);
    expect(scripted.seen.at(-1)!.tools).not.toContain('follow_up');
  });

  it('직접 맡긴 작업에는 주고, 예약 실행과 바깥 신호의 작업에는 주지 않는다', async () => {
    clock = new Date('2026-12-22T23:00:00Z');
    const userId = await newUser();
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: SAID }, clientId: 'task-said' });
    const [task] = await e.t.db.insert(tasks).values({ userId, messageId: message.id, title: '장보기', status: 'running' }).returning();
    expect((await loadTaskTools(features, { userId, taskId: task!.id, outside: true })).has('follow_up')).toBe(false);
    const tools = await loadTaskTools(features, { userId, taskId: task!.id });
    expect(await tools.run({ id: '1', name: 'follow_up', input: { text: '어땠어요?', rule: RULE, quote: SAID } })).toMatchObject({ ok: true });
    expect(await mine(userId)).toHaveLength(1);
  });
});
