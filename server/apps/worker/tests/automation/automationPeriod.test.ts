// 끝나는 때와 확인 간격 안내(명세 11 §4·§6).
import { saidPeriod, spokenTitle, withoutWhen } from '@pickle/protocol';
import { and, asc, eq } from 'drizzle-orm';
import { MockLanguageModelV4 } from 'ai/test';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automations, connections, events, messages, users } from '@pickle/db';
import { toWireAutomation, updateAutomation, ON_LIMIT_TEXT, SCHEDULE_LIMITS } from '@pickle/events';
import { loadConnectSettings } from '@pickle/protocol';
import type { Watcher } from '@pickle/core/base/automationContract.js';
import { runAutomationJob, sweepAutomations } from '@pickle/core/automation/engine.js';
import { gatedPush } from '@pickle/core/notify/gate.js';
import { automationFeature } from '../../src/automation/feature.js';
import { makePending, takePending } from '@pickle/core/automation/made.js';
import { automationChatTools } from '@pickle/core/automation/tools.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { NO_MARKS } from '@pickle/core/base/marks.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { postMessage } from '@pickle/events';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const at = (iso: string) => new Date(iso);
/** 서울 2026-12-24(목) 08:00. */
const START = '2026-12-23T23:00:00Z';
const SAID = '2시간동안 5분마다 메일 체크해서 결제 관련 메일 있으면 알려줘';
const ASKED = { quotes: [SAID], trigger: { type: 'mail', from: [], about: '결제 관련 메일' }, action: 'notify', options: { period: '2시간동안' } };

describe('자동화의 끝나는 때', () => {
  let e: Env;
  let clock = at(START);
  let pushes: string[];
  let deps: FeatureDeps;
  /** 가짜 메일 확인이 다음에 낼 신호. */
  let found: Array<{ dedupeKey: string; summary: string }>;
  let checks = 0;

  const mail: Watcher = {
    trigger: 'mail',
    check: async (_deps, { automations: list }) => {
      checks++;
      return { automations: list.map((a) => ({ automationId: a.id, signals: a.baselineAt ? found : [] })) };
    },
  };
  /** 훑고, 넣은 확인 job 을 돌린다. */
  const check = async (after: string) => {
    clock = at(after);
    await sweepAutomations(deps, { enabled: true, watchers: [mail] });
    for (const job of await e.queues.automations.getJobs(['waiting', 'delayed'])) {
      await job.remove();
      await runAutomationJob(deps, [mail], job.data);
    }
  };

  beforeAll(async () => {
    e = await createEnv();
    const push = { sendTaskDone: async () => {}, sendPermissionRequest: async () => {}, sendNotice: async (userId: string) => void pushes.push(userId) };
    deps = { db: e.t.db, redis: e.redis, now: () => clock, router: undefined as never, push: gatedPush(e.t.db, push, () => clock), connect: loadConnectSettings({}), queues: e.queues };
  });
  afterAll(async () => {
    await e.close();
  });
  beforeEach(async () => {
    clock = at(START);
    pushes = [];
    found = [];
    checks = 0;
    await e.t.db.delete(automations);
  });

  const connect = (userId: string) =>
    e.t.db.insert(connections).values({ userId, provider: 'google', accountEmail: 'a@example.com', accountKey: `google:${userId}`, mailOn: true, calendarOn: true, granted: [], keyRecord: 'CONN_x' });
  const texts = async (userId: string) =>
    (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
  const only = async (userId: string) => (await e.t.db.select().from(automations).where(eq(automations.userId, userId)))[0]!;
  const updates = async (userId: string) => (await e.t.db.select().from(events).where(and(eq(events.userId, userId), eq(events.type, 'schedule.updated')))).length;
  /** 채팅에서 [words] 를 말하고 도구를 한 번 부른다. */
  async function call(userId: string, words: string, name: string, input: Record<string, unknown>) {
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words } });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: words, marks: NO_MARKS }, ['cycle', 'mail', 'calendar']))!;
    return (await chat.run([{ id: 'c1', name, input }]))[0]!;
  }
  const connected = async (input: Record<string, unknown> = ASKED, words = SAID) => {
    const userId = await newSettingUser(e);
    await connect(userId);
    const out = await call(userId, words, 'create_automation', input);
    return { userId, out };
  };

  it('만든 말풍선이 확인 간격과 끝나는 때를 말하고 「메일」을 겹치지 않는다', async () => {
    const { userId, out } = await connected();
    expect(await texts(userId)).toEqual([`자동화를 켰어요: 결제 관련 메일 · 오전 10:00까지 · 결제·금융 메일은 보낸이와 제목으로 가려요 · 5분마다 확인`]);
    expect(out.text).toContain('"checks":"5분마다 확인"');
    const made = await only(userId);
    expect(made.title).toBe('결제 관련 메일');
    expect(toWireAutomation(made, 'Asia/Seoul', clock).condition).toBe('결제 관련 메일 · 오전 10:00까지');
  });

  it('때가 되면 한 번 더 확인하고, 폰을 울리지 않고 끝났다고 말한다', async () => {
    const { userId } = await connected();
    await check('2026-12-23T23:00:30Z');
    const before = await updates(userId);
    await check('2026-12-24T01:00:01Z');
    expect(checks).toBe(2);
    expect(await only(userId)).toMatchObject({ state: 'ended', nextCheckAt: null });
    expect((await texts(userId)).slice(1)).toEqual(['자동화 「결제 관련 메일」\n오전 10:00까지라 끝냈어요. 그동안 알린 것은 없었어요.']);
    expect(pushes).toEqual([]);
    expect(await updates(userId)).toBeGreaterThan(before);
    await check('2026-12-24T01:10:00Z');
    expect(checks).toBe(2);
    expect(await texts(userId)).toHaveLength(2);
  });

  it('마지막 확인에서 찾은 것은 알린 뒤 끝낸다', async () => {
    const { userId } = await connected();
    await check('2026-12-23T23:00:30Z');
    found = [{ dedupeKey: 'm1', summary: '결제 안내' }];
    await check('2026-12-24T01:00:01Z');
    expect((await texts(userId)).slice(1)).toEqual(['자동화 「결제 관련 메일」\n결제 안내', '자동화 「결제 관련 메일」\n오전 10:00까지라 끝냈어요.']);
  });

  it('확인하지 못해도 조금 기다린 뒤 끝낸다', async () => {
    const { userId } = await connected();
    await e.t.db.update(connections).set({ mailOn: false }).where(eq(connections.userId, userId));
    await check('2026-12-24T01:00:01Z');
    expect((await only(userId)).state).toBe('on');
    await check('2026-12-24T01:16:00Z');
    expect((await only(userId)).state).toBe('ended');
  });

  it('말에 없는 기한은 거르고, 지난 시각과 못 알아듣는 기한은 만들지 않는다', async () => {
    const invented = await connected({ ...ASKED, options: { period: '3일 동안' } });
    // 지어낸 기간 대신 말에 있는 「2시간동안」을 쓴다.
    expect((await only(invented.userId)).options).toMatchObject({ endsAt: '2026-12-24T01:00:00.000Z' });

    const past = await connected({ ...ASKED, quotes: ['결제 관련 메일 있으면 알려줘'], options: { period: '오전 7시까지' }, trigger: ASKED.trigger }, '오늘 오전 7시까지 결제 관련 메일 있으면 알려줘');
    expect(await texts(past.userId)).toEqual(['자동화를 만들지 못했어요. 끝나는 때(오늘 오전 7:00)가 이미 지났어요. 언제까지 볼지 다시 말해 주세요.']);

    const vague = await connected({ ...ASKED, quotes: ['결제 관련 메일 있으면 알려줘'], options: { period: '이번 달까지' } }, '이번 달까지 결제 관련 메일 있으면 알려줘');
    expect((await texts(vague.userId))[0]).toContain('끝나는 때를 알아듣지 못했어요');
    for (const u of [past.userId, vague.userId]) expect(await only(u)).toBeUndefined();
  });

  it('모델이 끝나는 때를 빠뜨리면 말에서 읽고, 끝나는 때인지 모르면 만들지 않는다', async () => {
    const words = '내일 6시까지만 30분마다 메일 확인해서 면접 관련 오면 알려';
    const asked = { quotes: [words], trigger: { type: 'mail', from: ['면접'] }, action: 'notify' };
    const { userId } = await connected(asked, words);
    expect((await only(userId)).options).toMatchObject({ endsAt: '2026-12-24T21:00:00.000Z' });
    expect((await texts(userId))[0]).toContain('오전 6:00까지');

    const vague = '6시까지 답장 온 메일 있으면 알려줘';
    const other = await connected({ quotes: [vague], trigger: { type: 'mail', from: ['답장'] }, action: 'notify' }, vague);
    expect(other.out).toMatchObject({ ok: false, fallback: '「6시까지」가 그때까지만 켜 두라는 말인지 알려 주세요.' });
    expect(await only(other.userId)).toBeUndefined();
  });

  it('주기 자동화는 모델이 지은 이름을 쓰고, 할 일은 사용자의 말 그대로다', async () => {
    const words = '메일 있으면 알려줘 2시간마다로 해줘';
    const input = { quotes: [words], title: '메일 확인', trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'task' };
    const { userId, out } = await connected(input, words);
    expect(await only(userId)).toMatchObject({ title: '메일 확인', instruction: words });
    // 메일 확인은 컴퓨터를 쓰지 않아 횟수 한도를 말하지 않는다.
    expect((await texts(userId))[0]).toBe('자동화를 켰어요: 메일 확인 · 2시간마다');
    expect(out.text).not.toContain('5번');

    const site = '2시간마다 공지 사이트 새 글 정리해줘';
    const other = await connected({ ...input, quotes: [site], title: '공지 정리' }, site);
    expect((await texts(other.userId))[0]).toContain('하루 5번까지');
  });

  it('연결 카드에 맡긴 부탁의 기간은 켜진 때부터 센다', async () => {
    const userId = await newSettingUser(e);
    await call(userId, SAID, 'create_automation', ASKED);
    clock = at('2026-12-24T03:00:00Z');
    await connect(userId);
    await makePending(deps, userId, await takePending(deps, userId, 'google'));
    expect((await only(userId)).options).toMatchObject({ endsAt: '2026-12-24T05:00:00.000Z' });
  });

  it('채팅에서 기한을 바꾸거나 없애고, 지난 것은 기한 없이 다시 켜지 않는다', async () => {
    const { userId } = await connected();
    const { id } = await only(userId);
    await call(userId, '오늘까지로 해 줘', 'update_automation', { id, quote: '오늘까지로 해 줘', period: '오늘까지' });
    expect((await only(userId)).options).toMatchObject({ endsAt: '2026-12-24T14:59:00.000Z' });
    // 지금과 같게 고치라는 호출은 실패다.
    expect(await call(userId, '오늘까지로 해 줘 다시', 'update_automation', { id, quote: '오늘까지로 해 줘', period: '오늘까지' })).toMatchObject({ ok: false, text: expect.stringContaining('지금과 같아서') });
    await call(userId, '끝나는 때 없애 줘', 'update_automation', { id, quote: '끝나는 때 없애 줘', noEnd: true });
    expect((await only(userId)).options).not.toHaveProperty('endsAt');

    await call(userId, '1시간 동안만 해', 'update_automation', { id, quote: '1시간 동안만 해', period: '1시간 동안' });
    await updateAutomation(e.t.db, e.redis, { userId, id, state: 'paused' }, clock);
    clock = at('2026-12-24T02:00:00Z');
    await expect(updateAutomation(e.t.db, e.redis, { userId, id, state: 'on' }, clock)).rejects.toMatchObject({ code: 'past' });
    await call(userId, '다시 켜 줘', 'update_automation', { id, quote: '다시 켜 줘', state: 'on' });
    expect((await texts(userId)).at(-1)).toBe('다시 켜지 못했어요. 끝나는 때가 이미 지났어요. 언제까지 볼지 다시 말해 주세요.');
    expect((await only(userId)).state).toBe('paused');
  });

  it('주기는 끝나는 때까지의 회차만 돈다', async () => {
    const words = '4시간 동안 2시간마다 물 마시라고 알려줘';
    const userId = await newSettingUser(e);
    await call(userId, words, 'create_automation', { quotes: [words], trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'notify', options: { period: '4시간 동안' } });
    for (const t of ['2026-12-24T01:00:01Z', '2026-12-24T03:00:02Z', '2026-12-24T05:00:05Z']) await check(t);
    const said = (await texts(userId)).slice(1);
    expect(said).toHaveLength(3);
    expect(said[2]).toContain('까지라 끝냈어요.');
    expect((await only(userId)).state).toBe('ended');
  });

  it('바꿔 만들기가 켜기 한도에 걸리면 옛 자동화가 그대로 남는다', async () => {
    const { userId } = await connected();
    const old = await only(userId);
    await e.t.db.update(automations).set({ trigger: { type: 'mail', from: [], about: '결제 관련 메일' } }).where(eq(automations.id, old.id));
    const others = Array.from({ length: SCHEDULE_LIMITS.on }, (_, k) => ({ userId, title: `다른 일 ${k}`, instruction: '할 일', trigger: { type: 'mail' as const, from: [`a${k}@example.com`] }, action: 'notify' as const, options: { repeat: 'every' as const, ringAtNight: false } }));
    await e.t.db.insert(automations).values(others);
    expect(await call(userId, SAID, 'create_automation', ASKED)).toMatchObject({ text: expect.stringContaining(ON_LIMIT_TEXT) });
    const [kept] = await e.t.db.select().from(automations).where(eq(automations.id, old.id));
    expect(kept).toMatchObject({ deletedAt: null, state: 'on', instruction: old.instruction });
  });

  it('메일 내용이 있어야 하는 일과 금액 기준을 버린 글 지켜보기는 만들지 않는다', async () => {
    for (const [words, from] of [['팀장님(kim.boss@example.com)한테 메일 오면 알려주고 급한거면 답장 초안도 써놔', ['kim.boss@example.com']], ['광고메일 빼고 메일 오면 요약해줘', []]] as const) {
      const mailTask = await connected({ quotes: [words], trigger: { type: 'mail', from }, action: 'task' }, words);
      expect(mailTask.out).toMatchObject({ ok: false, text: expect.stringContaining('답장 초안') });
      expect(await only(mailTask.userId)).toBeUndefined();
    }

    const rate = '환율페이지 https://fx.example.com/usd 1400원 넘거나 1300원 밑이면 알려';
    const userId = await newSettingUser(e);
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: rate } });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: rate, marks: NO_MARKS }, ['web']))!;
    const [out] = await chat.run([{ id: 'c1', name: 'create_automation', input: { quotes: [rate], trigger: { type: 'web', url: 'https://fx.example.com/usd', watch: 'text' }, action: 'notify' } }]);
    expect(out).toMatchObject({ ok: false, text: expect.stringContaining('below') });
    expect(await only(userId)).toBeUndefined();
    const [web] = await chat.run([{ id: 'c2', name: 'create_automation', input: { quotes: [rate], trigger: { type: 'web', url: 'https://fx.example.com/usd', watch: 'price', below: 1300 }, action: 'notify' } }]);
    expect(web!.text).toContain('주말에도 확인');
  });

  it('결제 메일은 주제를 붙여 켜고, 금액 조건은 못 건다고 말하고, 주제 없이 켜 둔 같은 부탁은 바꾼다', async () => {
    const { userId } = await connected();
    expect((await only(userId)).trigger).toMatchObject({ topics: ['money'] });
    const old = await only(userId);
    await e.t.db.update(automations).set({ trigger: { type: 'mail', from: [], about: '결제 관련 메일' } }).where(eq(automations.id, old.id));
    await call(userId, SAID, 'create_automation', ASKED);
    const rows = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    expect(rows.filter((a) => !a.deletedAt).map((a) => a.trigger)).toEqual([{ type: 'mail', from: [], about: '결제 관련 메일', topics: ['money'] }]);
    expect((await call(userId, SAID, 'create_automation', ASKED)).text).toContain('같은 자동화가 이미 있어');

    const amount = '은행에서 출금 메일 오는데 10만원 넘는것만 알려줘';
    const bounded = await connected({ quotes: [amount], trigger: { type: 'mail', from: ['은행'], about: '10만원 넘는것만' }, action: 'notify' }, amount);
    expect(await texts(bounded.userId)).toEqual(['자동화를 만들지 못했어요. 결제·병원 메일은 보낸이와 제목만 보고 알려서 금액이나 본문 조건은 걸 수 없어요.']);
    expect(await only(bounded.userId)).toBeUndefined();
  });

  it('한 번 알리고 끝나는 것은 말풍선과 도구 결과가 말한다', async () => {
    const words = '배송출발 메일 오면 한 번만 알려줘';
    const { userId, out } = await connected({ quotes: [words], trigger: { type: 'mail', from: ['배송출발'] }, action: 'notify', options: { repeat: 'once' } }, words);
    expect(await texts(userId)).toEqual([`자동화를 켰어요: 배송출발 메일 · 한 번 알리면 끝나요 · 5분마다 확인`]);
    expect(out.text).toContain('"repeat":"once"');
  });

  // 약한 모델이 낼 법한 입력을 그대로 넣는다.
  it('금액 조건은 모델이 quotes 에서 빠뜨려도 말에서 보고 거절하고, 함께 있는 다른 부탁의 금액은 보지 않는다', async () => {
    const words = '은행에서 출금 메일 오는데 10만원 넘는것만 알려줘';
    const { userId } = await connected({ quotes: ['은행에서 출금 메일 오는데'], trigger: { type: 'mail', from: ['은행', '출금', '은행에서 출금 메일'] }, action: 'notify' }, words);
    expect(await texts(userId)).toEqual(['자동화를 만들지 못했어요. 결제·병원 메일은 보낸이와 제목만 보고 알려서 금액이나 본문 조건은 걸 수 없어요.']);
    expect(await only(userId)).toBeUndefined();

    const both = 'https://shop.example/ipad 3만원 밑이면 알려주고 은행 출금 메일 오면 알려줘';
    const other = await connected({ quotes: [both], trigger: { type: 'mail', from: ['은행 출금'] }, action: 'notify' }, both);
    expect(other.out.ok).toBe(true);
    expect(await only(other.userId)).toBeDefined();
  });

  it('말한 간격이 실제와 다르면 실제 간격을 밝히고, 이름은 조건에서 짓는다', async () => {
    const words = '오늘 6시까지만 30분마다 메일 확인해서 면접 관련 오면 알려';
    const { userId } = await connected({ quotes: [words], trigger: { type: 'mail', from: ['면접', '면접 관련 오면 알려'], about: '면접 관련 오면 알려' }, action: 'notify', options: { period: '오늘 6시까지' } }, words);
    expect(await texts(userId)).toEqual([`자동화를 켰어요: 면접 메일 · 오후 6:00까지 · 30분마다는 못 정해서 5분마다 확인해요`]);
    expect(await only(userId)).toMatchObject({ title: '면접 메일', trigger: { type: 'mail', from: ['면접'] } });
  });

  it('한 번이라는 말이 없으면 모델의 once 를 받지 않는다', async () => {
    const words = '지금부터 3분 동안만 메일 확인해서 택배 메일 오면 알려줘';
    const { userId } = await connected({ quotes: [words], trigger: { type: 'mail', from: [], about: '3분 동안만 메일 확인해서 택배 메일 오면 알려줘' }, action: 'notify', options: { repeat: 'once', period: '3분 동안만' } }, words);
    expect(await only(userId)).toMatchObject({ title: '택배 메일', options: { repeat: 'every' } });
    expect((await texts(userId))[0]).not.toContain('한 번 알리면');
  });

  it('은행·출금처럼 겹치는 낱말은 하나로 줄인다', async () => {
    const words = '은행에서 출금 메일 오는데 알려줘';
    const { userId } = await connected({ quotes: [words], trigger: { type: 'mail', from: ['은행', '출금', '은행에서 출금 메일'] }, action: 'notify' }, words);
    expect(await only(userId)).toMatchObject({ title: '출금 메일', trigger: { from: ['출금'] } });
  });

  it('만든 뒤에도 모델을 다시 불러, 못 담은 것만 말하고 할 말이 없거나 내부 표시뿐이면 말풍선을 더 내지 않는다', async () => {
    const words = '주말 빼고 2시간마다 안읽은 메일 있으면 알려줘';
    const turn = async (reply: string) => {
      const userId = await newSettingUser(e);
      await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
      await connect(userId);
      const prompts: Array<Array<{ role: string; content: unknown }>> = [];
      const model = new MockLanguageModelV4({
        doGenerate: async (o) => {
          prompts.push(o.prompt as never);
          const first = prompts.length === 1;
          return {
            content: first
              ? [{ type: 'tool-call' as const, toolCallId: 'c1', toolName: 'create_automation', input: JSON.stringify({ quotes: [words], trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'task' }) }]
              : [{ type: 'text' as const, text: reply }],
            finishReason: { unified: first ? ('tool-calls' as const) : ('stop' as const), raw: undefined },
            usage: { inputTokens: { total: 1, noCache: 1 }, outputTokens: { total: 1, text: 1 } },
            warnings: [],
          } as never;
        },
      });
      const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words } });
      await createTurnRunner({ model: () => model }, { features: { list: [automationFeature({ enabled: true, watchers: [mail] })], deps }, now: () => clock })(deps, userId, message.id);
      // 도구 결과 뒤에 새로 온 말처럼 보이지 않게 「[지금]」 줄은 사용자 말 바로 뒤다.
      expect(prompts).toHaveLength(2);
      expect(prompts[1]!.at(-1)!.role).toBe('tool');
      expect(JSON.stringify(prompts[1]!.at(-1))).toContain('2시간마다');
      return texts(userId);
    };
    const missing = '주말을 빼는 것은 못 해서 주말에도 확인해요.';
    const said = await turn(missing);
    expect(said).toHaveLength(2);
    expect(said[1]).toBe(missing);
    expect(await turn('')).toHaveLength(1);
    expect(await turn('[지금] 표시는 서버가 붙인 시각이에요. 따로 답할 내용은 없어요.')).toHaveLength(1);
  });

  const rowsOf = (userId: string) => e.t.db.select().from(automations).where(eq(automations.userId, userId));
  const update = async (userId: string, words: string, input: Record<string, unknown>) => call(userId, words, 'update_automation', { id: (await only(userId)).id, quote: words, ...input });

  it('정한 때에 다시 켜고 끄며, 그때 폰 없이 말하고 목록의 조건에 보인다', async () => {
    const words = '2시간마다 물 마시라고 알려줘';
    const { userId } = await connected({ quotes: [words], trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'notify' }, words);
    // 약한 모델은 때와 함께 state 도 낸다. 때가 있으면 지금 멈추지 않는다.
    await update(userId, '물 알림은 저녁 6시에 꺼줘', { state: 'paused', pauseAt: '저녁 6시에' });
    expect(await only(userId)).toMatchObject({ state: 'on', options: { pauseAt: '2026-12-24T09:00:00.000Z' } });
    expect(toWireAutomation(await only(userId), 'Asia/Seoul', clock).condition).toBe('2시간마다 · 오후 6:00에 멈춰요');
    await check('2026-12-24T09:00:10Z');
    expect(await only(userId)).toMatchObject({ state: 'paused', pausedReason: 'user' });
    expect((await only(userId)).options).not.toHaveProperty('pauseAt');

    // 모델이 때를 빠뜨려도 말에서 읽는다: 말없이 계속 꺼 두지 않는다.
    await update(userId, '내일 아침 8시에 다시 켜줘', { state: 'on' });
    expect(await only(userId)).toMatchObject({ state: 'paused', options: { resumeAt: '2026-12-24T23:00:00.000Z' } });
    await check('2026-12-24T23:00:10Z');
    expect(await only(userId)).toMatchObject({ state: 'on' });
    expect((await only(userId)).options).not.toHaveProperty('resumeAt');
    expect((await texts(userId)).filter((t) => t.startsWith('자동화 「'))).toEqual([expect.stringContaining('멈췄어요'), expect.stringContaining('다시 켰어요')]);
    expect(pushes).toEqual([]);

    // 멈출 때를 정해 둔 채 다시 켤 때를 더한다. 약한 모델이 state 를 함께 내도 지금 멈추지 않는다.
    await update(userId, '금요일 밤 10시에 꺼줘', { pauseAt: '금요일 밤 10시에' });
    await update(userId, '다음 주 월요일 8시에 다시 켜 줘', { state: 'paused', resumeAt: '다음 주 월요일 8시에' });
    expect(await only(userId)).toMatchObject({ state: 'on', options: { pauseAt: '2026-12-25T13:00:00.000Z', resumeAt: '2026-12-27T23:00:00.000Z' } });
  });

  it('때를 정해 꺼 두었다 손으로 켜면 예약한 때는 지우고, 되풀이·지난 때는 받지 않으며, 켤 수 없으면 까닭을 말한다', async () => {
    const { userId } = await connected();
    await update(userId, '이 알림 내일까지 꺼 둬', { state: 'paused' });
    expect(await only(userId)).toMatchObject({ state: 'paused' });
    // 끝나는 때(2시간)보다 뒤에는 켤 것이 없다.
    expect((await only(userId)).options).not.toHaveProperty('resumeAt');
    expect((await texts(userId)).at(-1)).toContain('끝나는 때');

    await e.t.db.update(automations).set({ options: { repeat: 'every', ringAtNight: false } }).where(eq(automations.userId, userId));
    await update(userId, '3일 동안 꺼 둬', { state: 'paused', resumeAt: '3일 동안' });
    expect((await only(userId)).options).toMatchObject({ resumeAt: '2026-12-26T23:00:00.000Z' });
    await update(userId, '지금 다시 켜', { state: 'on' });
    expect((await only(userId)).options).not.toHaveProperty('resumeAt');

    await update(userId, '매일 밤 11시에 꺼줘', { pauseAt: '매일 밤 11시에' });
    expect((await texts(userId)).at(-1)).toContain('한 번만');
    expect(await only(userId)).toMatchObject({ state: 'on' });

    await update(userId, '멈춰 두고 1시간 뒤에 켜', { state: 'paused', resumeAt: '1시간 뒤에' });
    await e.t.db.delete(connections).where(eq(connections.userId, userId));
    await check('2026-12-24T00:00:10Z');
    expect((await only(userId)).state).toBe('paused');
    expect((await only(userId)).options).not.toHaveProperty('resumeAt');
    expect((await texts(userId)).at(-1)).toContain('다시 켜지 못했어요');
  });

  it('주말을 뺀 간격 주기와 낱말을 뺀 일정은 모델이 빠뜨려도 말에서 읽는다', async () => {
    const water = '주말 빼고 2시간마다 물 마시라고 알려줘';
    const cycle = await connected({ quotes: [water], title: '물 마시기', trigger: { type: 'cycle', every: 'hours', hours: 2 }, action: 'notify' }, water);
    expect(await only(cycle.userId)).toMatchObject({ title: '물 마시기', trigger: { exceptDays: [6, 0] } });
    expect((await texts(cycle.userId))[0]).toContain('2시간마다(주말 빼고)');
    expect(cycle.out.text).not.toContain('주말에도');

    const meeting = '회식 빼고 일정 바뀌면 알려줘';
    for (const trigger of [{ type: 'calendar', when: 'changed', words: [], except: ['회식'] }, { type: 'calendar', when: 'changed', words: ['회식'] }]) {
      const made = await connected({ quotes: [meeting], trigger, action: 'notify' }, meeting);
      expect((await only(made.userId)).trigger).toEqual({ type: 'calendar', when: 'changed', words: [], except: ['회식'] });
    }
  });

  it('말로 보낸이·낱말·분·밤 알림·한 번을 고치고, 말에 없는 것은 받지 않는다', async () => {
    const words = '김대리 메일 오면 알려줘';
    const { userId } = await connected({ quotes: [words], trigger: { type: 'mail', from: ['김대리'] }, action: 'notify' }, words);
    await update(userId, '박과장 메일도 알려줘', { from: ['김대리', '박과장'] });
    expect(await only(userId)).toMatchObject({ title: '김대리, 박과장 메일', trigger: { type: 'mail', from: ['김대리', '박과장'] } });
    expect((await update(userId, '한 명 더 넣어줘', { from: ['김대리', '최부장'] })).ok).toBe(false);
    await update(userId, '김대리는 빼줘', { from: ['박과장'] });
    expect((await only(userId)).trigger).toMatchObject({ from: ['박과장'] });

    await update(userId, '밤에도 알려줘', { ringAtNight: true });
    await update(userId, '이제 한 번만 알려줘', { repeat: 'once' });
    expect((await only(userId)).options).toMatchObject({ ringAtNight: true, repeat: 'once' });
    // 약한 모델이 채워 넣은 기본값은 말에 없으면 바꾸지 않는다.
    await update(userId, '올 때마다 알려줘', { repeat: 'every', ringAtNight: false, from: [] });
    expect(await only(userId)).toMatchObject({ options: { ringAtNight: true, repeat: 'every' }, trigger: { from: ['박과장'] } });
    await update(userId, '밤에는 울리지 마', { ringAtNight: false });
    expect((await only(userId)).options).toMatchObject({ ringAtNight: false });

    const meeting = '회의 일정 1시간 전에 알려줘';
    const cal = await connected({ quotes: [meeting], trigger: { type: 'calendar', when: 'before', minutes: 60, words: ['회의'] }, action: 'notify' }, meeting);
    await update(cal.userId, '30분 전으로 바꿔', { minutes: 30 });
    await update(cal.userId, '주간 회의는 빼', { except: ['주간'] });
    expect(await only(cal.userId)).toMatchObject({ title: '회의 일정 미리 알림', trigger: { minutes: 30, words: ['회의'], except: ['주간'] } });
    expect((await texts(cal.userId)).length).toBeGreaterThan(0);
    expect(await rowsOf(cal.userId)).toHaveLength(1);
  });
});

describe('말에서 읽는 끝나는 때', () => {
  it('지켜보는 말이 뒤따르는 때만 분명하다', () => {
    expect(saidPeriod('내일 6시까지만 알려')).toEqual({ phrase: '내일 6시까지', clear: true });
    expect(saidPeriod('3분 동안만 확인해')).toEqual({ phrase: '3분 동안', clear: true });
    expect(saidPeriod('오후 6시까지 5분마다 메일 확인해')).toEqual({ phrase: '오후 6시까지', clear: true });
    expect(saidPeriod('6시까지 답장 온 메일 알려줘')).toEqual({ phrase: '6시까지', clear: false });
    for (const t of ['본문까지 요약해 줘', '2시간마다 알려줘', '3일 만에 온 답장']) expect(saidPeriod(t)).toBeNull();
  });

  it('할 일에 없는 말이나 조건을 붙인 이름은 쓰지 않는다', () => {
    const asked = '회의 자료 챙기라고 알려줘';
    expect(spokenTitle('회의 자료 챙기기', asked)).toBe('회의 자료 챙기기');
    for (const t of ['안 읽은 회의 자료', '회의 자료 3개', '회의 자료\n챙기기', 'https://a.example 회의', '「회의」', '회', '회의 자료 '.repeat(5), 3]) expect(spokenTitle(t, asked)).toBeUndefined();
    expect(spokenTitle('광고 메일', '광고 메일 빼고 알려줘')).toBeUndefined();
  });

  it('이름에서 때를 뺀다', () => {
    expect(withoutWhen('매주 월요일 9시에 주간 보고 쓰라고 알려줘')).toBe('주간 보고 쓰라고 알려줘');
    expect(withoutWhen('내일의 날씨 알려줘')).toBe('내일의 날씨 알려줘');
    expect(withoutWhen('매일 9시에')).toBe('매일 9시에');
  });
});

describe('취소표 지켜보기를 만든다', () => {
  let e: Env;
  let deps: FeatureDeps;
  beforeAll(async () => {
    e = await createEnv();
    deps = { db: e.t.db, redis: e.redis, now: () => at(START), connect: loadConnectSettings({}), queues: e.queues } as unknown as FeatureDeps;
  });
  afterAll(async () => {
    await e.close();
  });

  it('5분마다 보고, 한 번 나면 끝나며, 끝나는 때를 말하지 않으면 7일이다', async () => {
    const userId = await newSettingUser(e);
    const words = 'https://ticket.test/show/1 매진인데 취소표 나오면 알려줘';
    const { message } = await postMessage(e.t.db, e.redis, { userId, role: 'user', kind: 'text', body: { text: words } });
    const chat = (await automationChatTools(deps, { userId, messageId: message.id, userText: words, marks: NO_MARKS }, ['web']))!;
    const [made] = await chat.run([{ id: 'c1', name: 'create_automation', input: { quotes: ['매진인데 취소표 나오면 알려줘'], trigger: { type: 'web', url: 'https://ticket.test/show/1', watch: 'stock', seats: true }, action: 'notify' } }]);
    expect(made!.ok, made!.text).toBe(true);
    const [row] = await e.t.db.select().from(automations).where(eq(automations.userId, userId));
    expect(row!.trigger).toMatchObject({ seats: true });
    expect(row!.options).toMatchObject({ repeat: 'once', endsAt: new Date(at(START).getTime() + 7 * 24 * 60 * 60_000).toISOString() });
    const said = (await e.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId))).map((m) => (m.body as { text: string }).text).join('\n');
    expect(said).toContain('자리가 나면');
    expect(said).toContain('5분마다 확인');
  });
});
