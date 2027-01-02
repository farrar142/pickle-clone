import { chargeUsage } from '@pickle/events';
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automationEvents, automations, automationUsage, connections, heldNotices, messages, scheduleRuns, tasks, users } from '@pickle/db';
import { createAutomation, postMessage, CYCLE_LIMIT_TEXT, ON_LIMIT_TEXT, removeAutomation, updateAutomation, type NewAutomation } from '@pickle/events';
import { automationCondition, loadConnectSettings, type AutomationTrigger, type NoticePushData, loadUsageSettings } from '@pickle/protocol';
import type { Watcher } from '@pickle/core/base/automationContract.js';
import { dispatchEvent } from '@pickle/core/automation/dispatch.js';
import { runAutomationJob, sweepAutomations } from '@pickle/core/automation/engine.js';
import { gatedPush } from '@pickle/core/notify/gate.js';
import { DAILY_NOTICE_MAX } from '@pickle/core/automation/notices.js';
import { automationChatTools, saidUrls, triggerFrom } from '@pickle/core/automation/tools.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { sweepSchedules } from '../../src/schedule/engine.js';
import { finishRun } from '@pickle/core/schedule/runs.js';
import { createModelRouter, loadLlmConfig, type ModelRouter, withUsageCharge } from '@pickle/agent';
import { DEV_LLM_API_KEY, startDevLlm } from '../../../api/src/dev/devLlm.js';
import { automationFeature } from '../../src/automation/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const at = (iso: string) => new Date(iso);
/** 서울 2026-12-24(목) 08:00. */
const START = '2026-12-23T23:00:00Z';

describe('자동화', () => {
  let e: Env;
  let clock = at(START);
  let pushes: Array<{ userId: string } & NoticePushData>;
  let deps: FeatureDeps;
  /** 가짜 메일 확인이 다음에 낼 신호. */
  let mails: Array<{ dedupeKey: string; threadKey?: string; summary: string }>;

  const mail: Watcher = {
    trigger: 'mail',
    check: async (_deps, { automations: list }) => ({ automations: list.map((a) => ({ automationId: a.id, signals: a.baselineAt ? mails : [] })) }),
  };
  const sweep = () => sweepAutomations(deps, { enabled: true, watchers: [mail] });
  /** 훑고, 넣은 확인 job 을 돌린다. */
  const check = async (after: string) => {
    clock = at(after);
    await sweep();
    for (const job of await e.queues.automations.getJobs(['waiting', 'delayed'])) {
      await job.remove();
      await runAutomationJob(deps, [mail], job.data);
    }
  };

  beforeAll(async () => {
    e = await createEnv();
    const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId: string, data: NoticePushData) => void pushes.push({ userId, ...data }) };
    deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, push: gatedPush(e.t.db, push, () => clock), connect: loadConnectSettings({}), queues: e.queues };
  });
  afterAll(async () => {
    await e.close();
  });
  beforeEach(async () => {
    clock = at(START);
    pushes = [];
    mails = [];
    await e.t.db.delete(automations);
  });

  const make = async (userId: string, trigger: AutomationTrigger, over: Partial<NewAutomation> = {}) =>
    createAutomation(e.t.db, e.redis, { userId, title: '할 일', instruction: '할 일', trigger, action: 'task', options: { repeat: 'every', ringAtNight: false }, ...over }, clock);
  const connect = (userId: string, mailOn = true) =>
    e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: `google:${userId}`, mailOn, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
  const row = async (id: string) => (await e.t.db.select().from(automations).where(eq(automations.id, id)))[0]!;
  const runs = (id: string) => e.t.db.select().from(scheduleRuns).where(eq(scheduleRuns.automationId, id)).orderBy(asc(scheduleRuns.slot));
  const texts = async (userId: string) => (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const task = async (id: string) => (await e.t.db.select().from(tasks).where(eq(tasks.id, id)))[0]!;

  it('평일 주기는 때가 되면 작업 하나를 만들고 주말을 건너뛴다', async () => {
    const userId = await newSettingUser(e);
    const a = await make(userId, { type: 'cycle', every: 'weekdays', time: '09:00' });
    expect(a.nextCheckAt).toEqual(at('2026-12-24T00:00:00Z'));
    clock = at('2026-12-24T00:00:10Z');
    await sweep();
    await sweep();
    const [run] = await runs(a.id);
    expect(await runs(a.id)).toHaveLength(1);
    expect(await task(run!.taskId!)).toMatchObject({ title: '할 일', scheduleRunId: run!.id, tainted: false });
    // 성탄절(금)도 평일이고, 다음은 월요일이다.
    expect((await row(a.id)).nextCheckAt).toEqual(at('2026-12-25T00:00:00Z'));
    await finishRun(deps, run!.id, 'succeeded');
    clock = at('2026-12-25T00:00:10Z');
    await sweep();
    expect((await row(a.id)).nextCheckAt).toEqual(at('2026-12-28T00:00:00Z'));
  });

  it('잇따라 다섯 번 실패하면 멈추고 알리고, 끈 배포는 남은 실행을 닫는다', async () => {
    const userId = await newSettingUser(e);
    const a = await make(userId, { type: 'cycle', every: 'hours', hours: 2 });
    await e.t.db.update(automations).set({ failures: 4 }).where(eq(automations.id, a.id));
    clock = at('2026-12-24T01:00:10Z');
    await sweep();
    await finishRun(deps, (await runs(a.id))[0]!.id, 'failed');
    expect(await row(a.id)).toMatchObject({ state: 'paused', pausedReason: 'failures' });
    expect(await texts(userId)).toEqual(['잇따라 실패해 멈췄어요: 「할 일」']);

    const b = await make(userId, { type: 'cycle', every: 'hours', hours: 2 });
    clock = at('2026-12-24T03:00:20Z');
    await sweep();
    await sweepAutomations(deps, { enabled: false, watchers: [] });
    const [run] = await runs(b.id);
    expect(run).toMatchObject({ status: 'cancelled' });
    expect(await task(run!.taskId!)).toMatchObject({ status: 'succeeded' });
  });

  it('메일은 첫 확인이 기준이고, 같은 신호·같은 대화는 한 번만 시작하며 앞 작업이 끝나길 기다린다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    const a = await make(userId, { type: 'mail', from: ['면접'] });
    mails = [{ dedupeKey: 'm1', threadKey: 't1', summary: '면접 안내' }];
    await check('2026-12-23T23:00:30Z');
    expect(await runs(a.id)).toEqual([]);
    expect((await row(a.id)).baselineAt).not.toBeNull();

    await check('2026-12-23T23:06:00Z');
    mails = [
      { dedupeKey: 'm1', threadKey: 't1', summary: '면접 안내' },
      { dedupeKey: 'm2', threadKey: 't1', summary: '면접 안내(답장)' },
      { dedupeKey: 'm3', threadKey: 't2', summary: '다른 면접' },
    ];
    await check('2026-12-23T23:12:00Z');
    expect(await runs(a.id)).toHaveLength(1);
    const [first] = await runs(a.id);
    expect(await task(first!.taskId!)).toMatchObject({ tainted: true });
    await finishRun(deps, first!.id, 'succeeded');
    clock = at('2026-12-23T23:14:00Z');
    await sweep();
    // m2 는 같은 대화라 건너뛰고 m3 만 시작한다.
    expect(await runs(a.id)).toHaveLength(2);
    const events = await e.t.db.select({ key: automationEvents.dedupeKey, status: automationEvents.status }).from(automationEvents).where(eq(automationEvents.automationId, a.id)).orderBy(asc(automationEvents.dedupeKey));
    expect(events).toEqual([{ key: 'm1', status: 'delivered' }, { key: 'm2', status: 'skipped' }, { key: 'm3', status: 'delivered' }]);
  });

  it('알림은 말풍선과 폰 하나고 한 번만 알리는 것은 끝난다. 확인하는 동안 고친 것은 버린다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    const once = await make(userId, { type: 'mail', from: [] }, { action: 'notify', options: { repeat: 'once', ringAtNight: false } });
    await check('2026-12-23T23:00:30Z');
    mails = [{ dedupeKey: 'm1', summary: '새 메일' }];
    await check('2026-12-23T23:06:00Z');
    expect(await texts(userId)).toEqual(['자동화 「할 일」\n새 메일']);
    expect(pushes).toHaveLength(1);
    expect(await row(once.id)).toMatchObject({ state: 'ended' });

    const edited = await make(userId, { type: 'mail', from: [] }, { action: 'notify' });
    const slow: Watcher = {
      trigger: 'mail',
      check: async () => {
        await updateAutomation(e.t.db, e.redis, { userId, id: edited.id, ringAtNight: true }, clock);
        return { automations: [{ automationId: edited.id, signals: [{ dedupeKey: 'm9', summary: '버릴 것' }] }] };
      },
    };
    const [c] = await e.t.db.select({ id: connections.id }).from(connections).where(eq(connections.userId, userId));
    await runAutomationJob(deps, [slow], { kind: 'connection', userId, connectionId: c!.id, trigger: 'mail' });
    expect(await texts(userId)).toHaveLength(1);
  });

  it('밤의 신호 알림은 말풍선만 내고 폰은 모은다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    await make(userId, { type: 'mail', from: [] }, { action: 'notify' });
    await check('2026-12-24T13:50:00Z');
    mails = [{ dedupeKey: 'n1', summary: '밤 메일' }];
    await check('2026-12-24T14:06:00Z');
    expect(await texts(userId)).toEqual(['자동화 「할 일」\n밤 메일']);
    expect(pushes).toEqual([]);
    expect(await e.t.db.select().from(heldNotices).where(eq(heldNotices.userId, userId))).toHaveLength(1);
  });

  it('하루 한도를 넘은 신호는 말풍선 없이 묶음을 기다린다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    const a = await make(userId, { type: 'mail', from: [] }, { action: 'notify' });
    await e.t.db.insert(automationUsage).values({ userId, automationId: null, day: '2026-12-24', kind: 'notice', count: DAILY_NOTICE_MAX });
    await check('2026-12-23T23:00:30Z');
    mails = [{ dedupeKey: 'b1', summary: '넘친 메일' }];
    await check('2026-12-23T23:06:00Z');
    expect(await texts(userId)).toEqual([expect.stringContaining('20번을 넘었어요')]);
    expect(pushes).toEqual([]);
    expect(await e.t.db.select({ status: automationEvents.status }).from(automationEvents).where(eq(automationEvents.automationId, a.id))).toEqual([{ status: 'held' }]);
  });

  it('일정 카드가 실패해 알림으로 바뀌어도 밤에는 폰을 모은다', async () => {
    const userId = await newSettingUser(e);
    const a = await make(userId, { type: 'mail', from: [] }, { action: 'event_card' });
    clock = at('2026-12-24T14:00:00Z');
    const [event] = await e.t.db.insert(automationEvents).values({ automationId: a.id, dedupeKey: 'c1', summary: '회의 초대', status: 'new', createdAt: clock }).returning();
    await dispatchEvent(deps, event!.id, async () => {
      throw new Error('카드 실패');
    });
    expect(await texts(userId)).toEqual(['자동화 「할 일」\n회의 초대']);
    expect(pushes).toEqual([]);
    expect(await e.t.db.select().from(heldNotices).where(eq(heldNotices.userId, userId))).toHaveLength(1);
  });

  it('사용량이 소진이면 작업·일정 카드를 만들지 않고 건너뜀으로 적는다', async () => {
    const userId = await newSettingUser(e);
    clock = at('2026-12-24T01:00:00Z');
    await chargeUsage(e.t.db, e.redis, userId, loadUsageSettings(process.env).dailyUnits, clock);
    for (const action of ['task', 'event_card'] as const) {
      const a = await make(userId, { type: 'mail', from: [] }, { action });
      const [event] = await e.t.db.insert(automationEvents).values({ automationId: a.id, dedupeKey: action, summary: '회의 초대', status: 'new', createdAt: clock }).returning();
      await dispatchEvent(deps, event!.id, async () => {
        throw new Error('부르지 않는다');
      });
      expect((await e.t.db.select({ status: automationEvents.status }).from(automationEvents).where(eq(automationEvents.id, event!.id)))[0]).toEqual({ status: 'skipped' });
    }
    expect(await e.t.db.select().from(tasks).where(eq(tasks.userId, userId))).toEqual([]);
  });

  it('읽기가 꺼지면 한 번 알리고 기다리며, 연결이 없으면 멈춘다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId, false);
    const a = await make(userId, { type: 'mail', from: [] });
    await check('2026-12-23T23:00:30Z');
    await check('2026-12-23T23:06:00Z');
    expect(await row(a.id)).toMatchObject({ state: 'on', waiting: 'reading_off', baselineAt: null });
    expect(await texts(userId)).toHaveLength(1);
    await e.t.db.delete(connections).where(eq(connections.userId, userId));
    await check('2026-12-23T23:12:00Z');
    expect(await row(a.id)).toMatchObject({ state: 'paused', pausedReason: 'disconnected' });
  });

  it('메일과 일정이 함께 때가 되면 연결 임대를 번갈아 잡아 몇 번의 훑기 안에 둘 다 확인한다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    const m = await make(userId, { type: 'mail', from: [] });
    const c = await make(userId, { type: 'calendar', when: 'changed', words: [] });
    const calendar: Watcher = { trigger: 'calendar', check: async (_d, { automations: list }) => ({ automations: list.map((a) => ({ automationId: a.id, signals: [] })) }) };
    for (const after of ['2026-12-23T23:00:30Z', '2026-12-23T23:01:00Z']) {
      clock = at(after);
      await sweepAutomations(deps, { enabled: true, watchers: [mail, calendar] });
      for (const job of await e.queues.automations.getJobs(['waiting', 'delayed'])) {
        await job.remove();
        await runAutomationJob(deps, [mail, calendar], job.data);
      }
    }
    expect([(await row(m.id)).baselineAt, (await row(c.id)).baselineAt]).not.toContain(null);
  });

  it('늦게 끝난 확인은 그 사이 다른 확인이 잡은 임대를 지우지 않는다', async () => {
    const userId = await newSettingUser(e);
    await connect(userId);
    await make(userId, { type: 'mail', from: [] });
    const lease = async () => (await e.t.db.select().from(connections).where(eq(connections.userId, userId)))[0]!;
    await e.t.db.update(connections).set({ watchLeaseUntil: at('2026-12-23T23:04:00Z') }).where(eq(connections.userId, userId));
    const taken = at('2026-12-23T23:09:00Z');
    const slow: Watcher = {
      trigger: 'mail',
      check: async () => {
        await e.t.db.update(connections).set({ watchLeaseUntil: taken }).where(eq(connections.userId, userId));
        return { automations: [] };
      },
    };
    await runAutomationJob(deps, [slow], { kind: 'connection', userId, connectionId: (await lease()).id, trigger: 'mail' });
    expect((await lease()).watchLeaseUntil).toEqual(taken);
  });

  it('지우면 도는 실행을 취소하고 예약의 정리가 작업을 닫는다', async () => {
    const userId = await newSettingUser(e);
    const a = await make(userId, { type: 'cycle', every: 'hours', hours: 2 });
    clock = at('2026-12-24T01:00:10Z');
    await sweep();
    await removeAutomation(e.t.db, e.redis, { userId, id: a.id }, clock);
    await sweepSchedules(deps);
    const [run] = await runs(a.id);
    expect(run).toMatchObject({ status: 'cancelled' });
    expect(await task(run!.taskId!)).toMatchObject({ status: 'succeeded' });
  });

  it('채팅에서 만들면 automationCard 가 made 인 말풍선을 내고, 알림 말풍선에는 넣지 않는다', async () => {
    const userId = await newSettingUser(e);
    const text = '평일 아침마다 뉴스 정리해 줘';
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: `said-${userId}` });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: text }, ['cycle']))!;
    const call = { id: 'c1', name: 'create_automation', input: { quotes: ['뉴스 정리해 줘'], trigger: { type: 'cycle', every: 'weekdays', time: '09:00' }, action: 'notify' } };
    const [made] = await chat.run([call]);
    expect(made).toMatchObject({ ok: true, noticed: true });
    clock = at('2026-12-24T00:00:10Z');
    await sweep();
    const bodies = (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'))).orderBy(asc(messages.seq))).map((m) => m.body as { automationId?: string; automationCard?: string });
    const [a] = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    expect(bodies.map((b) => [b.automationId, b.automationCard])).toEqual([[a!.id, 'made'], [a!.id, undefined]]);
  });

  describe('한도에 걸린 부탁', () => {
    let llm: Awaited<ReturnType<typeof startDevLlm>>;
    let router: ModelRouter;
    beforeAll(async () => {
      llm = await startDevLlm({ port: 0, shopUrl: 'http://127.0.0.1:1', otherShopUrl: 'http://127.0.0.1:1', longStepMs: 0 });
      router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url }), { log: () => {} });
    });
    afterAll(async () => {
      await llm.close();
    });
    const say = async (userId: string, text: string) => {
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text } });
      const run = createTurnRunner(router, { features: { list: [automationFeature({ enabled: true, watchers: [] })], deps }, now: () => clock });
      await withUsageCharge(async () => {}, () => run(deps, userId, message.id));
    };

    it('하루 20번을 넘는 주기 부탁에는 서버가 어느 한도인지와 할 일을 말한다', async () => {
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      await make(userId, { type: 'cycle', every: 'hours', hours: 2 });
      await make(userId, { type: 'cycle', every: 'hours', hours: 3 });
      await say(userId, '4시간마다 물 마시라고 알려 줘');
      expect((await texts(userId)).slice(1)).toEqual([`자동화를 만들지 못했어요. ${CYCLE_LIMIT_TEXT}`]);
    });

    it('켠 것 10개, 간격 밖의 부탁, 말로 다시 켜기와 간격 바꾸기의 거절도 서버가 까닭을 말한다', async () => {
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      const last = async () => (await texts(userId)).at(-1);
      await say(userId, '1시간마다 물 마시라고 알려 줘');
      expect(await last()).toBe('자동화를 만들지 못했어요. 몇 시간마다는 2~12시간 간격만 돼요.');

      const off = await make(userId, { type: 'cycle', every: 'hours', hours: 12 }, { title: '쉬는 일' });
      await updateAutomation(e.t.db, e.redis, { userId, id: off.id, state: 'paused' }, clock);
      for (let k = 0; k < 10; k++) await make(userId, { type: 'mail', from: [] });
      await say(userId, '4시간마다 물 마시라고 알려 줘');
      expect(await last()).toBe(`자동화를 만들지 못했어요. ${ON_LIMIT_TEXT}`);
      await say(userId, '「쉬는 일」 자동화 다시 켜');
      expect(await last()).toBe(`다시 켜지 못했어요. ${ON_LIMIT_TEXT}`);

      await e.t.db.delete(automations);
      const a = await make(userId, { type: 'cycle', every: 'hours', hours: 3 }, { title: '물' });
      await make(userId, { type: 'cycle', every: 'hours', hours: 2 });
      await say(userId, '「물」 자동화를 2시간마다로 바꿔');
      expect(await last()).toBe(`바꾸지 못했어요. ${CYCLE_LIMIT_TEXT}`);
      expect((await row(a.id)).trigger).toMatchObject({ hours: 3 });
    });
  });

  it('값 지켜보기: 금액 없는 「내려가면」만 dropOnly 로 남고, 조건 글이 갈린다', () => {
    const url = 'https://shop.example.com/p';
    const made = (extra: object) => {
      const r = triggerFrom({ type: 'web', url, watch: 'price', ...extra }, ['web'], url, [url]);
      if (!r.ok || r.trigger.type !== 'web') throw new Error('거절');
      return [r.trigger.dropOnly, automationCondition(r.trigger)];
    };
    expect(made({})).toEqual([undefined, 'shop.example.com · 값이 바뀌면']);
    expect(made({ dropOnly: true })).toEqual([true, 'shop.example.com · 값이 내려가면']);
    expect(made({ dropOnly: true, below: 30_000 })).toEqual([undefined, 'shop.example.com · 30,000원 아래로 내려가면']);
  });

  it('값 지켜보기: 위로 넘는 기준은 above 로 남고, 위아래를 함께 주면 거절한다', () => {
    const url = 'https://fx.example.com/usd';
    const made = (extra: object) => triggerFrom({ type: 'web', url, watch: 'price', ...extra }, ['web'], url, [url]);
    expect(made({ above: 1400, dropOnly: true })).toEqual({ ok: true, trigger: { type: 'web', url, watch: 'price', above: 1400 } });
    expect(made({ above: 1400, below: 1300 })).toMatchObject({ ok: false, error: expect.stringContaining('둘') });
  });

  it('주소는 사용자가 적은 전체만, 조건은 옮긴 말 안의 것만 받는다', () => {
    const said = ['https://shop.example.com/item/1?a=b에서 3만원 아래로 내려가면 알려줘', '(https://example.com/x) 도 봐줘'];
    expect([...saidUrls(said)]).toEqual(['https://shop.example.com/item/1?a=b에서', 'https://shop.example.com/item/1?a=b', 'https://example.com/x']);
    const web = (url: string) => triggerFrom({ type: 'web', url, watch: 'price', below: 30000 }, ['web'], said.join(' '), said).ok;
    expect([web('https://shop.example.com/item/1?a=b'), web('https://shop.example.com/item/1'), web('https://example.com/x/y')]).toEqual([true, false, false]);
    expect(triggerFrom({ type: 'mail', from: ['채용'] }, ['mail'], '면접 메일 오면 알려줘', []).ok).toBe(false);
    expect(triggerFrom({ type: 'mail', from: ['면접'] }, ['cycle'], '면접 메일 오면 알려줘', []).ok).toBe(false);
  });
});
