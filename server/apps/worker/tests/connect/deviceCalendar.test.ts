// 휴대폰 캘린더(명세 15 §7). 휴대폰은 `device.request` 를 듣고 답하는 가짜다.
import { asc, eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calendarDevices, cards, devices, messages, pendingActions, phonebookEntries, phonebookSyncs, users } from '@pickle/db';
import { answerDeviceRequest, disableCalendarDevice, eventChannel, postMessage } from '@pickle/events';
import { loadConnectSettings, type CalendarAddCardState, type CalendarWriteParams, type DeviceCalendarEvent } from '@pickle/protocol';
import { addEventFeature } from '../../src/connect/addEvent.js';
import { ATTENDEES_TEXT, changed, NOT_FOUND_TEXT, PICK_TEXT } from '../../src/connect/editEvent.js';
import { DEVICE_NO_ANSWER_TEXT, mergeEvents } from '../../src/connect/deviceCalendar.js';
import { lookUpFeature } from '../../src/chat/lookUp.js';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { scriptedRouter, textReply, toolReply, type Prompt } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

let e: Env;
let deps: FeatureDeps;
let features: Features;
let listener: Redis;
const clock = new Date('2026-12-23T03:00:00Z');
let next: Array<{ id: string; name: string; input: unknown }> = [];
const scripted = scriptedRouter((p: Prompt) => (p.roles.at(-1) === 'tool' ? textReply('알겠어요') : toolReply(next)));

/** 가짜 휴대폰. [answering] 이 false 면 답하지 않는다. */
let answering = true;
let events: DeviceCalendarEvent[] = [];
let writes: CalendarWriteParams[] = [];
let writeReply: { ok: boolean; result: Record<string, unknown> } = { ok: true, result: {} };

beforeAll(async () => {
  e = await createEnv();
  const connect = { ...loadConnectSettings({ PERSONAL_DATA_PROVIDERS: 'anthropic', CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test' }), deviceWaitMs: 2_000 };
  deps = { db: e.t.db, redis: e.redis, now: () => clock, router: scripted.router, connect, queues: e.queues, vault: undefined as never, push: undefined as never, phonebook: true };
  features = { list: [lookUpFeature, addEventFeature, linkFeature], deps };
  listener = e.redis.duplicate();
  listener.on('pmessage', (_p, channel: string, raw: string) => {
    const env = JSON.parse(raw) as { type: string; payload: { requestId: string; deviceId: string; kind: string; params: CalendarWriteParams } };
    if (env.type !== 'device.request' || !answering) return;
    const { requestId, deviceId, kind, params } = env.payload;
    if (kind === 'calendar.write') writes.push(params);
    // 만든 일정은 다시 읽힌다.
    if (kind === 'calendar.write' && params.op === 'create') events = [...events, { ...dentist, id: '99', title: params.values!.title, start: params.values!.start, end: params.values!.end, recurring: false }];
    const answer = kind === 'calendar.write' ? writeReply : { ok: true, result: { events, calendars: [{ id: '1', name: '내 캘린더', writable: true, primary: true }], truncated: false } };
    void answerDeviceRequest(e.t.db, e.redis, { userId: channel.split(':').at(-1)!, deviceId, requestId, ...answer, now: clock });
  });
  await listener.psubscribe(eventChannel('*'));
});
afterAll(async () => {
  listener.disconnect();
  await e.close();
});
beforeEach(() => {
  answering = true;
  events = [];
  writes = [];
  writeReply = { ok: true, result: {} };
});

async function phoneUser(): Promise<{ userId: string; deviceId: string }> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  const deviceId = crypto.randomUUID();
  await e.t.db.insert(devices).values({ id: deviceId, userId });
  await e.t.db.insert(calendarDevices).values({ deviceId, userId });
  return { userId, deviceId };
}

const dentist: DeviceCalendarEvent = { id: '11', calendarId: '1', calendar: '내 캘린더', title: '치과', start: '2026-12-24T06:00:00Z', end: '2026-12-24T07:00:00Z', allDay: false, location: null, hasAttendees: false, recurring: true, writable: true };

async function say(userId: string, name: string, input: unknown, text: string) {
  next = [{ id: crypto.randomUUID(), name, input }];
  const messageId = (await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() })).message.id;
  await createTurnRunner(scripted.router, { features })({ db: e.t.db, redis: e.redis }, userId, messageId);
}
const actions = (userId: string) => e.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
const cardsOf = async (userId: string) => (await e.t.db.select().from(cards).where(eq(cards.userId, userId))).map((c) => c.state as CalendarAddCardState);
const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => (m.body as { text?: string }).text);
/** api 의 승인과 그 뒤의 job. */
async function press(userId: string) {
  const [a] = await actions(userId);
  await e.t.db.update(pendingActions).set({ state: 'approved', version: a!.version + 1, payload: { ...(a!.payload as object), approvedAt: clock.toISOString() } }).where(eq(pendingActions.id, a!.id));
  const job = { kind: 'calendar_add' as const, userId, actionId: a!.id };
  await addEventFeature.connectJobs!.calendar_add!(deps, job);
  await addEventFeature.connectJobs!.calendar_add!(deps, job);
}
const move = { quote: '치과 4시로', query: '치과', start: '2026-12-24T16:00' };

describe('휴대폰 캘린더 고치기·지우기', () => {
  it('카드를 누르기 전에는 쓰지 않고, 누르면 그 휴대폰에 앞 값과 새 값을 한 번 시킨다', async () => {
    const { userId, deviceId } = await phoneUser();
    events = [dentist];
    await say(userId, 'change_event', move, '내일 치과 4시로 옮겨 줘');
    expect(writes).toEqual([]);
    expect((await cardsOf(userId))[0]!.rows).toEqual([
      { label: '캘린더', value: '내 캘린더' },
      { label: '제목', value: '치과' },
      { label: '시각', value: '12월 24일 (목) 15:00 ~ 16:00 → 12월 24일 (목) 16:00 ~ 17:00' },
      { label: '반복', value: '이번 한 번만', ours: true },
      { label: '주의', value: '되돌릴 수 없어요', ours: true },
    ]);
    await press(userId);
    expect(writes).toEqual([
      expect.objectContaining({
        op: 'update', eventId: '11', calendarId: '1',
        before: { title: '치과', start: dentist.start, end: dentist.end, allDay: false, location: null },
        values: { title: '치과', start: '2026-12-24T07:00:00.000Z', end: '2026-12-24T08:00:00.000Z', allDay: false, location: null, memo: null },
      }),
    ]);
    expect((await cardsOf(userId))[0]!.status).toBe('done');
    expect((await actions(userId))[0]!.payload).toMatchObject({ device: { deviceId } });
  });

  it('참석자가 있는 일정과 없는 일정은 카드를 만들지 않고, 여럿이면 일정마다 만든다', async () => {
    const { userId } = await phoneUser();
    events = [{ ...dentist, hasAttendees: true }];
    await say(userId, 'delete_event', { quote: '치과 지워', query: '치과' }, '치과 지워 줘');
    await say(userId, 'delete_event', { quote: '헬스 지워', query: '헬스' }, '헬스 지워 줘');
    expect(await actions(userId)).toEqual([]);
    expect(await bubbles(userId)).toEqual(expect.arrayContaining([ATTENDEES_TEXT, NOT_FOUND_TEXT]));
    events = [dentist, { ...dentist, id: '12', start: '2026-12-28T06:00:00Z', end: '2026-12-28T07:00:00Z' }];
    await say(userId, 'delete_event', { quote: '치과 지워', query: '치과' }, '치과 지워 줘');
    expect((await actions(userId)).map((a) => a.kind)).toEqual(['calendar_delete', 'calendar_delete']);
    expect(await bubbles(userId)).toContain(PICK_TEXT);
  });

  it('앱이 원래 값이 달라졌다고 하면 카드를 닫고, 끊으면 대기 중 카드의 값을 지운다', async () => {
    const { userId, deviceId } = await phoneUser();
    events = [dentist];
    writeReply = { ok: false, result: { reason: 'changed' } };
    await say(userId, 'change_event', move, '치과 4시로 옮겨 줘');
    await press(userId);
    expect((await cardsOf(userId))[0]).toMatchObject({ status: 'expired', statusText: '그 사이에 일정이 바뀌어 그대로 두었어요' });
    await say(userId, 'change_event', move, '치과 4시로 옮겨 줘');
    await disableCalendarDevice(e.t.db, userId, deviceId);
    expect((await actions(userId)).map((a) => a.state)).toEqual(['expired', 'expired']);
    expect((await cardsOf(userId)).filter((c) => c.rows.length === 0)).toHaveLength(1);
  });

  it('말한 것만 바꾸고 길이는 그대로 둔다. 종일은 날짜로 옮긴다', () => {
    const old = { title: '여행', start: '2026-12-24', end: '2026-12-26', place: null };
    expect(changed(old, { start: '2027-01-02' })).toEqual({ title: '여행', start: '2027-01-02', end: '2027-01-04', place: null });
    expect(changed(old, {})).toBeNull();
  });
});

describe('휴대폰 캘린더 만들기와 읽기', () => {
  const add = { quote: '휴대폰에 치과', title: '치과', start: '2026-12-24T15:00', calendar: '휴대폰' };

  it('「휴대폰에」는 휴대폰의 기본 캘린더에 바로 넣고 「되돌리기」로 지운다. 같은 일정이 있으면 만들지 않는다', async () => {
    const { userId } = await phoneUser();
    await say(userId, 'add_event', add, '휴대폰에 치과 넣어 줘');
    expect(writes[0]).toMatchObject({ op: 'create', calendarId: '1', values: { title: '치과', start: '2026-12-24T06:00:00.000Z', allDay: false } });
    await press(userId);
    expect(writes[1]).toMatchObject({ op: 'delete', eventId: '99', calendarId: '1' });
    await say(userId, 'add_event', add, '휴대폰에 치과 넣어 줘');
    expect(await actions(userId)).toHaveLength(1);
    expect(await bubbles(userId)).toContain('같은 일정이 이미 있어요');
  });

  it('휴대폰이 답하지 않으면 앱을 열어 달라고 하고 카드를 만들지 않는다', async () => {
    const { userId } = await phoneUser();
    answering = false;
    deps.connect.deviceWaitMs = 100;
    await say(userId, 'add_event', add, '휴대폰에 치과 넣어 줘');
    await say(userId, 'look_up', { kind: 'calendar' }, '이번 주 일정 뭐야');
    await lookUpFeature.readJob!(deps, { userId, messageId: (await lastSaid(userId)), args: { kind: 'calendar' } } as never);
    deps.connect.deviceWaitMs = 2_000;
    expect(await actions(userId)).toEqual([]);
    expect((await bubbles(userId)).filter((t) => t === DEVICE_NO_ANSWER_TEXT)).toHaveLength(2);
  });
});

describe('번호 연락처 연결 카드', () => {
  it('불러온 적이 없으면 띄우고, 불러온 뒤에는 띄우지 않는다', async () => {
    const { userId } = await phoneUser();
    await say(userId, 'request_connection', { service: 'phonebook' }, '연락처 연결해 줘');
    expect((await actions(userId)).map((a) => a.payload)).toEqual([{ provider: 'phonebook' }]);
    const synced = await phoneUser();
    await e.t.db.insert(phonebookSyncs).values({ userId: synced.userId, deviceId: synced.deviceId, total: 0, partial: false, endedAt: clock });
    await say(synced.userId, 'request_connection', { service: 'phonebook' }, '연락처 연결해 줘');
    expect(await actions(synced.userId)).toEqual([]);

    // 저장된 사람이 있으면 없는 사람 때문에는 띄우지 않고, 연결해 달라는 말에만 띄운다.
    const some = await phoneUser();
    await e.t.db.insert(phonebookEntries).values({ userId: some.userId, name: 'sealed', numbers: 'sealed' });
    await say(some.userId, 'request_connection', { service: 'phonebook' }, '김영희 번호 알려 줘');
    await say(some.userId, 'request_connection', { service: 'phonebook' }, '연락처에 없는 김영희한테 전화 연결해 줘');
    expect(await actions(some.userId)).toEqual([]);
    await say(some.userId, 'request_connection', { service: 'phonebook' }, '휴대폰 주소록도 연결해 줘');
    expect((await actions(some.userId)).map((a) => a.payload)).toEqual([{ provider: 'phonebook' }]);

    // 영어·일본어 부탁은 말로 거절하지 않는다.
    for (const words of ['Connect my phone contacts', 'Sync my address book so I can call 김영희', '連絡先を連携して']) {
      const other = await phoneUser();
      await e.t.db.insert(phonebookEntries).values({ userId: other.userId, name: 'sealed', numbers: 'sealed' });
      await say(other.userId, 'request_connection', { service: 'phonebook' }, words);
      expect((await actions(other.userId)).map((a) => a.payload), words).toEqual([{ provider: 'phonebook' }]);
    }
  });
});

describe('두 곳의 일정', () => {
  it('제목과 시작·끝이 같으면 하나로 친다', () => {
    const at = (title: string, h: number) => ({ id: title, title, start: new Date(Date.UTC(2026, 11, 24, h)), end: new Date(Date.UTC(2026, 11, 24, h + 1)), allDay: false, place: null });
    expect(mergeEvents([at('치과', 6)], [at('치과', 6), at('치과', 8), at('회의', 6)]).map((v) => [v.title, v.start.getUTCHours()])).toEqual([['치과', 6], ['치과', 8], ['회의', 6]]);
  });
});

async function lastSaid(userId: string): Promise<string> {
  const rows = await e.t.db.select({ id: messages.id, role: messages.role }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq));
  return rows.filter((r) => r.role === 'user').at(-1)!.id;
}
