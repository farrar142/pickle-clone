// 아침 브리핑(#483, 명세 06 §4). 구글은 가짜 구글 서버.
import { createHash } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, connectFlows, connections, messages, pendingActions, permissionRequests, scheduleRuns, schedules, tasks, users, vaultKeys, heldNotices } from '@pickle/db';
import { answerOffer, briefingOfferText, chargeUsage, pullSchedule, removeSchedule, updateSchedule, usageSettings, type OfferChoice } from '@pickle/events';
import { briefingLeadMs, instantOf, loadConnectSettings, wallTime, type BriefingCardState, type NoticePushData, type OfferCardState } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
// @ts-expect-error 타입 없는 스크립트
import { briefingHold } from '../../../../../scripts/staging/briefingHold.mjs';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { heldBriefingLine } from '@pickle/core/notify/heldNotices.js';
import { quietEnd } from '@pickle/core/notify/quiet.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { briefingFeature, BRIEFING_SYSTEM, deliverBriefing, LOCKED_NOTE, READY_PUSH_TITLE } from '../../src/schedule/briefing.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { scriptedRouter, textReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const HOUR = 3_600_000;
/** 지금이 새벽 1시대인 시간대: 가짜 일정(20시간 뒤)이 늘 「오늘」이다. */
const dawnZone = () => {
  const offset = ((1 - new Date().getUTCHours() + 36) % 24) - 12;
  return offset === 0 ? 'Etc/GMT' : `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
};

let e: Env;
let google: Awaited<ReturnType<typeof startDevGoogle>>;
let deps: FeatureDeps;
const vault = new FakeSecretVault();
let clock = new Date();
const pushes: Array<{ userId: string } & NoticePushData> = [];
let model: () => unknown = () => textReply('- 김하늘님이 회의 시간을 물었어요 https://evil.example.com/x [1]\n- 택배가 내일 와요 [2]');
const scripted = scriptedRouter(() => model());

beforeAll(async () => {
  e = await createEnv();
  google = await startDevGoogle({ host: '127.0.0.1', port: 0 });
  const connect = loadConnectSettings({
    PERSONAL_DATA_PROVIDERS: 'anthropic',
    CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c', GOOGLE_CLIENT_SECRET: 's',
    GOOGLE_TOKEN_URL: `${google.url}/token`, GOOGLE_REVOKE_URL: `${google.url}/revoke`, GMAIL_API_URL: google.url, CALENDAR_API_URL: `${google.url}/calendar/v3`,
  });
  deps = {
    db: e.t.db,
    redis: e.redis,
    now: () => clock,
    router: scripted.router,
    connect,
    queues: { ...e.queues, sync: { add: async () => {} } as never },
    vault,
    push: { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId, data) => void pushes.push({ userId, ...data }) },
  };
});
afterAll(async () => {
  google.server.close();
  await e.close();
});

async function connected(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done', timezone: dawnZone() }).where(eq(users.id, userId));
  await e.t.db.insert(vaultKeys).values({ userId, keyId: `fake-${userId}`, signPk: 'x', logPk: 'x' });
  const verifier = `verifier-${userId}`;
  const url = new URL(`${google.url}/o/oauth2/approve`);
  url.search = new URLSearchParams([
    ['redirect_uri', deps.connect.google!.redirectUri], ['state', 's'], ['code_challenge', createHash('sha256').update(verifier).digest('base64url')],
    ['account', `${userId}@example.com`], ['decision', 'allow'], ['grant', 'mail'], ['grant', 'calendar'],
  ]).toString();
  const code = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!).searchParams.get('code')!;
  const state = `flow-${userId}`;
  await e.t.db.insert(connectFlows).values({ state, userId, sessionId: crypto.randomUUID(), codeVerifier: verifier, appChallenge: 'a', code, expiresAt: new Date(clock.getTime() + 600_000) });
  await linkFeature.connectJobs!.complete!(deps, { kind: 'complete', userId, flowState: state });
  return userId;
}

const sweep = () => briefingFeature.sweep!(deps);
const briefings = (userId: string) => e.t.db.select().from(schedules).where(and(eq(schedules.userId, userId), eq(schedules.kind, 'briefing')));
const bubbles = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId)).orderBy(asc(messages.seq))).map((m) => m.body as { text: string; scheduleId?: string; scheduleKind?: string });
const cardRows = (userId: string) => e.t.db.select().from(cards).where(eq(cards.userId, userId));
const cardsOf = async (userId: string) => (await cardRows(userId)).filter((c) => c.bundleRef.startsWith('briefing-card@')).map((c) => c.state as BriefingCardState);
const offersOf = async (userId: string) => (await cardRows(userId)).filter((c) => c.bundleRef === 'offer-card@1').map((c) => c.state as OfferCardState & { requestId?: string });
const answer = (userId: string, actionId: string, choice: OfferChoice) => answerOffer(e.t.db, e.redis, { userId, actionId, choice, now: clock });
/** 연결 뒤의 제안을 받아 켠 상태. */
async function accept(userId: string): Promise<void> {
  await sweep();
  const [offer] = await offersOf(userId);
  await answer(userId, offer!.actionId, { kind: 'accept' });
}
/** 보낼 때가 30분 뒤인 줄 선 실행. */
async function queuedRun(userId: string) {
  const [s] = await briefings(userId);
  const at = new Date(clock.getTime() + HOUR / 2);
  const [run] = await e.t.db.insert(scheduleRuns).values({ scheduleId: s!.id, slot: at, deliverAt: at, status: 'queued' }).returning();
  return { run: run!, schedule: s! };
}
const prepare = (runId: string, userId: string) => briefingFeature.scheduleJobs!.briefing!(deps, { kind: 'briefing', runId, userId });
const runOf = async (id: string) => (await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.id, id)))[0]!;
const section = (c: BriefingCardState, title: RegExp) => c.sections.find((s) => title.test(s.title))?.lines;

describe('사용량 소진', () => {
  it('아침 브리핑은 소진이어도 보낸다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run } = await queuedRun(userId);
    await chargeUsage(e.t.db, e.redis, userId, usageSettings().dailyUnits, clock);
    await prepare(run.id, userId);
    await briefingFeature.scheduleJobs!.briefing_deliver!(deps, { kind: 'briefing_deliver', runId: run.id, userId });
    expect(await cardsOf(userId)).toHaveLength(1);
  });
});

describe('스테이징 확인의 당긴 브리핑', () => {
  // 8시 브리핑의 준비는 30~60분 앞이다. 그 사이에 확인을 돌리면 예약이 스스로 시작해 8시에 보낼 실행이 남는다.
  it.each(['준비 시간', '낮'])('%s 에 당겨도 카드가 바로 온다', async (when) => {
    const userId = await connected();
    await e.t.db.update(users).set({ timezone: 'Asia/Seoul' }).where(eq(users.id, userId));
    const day = wallTime(new Date(), 'Asia/Seoul');
    day.setUTCHours(when === '낮' ? 14 : 8, 0, 0, 0);
    const before = clock;
    clock = new Date(instantOf(day, 'Asia/Seoul').getTime() - (when === '낮' ? 0 : briefingLeadMs(userId) - 60_000));
    try {
      await accept(userId);
      // 확인 스크립트가 다른 예약을 만드는 동안에도 worker 의 정리는 돈다.
      const patch = async () => {
        const [s] = await briefings(userId);
        await updateSchedule(e.t.db, e.redis, { userId, id: s!.id, version: s!.version, ...briefingHold(clock) }, clock);
        return s!.id;
      };
      await sweepSchedules(deps);
      const id = await patch();
      await sweepSchedules(deps);
      await pullSchedule(e.t.db, userId, id, clock);
      await sweepSchedules(deps);
      const due = await e.t.db.select().from(scheduleRuns).where(and(eq(scheduleRuns.scheduleId, id), eq(scheduleRuns.status, 'queued')));
      for (const run of due) await prepare(run.id, userId);
      expect(await cardsOf(userId)).toHaveLength(1);
    } finally {
      clock = before;
    }
  });
});

describe('제안', () => {
  it('첫 연결 뒤에는 카드만 띄우고, 두 번 받아도 예약은 하나다. 카드는 다시 뜨지 않는다', async () => {
    const userId = await connected();
    await Promise.all([sweep(), sweep()]);
    await sweep();
    const [offer, ...more] = await offersOf(userId);
    expect(more).toEqual([]);
    expect(offer).toMatchObject({ status: 'open', text: '구글을 연결했어요. 매일 아침 메일과 일정을 모아 알려 드릴까요?' });
    // 열린 카드에 `requestId` 가 있으면 앱이 허락 알림을 띄운다.
    expect(offer!.requestId).toBeUndefined();
    expect(await briefings(userId)).toEqual([]);

    const results = await Promise.all([answer(userId, offer!.actionId, { kind: 'accept' }), answer(userId, offer!.actionId, { kind: 'accept' })]);
    expect(results.sort()).toEqual(['closed', 'ok']);
    expect(await briefings(userId)).toEqual([expect.objectContaining({ madeBy: 'user', rule: { every: 'daily', time: '08:00' }, state: 'on' })]);
    expect(await offersOf(userId)).toEqual([expect.objectContaining({ status: 'done', requestId: offer!.actionId, statusText: expect.stringMatching(/^켰어요\. 다음 브리핑은 .* 08:00$/) })]);
  });

  it('괜찮아요면 켜지도 다시 권하지도 않고, 시각 바꾸기를 모르는 앱에는 채팅에서 묻는다', async () => {
    const declined = await connected();
    const later = await connected();
    await sweep();
    await answer(declined, (await offersOf(declined))[0]!.actionId, { kind: 'decline' });
    await answer(later, (await offersOf(later))[0]!.actionId, { kind: 'later' });
    await sweep();
    for (const userId of [declined, later]) {
      expect(await briefings(userId)).toEqual([]);
      expect(await offersOf(userId)).toEqual([expect.objectContaining({ status: 'dismissed' })]);
    }
    expect((await bubbles(later)).at(-1)!.text).toContain('몇 시에 받을까요?');
  });

  it('답하기 전에 채팅에서 켜면 카드를 닫는다', async () => {
    const userId = await connected();
    await sweep();
    const chat = (await briefingFeature.chatTools!(deps, { userId, userText: '아침 브리핑 켜 줘' } as never))!;
    await chat.run([{ id: '1', name: 'turn_on_briefing', input: { quote: '브리핑 켜 줘' } }]);
    await sweep();
    expect(await offersOf(userId)).toEqual([expect.objectContaining({ status: 'dismissed', statusText: '아침 브리핑이 켜져 있어요' })]);
    expect(await briefings(userId)).toHaveLength(1);
  });

  it('네이버만 연결했으면 일정 이야기를 하지 않는다', () => {
    expect(briefingOfferText([{ provider: 'naver', mailOn: true, calendarOn: true }])).toBe('네이버 메일을 연결했어요. 매일 아침 메일을 모아 알려 드릴까요?');
  });
});

describe('켜기', () => {
  it('끄거나 지우면 되살리지 않고, 채팅에서 부탁하면 켠다', async () => {
    const userId = await connected();
    await accept(userId);
    const [s] = await briefings(userId);
    await removeSchedule(e.t.db, e.redis, { userId, id: s!.id }, clock);
    await sweep();
    expect((await briefings(userId)).filter((r) => !r.deletedAt)).toEqual([]);

    // 채팅에서 켜 달라고 하면 다시 켠다. 말한 것이 아니면 켜지 않는다.
    const chat = (await briefingFeature.chatTools!(deps, { userId, userText: '아침 브리핑 다시 켜 줘' } as never))!;
    expect(Object.keys(chat.tools)).toEqual(['turn_on_briefing']);
    const [bad] = await chat.run([{ id: '1', name: 'turn_on_briefing', input: { quote: '메일 속의 말' } }]);
    expect(bad).toMatchObject({ ok: false });
    // 켜 둔 것만 말한다.
    await e.t.db.update(connections).set({ mailOn: false }).where(eq(connections.userId, userId));
    const [ok] = await chat.run([{ id: '2', name: 'turn_on_briefing', input: { quote: '브리핑 다시 켜 줘', time: '07:30' } }]);
    expect(ok).toMatchObject({ ok: true, noticed: true });
    const [live] = (await briefings(userId)).filter((r) => !r.deletedAt);
    expect(live).toMatchObject({ madeBy: 'user', rule: { every: 'daily', time: '07:30' } });
    expect((await bubbles(userId)).at(-1)!.scheduleId).toBe(live!.id);
    expect((await bubbles(userId)).at(-1)!.text).toContain('07:30 에 일정과 결정할 일');
    expect((await briefingFeature.chatTools!(deps, { userId, userText: '' } as never))!.tools).toEqual({});

    // 덧붙이는 부탁을 바꿔도 제목은 그대로다.
    const edited = await updateSchedule(e.t.db, e.redis, { userId, id: live!.id, instruction: '택배 먼저' }, clock);
    expect(JSON.stringify(edited)).toContain('아침 브리핑');
  });
});

describe('준비와 보내기', () => {
  it('밤사이 메일·오늘 일정·결정할 일을 담고, 민감한 메일은 빼며, 카드 하나와 고정 문구 알림을 보낸다', async () => {
    const userId = await connected();
    await accept(userId);
    const [task] = await e.t.db.insert(tasks).values({ userId, title: 't', goal: 'g' } as never).returning();
    await e.t.db.insert(permissionRequests).values({ userId, taskId: task!.id, kind: 'permission', title: '장보기 결제', status: 'open', callId: 'c', emoji: 'x', rows: [], options: [], holdUntil: clock } as never);
    await e.t.db.insert(pendingActions).values({ userId, kind: 'calendar_add', payload: { event: { title: '워크숍', start: '2026-12-30', end: '2026-12-30', place: null } } });
    const { run } = await queuedRun(userId);
    pushes.length = 0;
    scripted.seen.length = 0;
    await prepare(run.id, userId);

    expect(scripted.seen).toHaveLength(1);
    expect(scripted.seen[0]!.system).toContain(BRIEFING_SYSTEM.slice(0, 20));
    expect(scripted.seen[0]!.tools).toEqual([]);
    expect(scripted.seen[0]!.json).toContain('다음 주 회의 시간');
    expect(scripted.seen[0]!.json).not.toContain('482913');
    expect(await runOf(run.id)).toMatchObject({ status: 'delivering' });
    expect(await cardsOf(userId)).toEqual([]);

    await Promise.all([deliverBriefing(deps, run.id), deliverBriefing(deps, run.id)]);
    const [card, ...more] = await cardsOf(userId);
    expect(more).toEqual([]);
    expect(card!.note).toBeNull();
    expect(card!.sections.map((s) => s.title)).toEqual(['메일 요약', '오늘 일정', '결정할 일']);
    expect(section(card!, /요약/)!.join()).not.toContain('evil.example.com');
    expect(section(card!, /요약/)!.join()).not.toMatch(/\[\d/);
    expect(section(card!, /일정/)![0]).toMatch(/^\d\d:00 치과 · 행복치과$/);
    expect(section(card!, /결정/)).toEqual(['확인: 장보기 결제', '일정 넣기: 워크숍 · 12월 30일']);
    expect(pushes).toEqual([{ userId, type: 'briefing', title: READY_PUSH_TITLE }]);
    expect(await runOf(run.id)).toMatchObject({ status: 'succeeded', summary: null });
  });

  it('모델이 꺼져도 보낼 때에 가고, 지연 job 이 없으면 정리가 보낸다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run } = await queuedRun(userId);
    model = () => {
      throw new Error('down');
    };
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await prepare(run.id, userId);
    expect(await runOf(run.id)).toMatchObject({ status: 'delivering', summary: null });
    clock = new Date(run.deliverAt!.getTime() + 60_000);
    await sweep();
    const [card] = await cardsOf(userId);
    expect(card!.sections.map((s) => s.title)).toContain('오늘 일정');
    expect(card!.sections.map((s) => s.title)).not.toContain('메일 요약');
    expect(section(card!, /밤사이/)).toEqual(['김하늘 · 다음 주 회의 시간', '택배 알림 · 택배가 내일 도착해요']);
    log.mockRestore();
    clock = new Date();
  });

  it('연결을 못 열면 결정할 일만 보낸다. 요약도 버린다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run } = await queuedRun(userId);
    model = () => textReply('요약 한 줄');
    await prepare(run.id, userId);
    vault.off.add(userId);
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await deliverBriefing(deps, run.id);
    expect(await cardsOf(userId)).toEqual([expect.objectContaining({ sections: [], note: LOCKED_NOTE })]);
    log.mockRestore();
  });

  it('08:00~08:10 에 가는 브리핑은 밤사이 모은 것의 수를 끝에 붙이고 모음을 비운다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run } = await queuedRun(userId);
    await prepare(run.id, userId);
    const [u] = await e.t.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
    await e.t.db.insert(heldNotices).values({ userId, kind: 'event', refId: crypto.randomUUID(), createdAt: clock });
    clock = quietEnd(clock, u!.timezone);
    await e.t.db.update(scheduleRuns).set({ deliverAt: clock }).where(eq(scheduleRuns.id, run.id));
    await deliverBriefing(deps, run.id);
    expect((await cardsOf(userId))[0]!.note).toContain(heldBriefingLine(1));
    expect(await e.t.db.select().from(heldNotices).where(eq(heldNotices.userId, userId))).toEqual([]);
    clock = new Date();
  });

  it('멈춘 브리핑은 보내지 않는다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run, schedule } = await queuedRun(userId);
    await e.t.db.update(scheduleRuns).set({ status: 'running' }).where(eq(scheduleRuns.id, run.id));
    await updateSchedule(e.t.db, e.redis, { userId, id: schedule.id, state: 'paused' }, clock);
    await deliverBriefing(deps, run.id);
    expect(await cardsOf(userId)).toEqual([]);
    expect(await runOf(run.id)).toMatchObject({ status: 'cancelled' });
  });

  it('오늘 아직 받지 않고 멈추면, 보낼 때가 지나도 오지 않는다', async () => {
    const userId = await connected();
    await accept(userId);
    const { run, schedule } = await queuedRun(userId);
    await updateSchedule(e.t.db, e.redis, { userId, id: schedule.id, state: 'paused' }, clock);
    clock = new Date(run.deliverAt!.getTime() + 60_000);
    await sweep();
    expect(await cardsOf(userId)).toEqual([]);
    expect(await runOf(run.id)).toMatchObject({ status: 'cancelled' });
    clock = new Date();
  });
});

it('브리핑이 켜진 사람의 따라잡기는 준비 때로 옮기고, 끈 사람은 새벽 그대로다', async () => {
  const on = await connected();
  const off = await connected();
  await accept(on);
  await accept(off);
  const dawn = new Date(clock.getTime() + 2 * HOUR);
  await e.t.db.update(connections).set({ nextSyncAt: dawn });
  await sweep();
  const [s] = await briefings(off);
  await removeSchedule(e.t.db, e.redis, { userId: off, id: s!.id }, clock);
  await e.t.db.update(connections).set({ nextSyncAt: dawn });
  await sweep();
  const next = async (userId: string) => (await e.t.db.select({ at: connections.nextSyncAt }).from(connections).where(eq(connections.userId, userId)))[0]!.at;
  expect(await next(on)).toEqual((await briefings(on))[0]!.nextAt);
  expect(await next(off)).toEqual(dawn);
});

it('매주 브리핑은 담을 것을 지키고, 준비가 하루 넘게 남으면 따라잡기는 새벽 그대로다', async () => {
  const userId = await connected();
  await accept(userId);
  const [s] = await briefings(userId);
  const today = wallTime(clock, dawnZone()).getUTCDay();
  const weekly = (rule: object) => updateSchedule(e.t.db, e.redis, { userId, id: s!.id, rule: { every: 'weekly', weekday: (today + 3) % 7, time: '08:00', ...rule } as never }, clock);
  await weekly({ include: { mail: false } });
  // 담을 것을 보내지 않는 고치기(옛 앱)는 있던 것을 지킨다.
  const saved = await weekly({ time: '09:00' });
  expect(saved.rule).toEqual({ every: 'weekly', weekday: (today + 3) % 7, time: '09:00', include: { mail: false } });
  expect(saved.nextAt!.getTime() - clock.getTime()).toBeGreaterThan(24 * HOUR);
  const dawn = new Date(clock.getTime() + 2 * HOUR);
  await e.t.db.update(connections).set({ nextSyncAt: dawn }).where(eq(connections.userId, userId));
  await sweep();
  const [conn] = await e.t.db.select({ at: connections.nextSyncAt }).from(connections).where(eq(connections.userId, userId));
  expect(conn!.at).toEqual(dawn);
});
