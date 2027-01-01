import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { events, messages, pickles, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { AUTONOMY_OPTIONS } from '@pickle/protocol';
import { handleChatJob } from '@pickle/core/chat/chat.js';
import { recoverSetups, runSetup } from '../src/setup.js';
import { startWorkers, type Workers } from '../src/workers.js';
import { collectEvents, createEnv, newSettingUser, type Env } from './helpers.js';

let e: Env;
let workers: Workers;
const provisioned: string[] = [];

beforeAll(async () => {
  e = await createEnv();
  workers = startWorkers({ db: e.t.db, redis: e.redis, prefix: e.prefix, workspace: { ensure: async (id) => void provisioned.push(id) } });
});
afterAll(async () => {
  await workers.close();
  await e.close();
});

const textsOf = async (userId: string) =>
  (await e.t.db.select().from(messages).where(eq(messages.userId, userId)).orderBy(messages.seq)).map((m) => ({ kind: m.kind, body: m.body as Record<string, unknown> }));

describe('세팅 작업', () => {
  it('큐에 넣으면 소개 말풍선들·3택이 이벤트로 나오고 pickle.ready 가 뒤따르며 readyAt·단계가 채워진다', async () => {
    const userId = await newSettingUser(e, '지은');
    const c = await collectEvents(e, userId);
    await e.queues.setupQueue.enqueue(userId);
    await c.until(() => c.got.find((g) => g.type === 'pickle.ready'));

    const created = c.got.filter((g) => g.type === 'message.created').map((g) => (g.payload as { message: { kind: string; body: Record<string, unknown> } }).message);
    expect(created.map((m) => m.kind)).toEqual(['text', 'text', 'choice']);
    expect(created[0]!.body.text).toBe('안녕하세요! 저는 단순한 어시스턴트가 아니라, 직접 일을 처리하는 지은님의 에이전트예요.');
    expect(created[2]!.body).toMatchObject({ purpose: 'autonomy', options: AUTONOMY_OPTIONS });
    // 번호는 1부터 빈틈 없이, pickle.ready 가 마지막
    const ids = c.got.filter((g) => g.id !== undefined).map((g) => g.id);
    expect(ids).toEqual([1, 2, 3, 4]);
    expect(c.got.filter((g) => g.id !== undefined).at(-1)!.type).toBe('pickle.ready');

    const [p] = await e.t.db.select().from(pickles).where(eq(pickles.userId, userId));
    expect(p!.readyAt).toBeInstanceOf(Date);
    const [u] = await e.t.db.select().from(users).where(eq(users.id, userId));
    expect(u!.onboardingStep).toBe('autonomy');
    expect(provisioned).toContain(userId);
    // 말풍선을 쓰는 동안 「쓰는 중」이 떴다가 사라졌다(번호 없음)
    const statuses = c.got.filter((g) => g.type === 'status.changed');
    expect(statuses.map((s) => (s.payload as { text: string | null }).text)).toEqual(['쓰는 중', null]);
    expect(statuses.every((s) => s.id === undefined)).toBe(true);
  });

  it('정지한 계정의 세팅 job 은 버리지 않고 끝낸다', async () => {
    const userId = await newSettingUser(e);
    await e.t.db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, userId));
    const c = await collectEvents(e, userId);
    await e.queues.setupQueue.enqueue(userId);
    await c.until(() => c.got.find((g) => g.type === 'pickle.ready'));
  });

  it('다시 돌려도 말풍선·pickle.ready 가 겹치지 않는다', async () => {
    const userId = await newSettingUser(e);
    const deps = { db: e.t.db, redis: e.redis, workspace: { ensure: async () => {} } };
    await runSetup(deps, userId);
    await runSetup(deps, userId);
    expect(await textsOf(userId)).toHaveLength(3);
    const evs = await e.t.db.select().from(events).where(eq(events.userId, userId));
    expect(evs.filter((x) => x.type === 'pickle.ready')).toHaveLength(1);
  });

  it('중간에 죽은 세팅(말풍선만 나가고 준비 전)을 이어서 끝낸다', async () => {
    const userId = await newSettingUser(e);
    await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'text', body: { text: 'x' }, clientId: 'setup:intro:0' });
    await runSetup({ db: e.t.db, redis: e.redis, workspace: { ensure: async () => {} } }, userId);
    const msgs = await textsOf(userId);
    expect(msgs).toHaveLength(3);
    expect(msgs[0]!.body.text).toBe('x'); // 이미 나간 말풍선은 그대로
    const [u] = await e.t.db.select().from(users).where(eq(users.id, userId));
    expect(u!.onboardingStep).toBe('autonomy');
  });

  it('시작 때 세팅 단계에 멈춘 사용자만 다시 줄 세운다', async () => {
    const stuck = await newSettingUser(e);
    const [other] = await e.t.db.insert(users).values({ onboardingStep: 'done' }).returning({ id: users.id });
    const queued: string[] = [];
    await recoverSetups(e.t.db, async (id) => void queued.push(id));
    expect(queued).toContain(stuck);
    expect(queued).not.toContain(other!.id);
  });
});

describe('3택 확인', () => {
  it('고른 값에 맞는 확인 말풍선이 한 번만 나간다', async () => {
    const userId = await newSettingUser(e);
    const c = await collectEvents(e, userId);
    const choiceMsg = (await postMessage(e.t.db, e.redis, { userId, role: 'pickle', kind: 'choice', body: { purpose: 'autonomy', options: [] } })).message;
    await e.queues.chatQueue.enqueueChoiceConfirm(userId, choiceMsg.id, 'ask_irreversible');
    const ev = await c.until(() => c.got.find((g) => g.type === 'message.created' && (g.payload as { message: { role: string } }).message.role === 'pickle' && g.id! > 1));
    const text = (ev.payload as { message: { body: { text: string } } }).message.body.text;
    expect(text.startsWith('좋아요! 앞으로')).toBe(true);
    expect(text).toContain('되돌리기 힘든 일은 꼭 먼저 여쭤볼게요');
    // 같은 확인 작업이 겹쳐 돌아도 말풍선은 하나(고정 clientId)
    const job = { kind: 'choice-confirm', userId, messageId: choiceMsg.id, choiceId: 'ask_irreversible' } as const;
    await handleChatJob({ db: e.t.db, redis: e.redis }, job);
    const confirms = (await textsOf(userId)).filter((m) => typeof m.body.text === 'string' && (m.body.text as string).startsWith('좋아요!'));
    expect(confirms).toHaveLength(1);
  });
});
