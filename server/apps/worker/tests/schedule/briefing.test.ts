// 아침 브리핑(#483, 명세 06 §4). 구글은 가짜 구글 서버.
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, connectFlows, connections, messages, pendingActions, permissionRequests, scheduleRuns, schedules, tasks, users, vaultKeys, heldNotices, devices, phoneDataDevices, sessions, userLocations } from '@pickle/db';
import { answerOffer, changeAutonomyTx, chargeUsage, createSchedule, insertCard, pullSchedule, removeSchedule, toWireRun, updateSchedule, type OfferChoice } from '@pickle/events';
import { BRIEFING_JITTER_MS, briefingJitterMs, briefingLeadMs, instantOf, loadConnectSettings, wallTime, type BriefingCardState, type NoticePushData, type OfferCardState, loadUsageSettings } from '@pickle/protocol';
import { FakeSecretVault } from '@pickle/vault/testing';
// @ts-expect-error 타입 없는 스크립트
import { briefingHold } from '../../../../../scripts/staging/briefingHold.mjs';
import { startDevGoogle } from '../../../api/src/dev/devGoogle/index.js';
import { stubWeather } from '@pickle/core/travel/services.js';
import { heldBriefingLine } from '@pickle/core/notify/heldNotices.js';
import { quietEnd } from '@pickle/core/notify/quiet.js';
import { linkFeature } from '@pickle/core/automation/link.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { briefingFeature, createBriefingFeature, BRIEFING_SYSTEM, CONNECT_NOTE, deliverBriefing, EMPTY_NOTE, LOCKED_NOTE, READY_PUSH_TITLE } from '../../src/schedule/briefing.js';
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
    await sweep();
    const { run } = await queuedRun(userId);
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, clock);
    await prepare(run.id, userId);
    await briefingFeature.scheduleJobs!.briefing_deliver!(deps, { kind: 'briefing_deliver', runId: run.id, userId });
    expect(await cardsOf(userId)).toHaveLength(1);
  });
});

describe('정지된 계정', () => {
  it('아침 브리핑을 준비하지도 보내지도 않는다', async () => {
    const userId = await connected();
    await sweep();
    const { run } = await queuedRun(userId);
    await e.t.db.update(users).set({ suspendedAt: clock }).where(eq(users.id, userId));
    await prepare(run.id, userId);
    await briefingFeature.scheduleJobs!.briefing_deliver!(deps, { kind: 'briefing_deliver', runId: run.id, userId });
    expect(await cardsOf(userId)).toEqual([]);
    expect((await runOf(run.id)).status).toBe('queued');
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
      await sweep();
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

/** 제안 카드를 띄우던 때의 행을 만든다. */
async function oldOffer(userId: string): Promise<string> {
  await e.t.db.update(users).set({ briefingState: 'offered' }).where(eq(users.id, userId));
  const [action] = await e.t.db.insert(pendingActions).values({ userId, kind: 'automation_offer', payload: { offer: 'briefing' } }).returning();
  const state: OfferCardState = { actionId: action!.id, version: 0, text: '매일 아침 모아 알려 드릴까요?', status: 'open', statusText: null };
  await insertCard(e.t.db, { userId, bundleRef: 'offer-card@1', state, actionId: action!.id });
  return action!.id;
}
const stateOf = async (userId: string) => (await e.t.db.select({ s: users.briefingState }).from(users).where(eq(users.id, userId)))[0]!.s;
/** 가입 직후처럼 연결이 없는 사용자. */
async function unconnectedUser(state: 'due' | null = null): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done', briefingState: state, timezone: 'Asia/Seoul' }).where(eq(users.id, userId));
  return userId;
}
const seoul = (at: Date) => wallTime(at, 'Asia/Seoul').toISOString().slice(0, 16);
/** 브리핑의 `next_at` 은 준비를 시작하는 때다. */
const sendsAt = async (userId: string) => {
  const [s] = await briefings(userId);
  return new Date(s!.nextAt!.getTime() + briefingLeadMs(userId));
};

describe('처음부터 켜기', () => {
  it('가입을 마친 새 사용자는 연결이 없어도 다음 날 08:54 부터이고, 채팅에 알리지 않는다', async () => {
    const userId = await unconnectedUser();
    await e.t.db.update(users).set({ onboardingStep: 'autonomy' }).where(eq(users.id, userId));
    await e.t.db.transaction((tx) => changeAutonomyTx(tx, userId, 'ask_when_needed'));
    expect(await stateOf(userId)).toBe('due');
    const before = clock;
    clock = new Date('2026-12-30T07:00:00+09:00');
    try {
      await sweep();
    } finally {
      clock = before;
    }
    expect(await briefings(userId)).toEqual([expect.objectContaining({ rule: { every: 'daily', time: '08:54' }, state: 'on' })]);
    expect(seoul(await sendsAt(userId))).toBe('2026-12-31T08:54');
    expect(await bubbles(userId)).toEqual([]);
  });

  it('있던 사용자는 처음 오는 08:54 부터이고 한 번 알린다. 두 번, 함께 돌아도 하나다', async () => {
    const empty = await unconnectedUser();
    const offered = await unconnectedUser();
    const actionId = await oldOffer(offered);
    const before = clock;
    clock = new Date('2026-12-30T07:00:00+09:00');
    try {
      await Promise.all([sweep(), sweep()]);
      await sweep();
    } finally {
      clock = before;
    }
    for (const userId of [empty, offered]) {
      expect((await briefings(userId)).length).toBe(1);
      expect(seoul(await sendsAt(userId))).toBe('2026-12-30T08:54');
      expect((await bubbles(userId)).filter((b) => b.text?.startsWith('아침 브리핑을 켰어요'))).toEqual([expect.objectContaining({ scheduleKind: 'briefing' })]);
      expect(await stateOf(userId)).toBe('created');
    }
    expect(await offersOf(offered)).toEqual([expect.objectContaining({ status: 'dismissed', requestId: actionId })]);
  });

  it.each(['en', 'ja'] as const)('연결한 사용자의 켜짐 알림에 한국어가 남지 않는다(%s)', async (locale) => {
    const userId = await connected();
    await e.t.db.update(users).set({ locale }).where(eq(users.id, userId));
    await sweep();
    const [notice] = (await bubbles(userId)).filter((b) => b.scheduleKind === 'briefing');
    expect(notice!.text).not.toMatch(/[가-힣]/);
  });

  it('정리가 고른 뒤에 상태가 바뀐 사람은 그 정리에서 만들지 않고, 다음 정리가 지금 상태대로 만든다', async () => {
    const pair = [await unconnectedUser('due'), await unconnectedUser('due')];
    // 앞사람의 브리핑을 만든 직후, 아직 차례가 오지 않은 사람이 「있던 사용자」로 바뀐다(스테이징 확인의 브리핑 잊기).
    let changed: string[] | null = null;
    const redis = new Proxy(deps.redis, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        if (key !== 'publish') return value.bind(target);
        return async (...args: unknown[]) => {
          changed ??= (await e.t.db.update(users).set({ briefingState: null }).where(and(eq(users.briefingState, 'due'), inArray(users.id, pair))).returning({ id: users.id })).map((u) => u.id);
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    await briefingFeature.sweep!({ ...deps, redis });
    expect(changed).toHaveLength(1);
    const [late] = changed!;
    expect(await briefings(late!)).toEqual([]);
    expect(await stateOf(late!)).toBeNull();
    await sweep();
    expect((await briefings(late!)).length).toBe(1);
    expect((await bubbles(late!)).filter((b) => b.scheduleKind === 'briefing')).toHaveLength(1);
  });

  it('거절했거나 끈 사람, 가입을 마치지 않은 사람은 그대로다', async () => {
    const declined = await unconnectedUser();
    // 거절을 `offered` 로 남겨 둔 옛 행.
    await answer(declined, await oldOffer(declined), { kind: 'decline' });
    expect(await stateOf(declined)).toBe('removed');
    await e.t.db.update(users).set({ briefingState: 'offered' }).where(eq(users.id, declined));
    const removed = await unconnectedUser();
    await e.t.db.update(users).set({ briefingState: 'removed' }).where(eq(users.id, removed));
    const created = await unconnectedUser();
    await e.t.db.update(users).set({ briefingState: 'created' }).where(eq(users.id, created));
    const joining = await newSettingUser(e);
    await sweep();
    for (const userId of [declined, removed, created, joining]) {
      expect(await briefings(userId)).toEqual([]);
      expect((await bubbles(userId)).filter((b) => b.text?.startsWith('아침 브리핑'))).toEqual([]);
    }
    expect(await stateOf(declined)).toBe('removed');
    expect(await stateOf(joining)).toBeNull();
  });

  it('연결이 없어도 결정할 일과 오늘의 예약한 작업을 담고, 담을 것이 없어도 보낸다. 한도를 다 써도 온다', async () => {
    const full = await unconnectedUser();
    const none = await unconnectedUser();
    const before = clock;
    clock = new Date('2026-12-30T07:00:00+09:00');
    try {
      await sweep();
      await createSchedule(e.t.db, e.redis, { userId: full, kind: 'task', madeBy: 'user', title: '장보기', instruction: '장보기', rule: { every: 'daily', time: '09:00' } }, clock);
      await chargeUsage(e.t.db, e.redis, full, loadUsageSettings(process.env).dailyUnits, clock);
      clock = new Date('2026-12-30T08:24:00+09:00');
      await sweepSchedules(deps);
      scripted.seen.length = 0;
      for (const userId of [full, none]) {
        const [s] = await briefings(userId);
        const [run] = await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s!.id));
        expect(run!.status).toBe('queued');
        await prepare(run!.id, userId);
        clock = run!.deliverAt!;
        await deliverBriefing(deps, run!.id);
      }
      expect(scripted.seen).toEqual([]);
    } finally {
      clock = before;
    }
    expect(await cardsOf(full)).toEqual([expect.objectContaining({ sections: [{ title: '오늘의 예약한 작업', lines: ['09:00 장보기'] }], note: CONNECT_NOTE })]);
    expect(await cardsOf(none)).toEqual([expect.objectContaining({ sections: [], note: `${EMPTY_NOTE}\n${CONNECT_NOTE}` })]);
  });

  it('채팅에서 켜면 남은 제안 카드를 닫는다', async () => {
    const userId = await connected();
    await oldOffer(userId);
    const chat = (await briefingFeature.chatTools!(deps, { userId, userText: '아침 브리핑 켜 줘' } as never))!;
    await chat.run([{ id: '1', name: 'turn_on_briefing', input: { quote: '브리핑 켜 줘' } }]);
    await sweep();
    expect(await offersOf(userId)).toEqual([expect.objectContaining({ status: 'dismissed', statusText: '아침 브리핑이 켜져 있어요' })]);
    expect(await briefings(userId)).toHaveLength(1);
  });
});

describe('켜기', () => {
  it('끄거나 지우면 되살리지 않고, 채팅에서 부탁하면 켠다', async () => {
    const userId = await connected();
    await sweep();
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
    await sweep();
    const [task] = await e.t.db.insert(tasks).values({ userId, title: 't', goal: 'g' } as never).returning();
    await e.t.db.insert(permissionRequests).values({ userId, taskId: task!.id, kind: 'permission', title: '장보기 결제', status: 'open', callId: 'c', emoji: 'x', rows: [], options: [], holdUntil: clock } as never);
    await e.t.db.insert(pendingActions).values({ userId, kind: 'calendar_add', payload: { event: { title: '워크숍', start: '2026-12-30', end: '2026-12-30', place: null } } });
    const { run } = await queuedRun(userId);
    // 연결한 사람의 브리핑에는 예약한 작업이 없다.
    await createSchedule(e.t.db, e.redis, { userId, kind: 'task', madeBy: 'user', title: '장보기', instruction: '장보기', rule: { every: 'daily', time: '23:59' } }, clock);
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
    await sweep();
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
    await sweep();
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
    await sweep();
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
    await sweep();
    const { run, schedule } = await queuedRun(userId);
    await e.t.db.update(scheduleRuns).set({ status: 'running' }).where(eq(scheduleRuns.id, run.id));
    await updateSchedule(e.t.db, e.redis, { userId, id: schedule.id, state: 'paused' }, clock);
    await deliverBriefing(deps, run.id);
    expect(await cardsOf(userId)).toEqual([]);
    expect(await runOf(run.id)).toMatchObject({ status: 'cancelled' });
  });

  it('오늘 아직 받지 않고 멈추면, 보낼 때가 지나도 오지 않는다', async () => {
    const userId = await connected();
    await sweep();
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
  await sweep();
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
  await sweep();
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

describe('날씨와 제안', () => {
  const located = async (userId: string) => {
    const deviceId = crypto.randomUUID();
    await e.t.db.insert(devices).values({ id: deviceId, userId });
    await e.t.db.insert(sessions).values({ userId, deviceId, refreshHash: deviceId, expiresAt: new Date(Date.now() + 86_400_000) });
    await e.t.db.insert(phoneDataDevices).values({ deviceId, userId, kind: 'location' });
    await e.t.db.insert(userLocations).values({ userId, deviceId, lat: 37.5, lng: 127, at: clock });
  };
  const deliver = async (userId: string, weather = createBriefingFeature(stubWeather())) => {
    const { run } = await queuedRun(userId);
    await weather.scheduleJobs!.briefing_deliver!(deps, { kind: 'briefing_deliver', runId: run.id, userId });
    return (await cardsOf(userId))[0]!;
  };

  it('위치를 알면 오늘 하늘과 최저·최고 한 줄이 맨 앞에 실리고, 모르거나 조회가 실패하거나 끄면 뺀다', async () => {
    const [known, unknown, failing, off] = [await connected(), await connected(), await connected(), await connected()];
    await sweep();
    for (const id of [known, failing, off]) await located(id);
    const card = await deliver(known);
    expect(card.sections[0]).toEqual({ title: '날씨', lines: ['맑음 · 최저 15°C 최고 24°C · 출처: 시험용'] });
    // 실제 모듈의 줄에는 표시가 없다.
    const real = await connected();
    await sweep();
    await located(real);
    const google = createBriefingFeature({ ...stubWeather(), source: 'Google' });
    expect(section(await deliver(real, google), /날씨/)).toEqual(['맑음 · 최저 15°C 최고 24°C']);
    // 영어 사용자의 줄은 하늘 상태와 표시까지 영어다.
    const english = await connected();
    await e.t.db.update(users).set({ locale: 'en' }).where(eq(users.id, english));
    await sweep();
    await located(english);
    expect((await deliver(english)).sections[0]!.lines).toEqual(['Sunny · Low 15°C, high 24°C · Source: test']);
    expect(section(await deliver(unknown), /날씨/)).toBeUndefined();
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const broken = createBriefingFeature({ source: 'broken', read: async () => Promise.reject(new Error('down')) });
    expect(section(await deliver(failing, broken), /날씨/)).toBeUndefined();
    log.mockRestore();
    const [s] = await briefings(off);
    await updateSchedule(e.t.db, e.redis, { userId: off, id: s!.id, rule: { every: 'daily', time: '08:00', include: { weather: false } } }, clock);
    expect(section(await deliver(off), /날씨/)).toBeUndefined();
  });

  it('답하지 않은 제안과 상한을 넘긴 제안을 따로 싣고, 답한 것과 그 일정 카드는 되풀이하지 않는다', async () => {
    const userId = await connected();
    await sweep();
    const expiresAt = new Date(clock.getTime() + HOUR * 12);
    const add = async (payload: object, state: 'open' | 'dismissed' = 'open') =>
      (await e.t.db.insert(pendingActions).values({ userId, kind: 'suggestion', state, payload, expiresAt }).returning({ id: pendingActions.id }))[0]!.id;
    await add({ type: 'reply', who: '김하늘', subject: '회의', card: true });
    const held = await add({ type: 'errand', name: '택배 확인', held: true });
    await add({ type: 'errand', name: '닫은 일' }, 'dismissed');
    const waiting = await add({ type: 'event', event: { title: '저녁', start: '2026-12-30' }, card: true });
    const answered = await add({ type: 'event', event: { title: '점심', start: '2026-12-30' }, card: true });
    for (const [suggestionId, title, state] of [[waiting, '저녁', 'open'], [answered, '점심', 'dismissed']] as const)
      await e.t.db.insert(pendingActions).values({ userId, kind: 'calendar_add', state, payload: { suggestionId, event: { title, start: '2026-12-30', end: '2026-12-30', place: null } } });
    const card = await deliver(userId);
    expect(section(card, /제안/)).toEqual(['답장 제안: 「김하늘」의 「회의」', '알아볼 일: 택배 확인', '일정 제안: 저녁 · 12월 30일']);
    expect(section(card, /결정/)).toBeUndefined();
    // 실은 것은 그 브리핑에 답해 받을 수 있게 보여 준 것이 된다.
    const [row] = await e.t.db.select({ state: pendingActions.state, payload: pendingActions.payload, expiresAt: pendingActions.expiresAt }).from(pendingActions).where(eq(pendingActions.id, held));
    expect(row!.state).toBe('open');
    expect(row!.payload).toEqual({ type: 'errand', name: '택배 확인', posted: true, briefed: true });
    expect(row!.expiresAt!.getTime()).toBeGreaterThan(clock.getTime() + HOUR * 23);
  });

  it('정한 때의 앞뒤 7분 안에서 사용자·날마다 흩어 보내고, 화면의 시각은 그대로이며, 흩은 때 전에는 밀린 것이 아니다', async () => {
    const day = (n: number) => new Date(Date.UTC(2027, 0, n, 8));
    const offsets = Array.from({ length: 200 }, (_, n) => briefingJitterMs('11111111-2222', day(n)));
    expect(offsets.every((o) => Math.abs(o) <= BRIEFING_JITTER_MS)).toBe(true);
    expect(new Set(offsets).size).toBeGreaterThan(100);

    const userId = await connected();
    await sweep();
    const [s] = await briefings(userId);
    const nominal = new Date(s!.nextAt!.getTime() + briefingLeadMs(userId));
    const before = clock;
    try {
      clock = s!.nextAt!;
      await sweepSchedules(deps);
      const [run] = await e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.scheduleId, s!.id));
      expect(run!.deliverAt!.getTime() - nominal.getTime()).toBe(briefingJitterMs(userId, run!.slot));
      expect(toWireRun(run!, dawnZone()).scheduledAt).toBe(nominal.toISOString());
      clock = new Date(run!.deliverAt!.getTime() - 1_000);
      await sweep();
      expect(await cardsOf(userId)).toEqual([]);
      clock = new Date(run!.deliverAt!.getTime() + 60_000);
      await sweep();
      expect(await cardsOf(userId)).toHaveLength(1);
    } finally {
      clock = before;
    }
  });
});
