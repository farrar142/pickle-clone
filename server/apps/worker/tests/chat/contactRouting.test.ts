// 전화 부탁의 길, 작업의 문맥, 넘기는 이력. 모델은 목 모델.
import { and, asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { automations, calls, messages, permissionRequests, phoneCalls, pickles, schedules, tasks, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadCallSettings, loadConnectSettings } from '@pickle/protocol';
import { StubVoiceGateway } from '@pickle/voice/testing';
import { automationFeature } from '../../src/automation/feature.js';
import type { Features } from '@pickle/core/base/feature.js';
import { scheduledListFeature } from '@pickle/core/chat/scheduledList.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { runTask, type Handoff } from '../../src/run/task.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';

const call = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice',
};
const queues = { phone: { add: async () => undefined as never }, voice: { add: async () => undefined as never } } as never as Env['queues'];

type Calls = Array<{ id: string; name: string; input: unknown }>;
let replies: Array<Calls | string> = [];
const scripted = scriptedRouter(() => {
  const r = replies.shift() ?? '';
  return typeof r === 'string' ? textReply(r) : toolReply(r, '지금 해 드릴게요');
});

let e: Env;
let on: Features;
let off: Features;
const now = () => new Date('2026-12-23T03:00:00Z');
const enqueued: string[] = [];
const computerQueue = { enqueue: async (taskId: string) => void enqueued.push(taskId) };

beforeAll(async () => {
  e = await createEnv();
  const deps = { db: e.t.db, redis: e.redis, now, router: scripted.router, queues: e.queues, connect: loadConnectSettings({}), push: undefined as never };
  const base = [scheduleToolsFeature, scheduledListFeature];
  on = { list: [...base, phoneFeature({ settings: loadCallSettings(call), queues, gateway: new StubVoiceGateway() })], deps };
  off = { list: base, deps };
});
afterAll(() => e.close());
beforeEach(async () => {
  enqueued.length = scripted.seen.length = 0;
  await e.t.db.update(calls).set({ status: 'ended' });
});

async function newUser(): Promise<string> {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
  await e.t.db.update(pickles).set({ autonomy: 'ask_always' }).where(eq(pickles.userId, userId));
  return userId;
}
const post = async (userId: string, role: 'user' | 'pickle', text: string, clientId: string = crypto.randomUUID()) =>
  (await postMessage(e.t.db, e.redis, { userId, role, kind: 'text', body: { text }, clientId })).message.id;
async function say(userId: string, text: string, features: Features, ...script: Array<Calls | string>) {
  replies = script;
  const id = await post(userId, 'user', text);
  await createTurnRunner(scripted.router, { features, computerQueue, now })({ db: e.t.db, redis: e.redis }, userId, id);
}
const bubbles = async (userId: string) =>
  (await e.t.db.select({ body: messages.body }).from(messages).where(and(eq(messages.userId, userId), eq(messages.role, 'pickle'), eq(messages.kind, 'text'))).orderBy(asc(messages.seq))).map((m) => (m.body as { text: string }).text);
const tasksOf = (userId: string) => e.t.db.select().from(tasks).where(eq(tasks.userId, userId));
const phonesOf = (userId: string) => e.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId));

const open: Calls = [{ id: 'b1', name: 'browser_open', input: { url: 'https://search.naver.com/search.naver?query=치과' } }];
const permission = (title: string): Calls => [{ id: 'a1', name: 'ask_permission', input: { emoji: '📞', title, rows: [{ label: '상대', value: '치과' }], options: [{ label: '진행하기', declines: false }, { label: '하지 않기', declines: true }] } }];
const phone: Calls = [{ id: 'p1', name: 'phone_call', input: { contact: '치과', purpose: '진료 예약', quote: '전화 예약해줘' } }];

describe('전화 부탁', () => {
  it.each([['browser_open', open], ['ask_permission', permission('치과 전화 예약')]])('%s 로 가면 작업을 만들지 않고 phone_call 을 쓰게 돌려준다', async (_n, wrong) => {
    const userId = await newUser();
    await say(userId, '치과에 전화 예약해줘', on, wrong, phone);
    expect(await tasksOf(userId)).toEqual([]);
    expect(await phonesOf(userId)).toHaveLength(1);
    expect(scripted.seen[1]!.json).toContain('phone_call 을 부른다');
    expect(await bubbles(userId)).not.toContain('지금 해 드릴게요');
  });

  it('말에 전화가 없어도 전화 걸기 카드는 작업이 되지 않는다', async () => {
    const userId = await newUser();
    await say(userId, '다시 해 줘', on, permission('치과에 전화 걸기'), phone);
    expect(await tasksOf(userId)).toEqual([]);
    expect(await phonesOf(userId)).toHaveLength(1);
  });

  it('통화 기능이 꺼진 서버에서는 카드 없이 못 한다고 말한다', async () => {
    const userId = await newUser();
    await say(userId, '치과에 전화 예약해줘', off, permission('치과 전화 예약'), '전화는 걸 수 없어요.');
    expect(await tasksOf(userId)).toEqual([]);
    expect(scripted.seen[0]!.system).toContain('전화는 걸 수 없습니다');
    expect(await bubbles(userId)).toEqual(['전화는 걸 수 없어요.']);
  });

  it('모델이 끝까지 작업 도구만 불러도 작업 없이 고정 글로 끝난다', async () => {
    const userId = await newUser();
    await say(userId, '치과에 전화해 줘', off, open, open, open);
    expect(await tasksOf(userId)).toEqual([]);
    expect(await bubbles(userId)).toEqual(['전화는 걸 수 없어요.']);
  });

  const timed = (said: string): Calls => [{ id: 's1', name: 'create_schedule', input: { quotes: [said], rule: { every: 'once', date: '2026-12-24', time: '09:00' } } }];
  const everyDay: Calls = [{ id: 'm1', name: 'create_automation', input: { quotes: ['치과에 전화해 줘'], trigger: { type: 'cycle', every: 'weekdays', time: '09:00' }, action: 'task' } }];

  it.each([
    ['예약', '내일 9시에 치과에 전화해 줘', timed('치과에 전화해 줘')],
    ['자동화', '매일 9시에 치과에 전화해 줘', everyDay],
  ])('때를 정한 전화 부탁은 %s으로 만들지 않는다', async (_n, said, wrong) => {
    const userId = await newUser();
    await say(userId, said, { list: [...on.list, automationFeature({ enabled: true, watchers: [] })], deps: on.deps }, wrong, '정한 때에 전화를 걸 수는 없어요.');
    expect(await e.t.db.select().from(schedules).where(eq(schedules.userId, userId))).toEqual([]);
    expect(await e.t.db.select().from(automations).where(eq(automations.userId, userId))).toEqual([]);
    expect(scripted.seen[1]!.json).toContain('전화는 예약·자동화 작업으로 만들지 않는다');
    expect(await bubbles(userId)).toEqual(['정한 때에 전화를 걸 수는 없어요.']);
  });

  it('때가 되면 전화하라고 알려 달라는 말은 예약이 된다', async () => {
    const userId = await newUser();
    await say(userId, '내일 9시에 치과에 전화 걸라고 알려 줘', on, timed('치과에 전화 걸라고 알려 줘'), '');
    expect(await e.t.db.select().from(schedules).where(eq(schedules.userId, userId))).toHaveLength(1);
  });

  it('전화번호를 찾아 달라는 말은 작업이 된다', async () => {
    const userId = await newUser();
    await say(userId, '치과 전화번호 찾아 줘', on, open);
    expect(await tasksOf(userId)).toHaveLength(1);
  });
});

describe('작업', () => {
  const computer = new FakeComputer();
  const run = (taskId: string, features: Features) => runTask({ db: e.t.db, redis: e.redis, router: scripted.router, computer, features, permission: { maxHolding: 100, slots: 101 } }, taskId);

  it.each([['치과 전화 예약'], ['친구에게 문자 보내기']])('할 수 없는 「%s」에는 허락 카드를 띄우지 않는다', async (title) => {
    const userId = await newUser();
    const { taskId } = await seedTask(e, userId, permission(title));
    replies = ['할 수 없는 일이에요.'];
    await run(taskId, on);
    expect(await e.t.db.select().from(permissionRequests).where(eq(permissionRequests.taskId, taskId))).toEqual([]);
    expect(scripted.seen[0]!.json).toContain('카드를 띄우지 않았다');
  });

  it('만들어 둔 알림을 보고, 알림이 없는 기능이라고 듣지 않는다', async () => {
    const userId = await newUser();
    await say(userId, '매일 8시에 날씨 알려 줘', on, [{ id: 's1', name: 'create_schedule', input: { quotes: ['날씨 알려 줘'], rule: { every: 'daily', time: '08:00' } } }], '');
    scripted.seen.length = 0;
    const { taskId } = await seedTask(e, userId, open);
    replies = ['다 봤어요.'];
    await run(taskId, on);
    const system = scripted.seen.at(-1)!.system;
    expect(system).toContain('지금 켜 둔 예약·자동화: 「날씨 알려 줘」');
    expect(system).not.toMatch(/알림[^.\n]*은 아직 연결되어 있지 않/);
  });
});

describe('넘기는 이력', () => {
  it('대화 이력 창 밖으로 밀린 앞의 답도 작업에 간다', async () => {
    const userId = await newUser();
    await post(userId, 'user', '카페 세 곳 알려 줘');
    await post(userId, 'pickle', '가람 카페, 나루 카페, 다솜 카페예요.', `turn:${crypto.randomUUID()}`);
    for (let i = 0; i < 20; i += 1) {
      await post(userId, 'user', `잡담 ${i}`);
      await post(userId, 'pickle', `대답 ${i}`, `turn:${crypto.randomUUID()}`);
    }
    await say(userId, '카페 세 곳을 표로 정리한 문서 파일 만들어줘', on, [{ id: 'f1', name: 'file_write', input: { path: '카페.md', content: '표' } }]);
    const [t] = await tasksOf(userId);
    const handed = JSON.stringify((t!.handoff as Handoff).messages);
    expect(handed).toContain('나루 카페');
    expect(handed).toContain('다솜 카페');
  });
});

