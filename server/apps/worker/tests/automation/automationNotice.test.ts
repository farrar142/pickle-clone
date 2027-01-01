// 자동화의 알림(명세 11 §11): 조용한 시간 관문, 8시 모음, 브리핑 덧붙임, 묶기. 시계를 주입한다.
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automationEvents, automations, heldNotices, messages, permissionRequests, scheduleRuns, schedules, tasks, users } from '@pickle/db';
import type { AutomationTrigger } from '@pickle/protocol';
import { gatedPush } from '@pickle/core/notify/gate.js';
import { automationNoticeFeature, BUNDLING_TEXT, DAILY_NOTICE_MAX, noticeSignal } from '@pickle/core/automation/notices.js';
import { takeHeld } from '@pickle/core/notify/heldNotices.js';
import { inBriefingWindow, isQuiet, quietEnd } from '@pickle/core/notify/quiet.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import type { PushSender } from '@pickle/core/notify/push.js';
import { waitDeadline } from '@pickle/core/schedule/taskRun.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const SEOUL = 'Asia/Seoul';
const at = (iso: string) => new Date(iso);
/** 서울 시각. */
const seoul = (time: string, day = 23) => at(`2026-12-${day}T${time}+09:00`);

const MAIL: AutomationTrigger = { type: 'mail', from: ['거래처'] };
const WEEKDAYS: AutomationTrigger = { type: 'cycle', every: 'weekdays', time: '06:00' };
const BEFORE: AutomationTrigger = { type: 'calendar', words: [], when: 'before', minutes: 60 };

describe('조용한 시간', () => {
  it('23:00~08:00 이 조용하고, 끝은 그날(23시 뒤면 다음 날) 08:00 이다', () => {
    expect([seoul('22:59:59'), seoul('23:00:00'), seoul('07:59:59'), seoul('08:00:00')].map((t) => isQuiet(t, SEOUL))).toEqual([false, true, true, false]);
    expect(quietEnd(seoul('23:30:00'), SEOUL)).toEqual(seoul('08:00:00', 24));
    expect(quietEnd(seoul('03:00:00'), SEOUL)).toEqual(seoul('08:00:00'));
    expect([seoul('08:00:00'), seoul('08:09:59'), seoul('08:10:00')].map((t) => inBriefingWindow(t, SEOUL))).toEqual([true, true, false]);
  });

  it('설정한 시간을 따르고(자정을 넘지 않는 구간 포함), 끄면 조용하지 않다', () => {
    const noon = { quietOn: true, quietFrom: 12, quietTo: 14 };
    expect([seoul('11:59:59'), seoul('12:00:00'), seoul('13:59:59'), seoul('14:00:00')].map((t) => isQuiet(t, SEOUL, noon))).toEqual([false, true, true, false]);
    expect(quietEnd(seoul('12:30:00'), SEOUL, noon)).toEqual(seoul('14:00:00'));
    expect([seoul('14:00:00'), seoul('08:00:00')].map((t) => inBriefingWindow(t, SEOUL, noon))).toEqual([true, false]);
    expect(isQuiet(seoul('02:00:00'), SEOUL, { quietOn: false, quietFrom: 23, quietTo: 8 })).toBe(false);
  });

  it('판정은 그때의 시간대다', () => {
    const t = seoul('03:00:00');
    expect([isQuiet(t, SEOUL), isQuiet(t, 'America/New_York')]).toEqual([true, false]);
  });

  it('밤에 뜬 자동화의 카드는 08:00 부터 12시간, 그 밖은 뜬 때부터다', () => {
    const night = seoul('02:00:00');
    expect(waitDeadline(night, { automation: true, timeZone: SEOUL })).toEqual(seoul('20:00:00'));
    expect(waitDeadline(night, { automation: false, timeZone: SEOUL })).toEqual(seoul('14:00:00'));
    expect(waitDeadline(seoul('12:00:00'), { automation: true, timeZone: SEOUL })).toEqual(seoul('00:00:00', 24));
  });
});

describe('알림 관문·모음·묶기', () => {
  let e: Env;
  let clock = seoul('02:00:00');
  let sent: Array<{ how: string; userId: string; title?: string; scheduleId?: string }>;
  let push: Required<PushSender>;
  let deps: FeatureDeps;

  beforeAll(async () => {
    e = await createEnv();
    const inner: Required<PushSender> = {
      sendTaskDone: async (p) => void sent.push({ how: 'taskDone', userId: p.userId }),
      sendPermissionRequest: async (p) => void sent.push({ how: 'permission', userId: p.userId }),
      sendPeer: async (p) => void sent.push({ how: 'peer', userId: p.userId }),
      progress: async () => false,
      sendNotice: async (userId, data) => void sent.push({ how: data.type, userId, title: data.title, ...(data.type === 'schedule' ? { scheduleId: data.scheduleId } : {}) }),
    };
    push = gatedPush(e.t.db, inner, () => clock);
    deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, push, connect: undefined as never, queues: e.queues };
  });
  afterAll(() => e.close());
  beforeEach(async () => {
    clock = seoul('02:00:00');
    sent = [];
    await e.t.db.delete(heldNotices);
    await e.t.db.delete(automationEvents);
  });

  const user = () => newSettingUser(e);
  const automation = async (userId: string, trigger: AutomationTrigger = MAIL, ringAtNight = false) =>
    (await e.t.db.insert(automations).values({ userId, title: '거래처 메일', instruction: '알려 줘', trigger, action: 'notify', options: { repeat: 'every', ringAtNight } }).returning({ id: automations.id }))[0]!.id;
  const notice = (userId: string, scheduleId: string) => push.sendNotice(userId, { type: 'schedule', scheduleId, title: '알림' });
  const taskOfRun = async (userId: string, run: { automationId?: string; scheduleId?: string }) => {
    const [r] = await e.t.db.insert(scheduleRuns).values({ ...run, slot: clock, status: 'running' }).returning({ id: scheduleRuns.id });
    const [t] = await e.t.db.insert(tasks).values({ userId, title: '작업', status: 'running', scheduleRunId: r!.id }).returning({ id: tasks.id });
    return { taskId: t!.id, runId: r!.id };
  };
  const scheduleOf = async (userId: string) =>
    (await e.t.db.insert(schedules).values({ userId, kind: 'task', madeBy: 'user', title: '정리', instruction: '정리', rule: { every: 'daily', time: '02:00' } }).returning({ id: schedules.id }))[0]!.id;
  const openRequest = async (userId: string, taskId: string) =>
    (await e.t.db.insert(permissionRequests).values({ userId, taskId, callId: 'c', emoji: '💬', title: '확인', rows: [], options: [], autonomy: 'ask_always', holdUntil: clock }).returning({ id: permissionRequests.id }))[0]!.id;
  const done = (userId: string, taskId: string) => push.sendTaskDone({ userId, taskId, cardId: 'c', title: '작업', ok: true, summary: '' });
  const ask = (userId: string, taskId: string, requestId: string = randomUUID()) => push.sendPermissionRequest({ userId, requestId, taskId, cardId: 'c', title: '확인' });
  const sweep = () => automationNoticeFeature.sweep!(deps);
  const held = (userId: string) => e.t.db.select({ kind: heldNotices.kind }).from(heldNotices).where(eq(heldNotices.userId, userId));
  const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);

  it('밤의 자동화 알림·작업 끝·허락 요청은 모으고, 8시에 한 번만 알린다', async () => {
    const userId = await user();
    const id = await automation(userId);
    const { taskId } = await taskOfRun(userId, { automationId: id });
    await notice(userId, id);
    await done(userId, taskId);
    await ask(userId, taskId, await openRequest(userId, taskId));
    expect(sent).toEqual([]);
    expect((await held(userId)).map((h) => h.kind).sort()).toEqual(['event', 'request', 'run']);

    clock = seoul('07:59:59');
    await sweep();
    expect(sent).toEqual([]);
    clock = seoul('08:00:00');
    await Promise.all([sweep(), sweep()]);
    await sweep();
    expect(sent).toEqual([{ how: 'schedule', userId, title: '조용한 시간에 모은 알려 드릴 일이 3건 있어요', scheduleId: id }]);
  });

  it('조용한 시간을 끄면 밤에도 바로 알리고, 바꾸면 그 끝에 모아 알린다', async () => {
    const off = await user();
    await e.t.db.update(users).set({ quietOn: false }).where(eq(users.id, off));
    await notice(off, await automation(off));
    expect(sent).toMatchObject([{ userId: off, title: '알림' }]);

    sent = [];
    const late = await user();
    await e.t.db.update(users).set({ quietFrom: 1, quietTo: 10 }).where(eq(users.id, late));
    const id = await automation(late);
    await notice(late, id);
    clock = seoul('08:00:00');
    await sweep();
    expect(sent).toEqual([]);
    clock = seoul('10:00:00');
    await sweep();
    expect(sent).toMatchObject([{ userId: late, title: '조용한 시간에 모은 알려 드릴 일이 1건 있어요' }]);
  });

  it('그새 사용자 시간대가 낮이 되면 다음 정리에서 보낸다', async () => {
    const userId = await user();
    await notice(userId, await automation(userId));
    await e.t.db.update(users).set({ timezone: 'America/New_York' }).where(eq(users.id, userId));
    await sweep();
    expect(sent).toMatchObject([{ title: '조용한 시간에 모은 알려 드릴 일이 1건 있어요' }]);
  });

  it('모은 뒤 앱이 채팅을 띄웠으면 보내지 않고, 그 뒤에 생긴 것만 센다. 답한 물음은 뺀다', async () => {
    const userId = await user();
    const id = await automation(userId);
    await notice(userId, id);
    clock = seoul('03:00:00');
    await e.t.db.update(users).set({ chatSeenAt: clock }).where(eq(users.id, userId));
    const { taskId } = await taskOfRun(userId, { automationId: id });
    clock = seoul('04:00:00');
    await ask(userId, taskId, randomUUID());
    clock = seoul('08:00:00');
    await sweep();
    expect(sent).toEqual([]);
    expect(await held(userId)).toEqual([]);
  });

  it.each([
    ['밤에도 알려 달라는 자동화', MAIL, true],
    ['평일의 정한 시각', WEEKDAYS, false],
    ['약속 N분 전', BEFORE, false],
  ] as const)('%s 는 밤에도 바로 울린다', async (_name, trigger, ringAtNight) => {
    const userId = await user();
    const id = await automation(userId, trigger, ringAtNight);
    const { taskId } = await taskOfRun(userId, { automationId: id });
    await notice(userId, id);
    await done(userId, taskId);
    await ask(userId, taskId);
    expect(sent.map((s) => s.how)).toEqual(['schedule', 'taskDone', 'permission']);
    expect(await held(userId)).toEqual([]);
  });

  it('시간 간격 주기는 밤에 모으고 낮에는 바로 울린다', async () => {
    const userId = await user();
    const id = await automation(userId, { type: 'cycle', every: 'hours', hours: 2 });
    await notice(userId, id);
    expect(sent).toEqual([]);
    clock = seoul('12:00:00');
    await notice(userId, id);
    expect(sent).toHaveLength(1);
  });

  it('지금 예약·브리핑·연결·통화·피클끼리·채팅에서 시킨 작업의 알림은 밤에도 지금처럼 울린다', async () => {
    const userId = await user();
    const scheduleId = await scheduleOf(userId);
    const { taskId } = await taskOfRun(userId, { scheduleId });
    const [chat] = await e.t.db.insert(tasks).values({ userId, title: '채팅 작업', status: 'running' }).returning({ id: tasks.id });
    await notice(userId, scheduleId);
    await push.sendNotice(userId, { type: 'briefing', title: 't' });
    await push.sendNotice(userId, { type: 'connection', connectionId: randomUUID(), title: 't' });
    await push.sendNotice(userId, { type: 'phone', phoneCallId: randomUUID(), title: 't', ringing: '1' });
    await push.sendPeer({ userId, errandId: randomUUID(), cardId: '', kind: 'ask', title: 't', body: '' });
    for (const id of [taskId, chat!.id]) {
      await done(userId, id);
      await ask(userId, id);
    }
    expect(sent.map((s) => s.how)).toEqual(['schedule', 'briefing', 'connection', 'phone', 'peer', 'taskDone', 'permission', 'taskDone', 'permission']);
    expect(await held(userId)).toEqual([]);
  });

  const signal = async (userId: string, automationId: string, n: number) => {
    const [ev] = await e.t.db.insert(automationEvents).values({ automationId, dedupeKey: `k${n}`, summary: `메일 ${n}`, createdAt: clock }).returning({ id: automationEvents.id });
    const run = () => noticeSignal(deps, { userId, automationId, eventId: ev!.id, message: { role: 'pickle', kind: 'text', body: { text: `메일 ${n}` } } });
    await run();
    await run();
  };

  it('하루 20번을 넘으면 말풍선·폰 없이 두고, 한 시간 묶음 말풍선(10줄)의 첫 번째만 울린다', async () => {
    clock = seoul('10:00:00');
    const userId = await user();
    const id = await automation(userId);
    for (let n = 1; n <= DAILY_NOTICE_MAX + 12; n++) await signal(userId, id, n);
    // 처음 묶일 때 까닭을 한 번 말한다. 세지 않고 울리지 않는다.
    expect(await bubbles(userId)).toHaveLength(DAILY_NOTICE_MAX + 1);
    expect((await bubbles(userId)).at(-1)).toBe(BUNDLING_TEXT);
    expect(sent).toHaveLength(DAILY_NOTICE_MAX);
    await sweep();
    expect(sent).toHaveLength(DAILY_NOTICE_MAX);

    clock = seoul('11:00:00');
    await Promise.all([sweep(), sweep()]);
    const bundle = (await bubbles(userId)).slice(DAILY_NOTICE_MAX + 1);
    expect(bundle).toHaveLength(1);
    expect(bundle[0]!.split('\n')).toEqual(['자동화 알림 12건', ...Array<string>(10).fill(expect.stringMatching(/^메일 /) as unknown as string)]);
    expect(sent).toHaveLength(DAILY_NOTICE_MAX + 1);

    await signal(userId, id, 100);
    clock = seoul('12:00:00');
    await sweep();
    expect((await bubbles(userId)).at(-1)).toBe('자동화 알림 1건\n메일 100');
    expect(sent).toHaveLength(DAILY_NOTICE_MAX + 1);
    expect(await e.t.db.select().from(automationEvents).where(and(eq(automationEvents.automationId, id), eq(automationEvents.status, 'held')))).toEqual([]);
  });

  it('정한 시각의 알림은 20번을 넘어도 묶지 않는다', async () => {
    clock = seoul('10:00:00');
    const userId = await user();
    const id = await automation(userId, BEFORE);
    for (let n = 1; n <= DAILY_NOTICE_MAX + 1; n++) await signal(userId, id, n);
    expect(sent).toHaveLength(DAILY_NOTICE_MAX + 1);
  });

  it('08:00~08:10 에 갈 브리핑이 있으면 기다리고, 08:10 까지 못 가면 모음 알림을 보낸다', async () => {
    const userId = await user();
    await notice(userId, await automation(userId));
    const [s] = await e.t.db.insert(schedules).values({ userId, kind: 'briefing', madeBy: 'user', title: '브리핑', instruction: '', rule: { every: 'daily', time: '08:00' } }).returning({ id: schedules.id });
    await e.t.db.insert(scheduleRuns).values({ scheduleId: s!.id, slot: clock, status: 'running', deliverAt: seoul('08:00:00') });
    clock = seoul('08:05:00');
    await sweep();
    expect(sent).toEqual([]);
    clock = seoul('08:10:00');
    await sweep();
    expect(sent).toMatchObject([{ title: '조용한 시간에 모은 알려 드릴 일이 1건 있어요' }]);
    expect(await e.t.db.transaction((tx) => takeHeld(tx, userId))).toMatchObject({ count: 0 });
  });
});

describe('관문을 돌아가는 길이 없다', () => {
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const sources = ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(root, top)).flatMap((name) => {
      const src = join(root, top, name, 'src');
      try {
        return readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => join(src, f));
      } catch {
        return [];
      }
    }),
  );
  const having = (re: RegExp) => sources.filter((f) => re.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f)).sort();

  it('FCM 발송·앱 소켓 push·발송기 만들기는 push.ts 에만 있다', () => {
    expect(having(/messages:send|type: 'push'|new (FcmPush|SocketPush)\b/)).toEqual(['packages/core/src/notify/push.ts']);
  });
});
