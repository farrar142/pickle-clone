// 확인 카드의 승인·닫기(명세 06 §11). 넣는 것은 worker 몫이라 여기서는 작업이 들어가는 것까지.
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, pendingActions, schedules, users } from '@pickle/db';
import { insertCard } from '@pickle/events';
import { CALENDAR_ADD_CARD_REF, loadConnectSettings, OFFER_CARD_REF } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
const jobs: unknown[] = [];

beforeAll(async () => {
  h = await createHarness({}, {
    connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate', PUBLIC_BASE_URL: 'https://pickle.test', GOOGLE_CLIENT_ID: 'c' }),
    connectQueue: { add: (async (_n: string, data: unknown) => void jobs.push(data)) as never },
  });
});
afterAll(() => h.close());

type Session = Awaited<ReturnType<typeof newSession>>;
const answer = (s: Session, id: string, verb: 'approve' | 'dismiss', version: number) =>
  h.app.inject({ method: 'POST', url: `/v1/actions/${id}/${verb}`, headers: bearer(s), payload: { version } });

async function action(s: Session, kind: 'calendar_add' | 'calendar_delete' | 'connect' | 'mail_change' | 'mail_send' = 'calendar_add', payload: object = { connectionId: 'c1' }) {
  const [a] = await h.t.db.insert(pendingActions).values({ userId: s.user.id, kind, payload, expiresAt: new Date(h.clock.now + 60_000) }).returning();
  await h.t.db.transaction((tx) => insertCard(tx, { userId: s.user.id, actionId: a!.id, bundleRef: CALENDAR_ADD_CARD_REF, state: { actionId: a!.id, version: 0, status: 'open', statusText: null } }));
  return a!.id;
}
const row = async (id: string) => (await h.t.db.select().from(pendingActions).where(eq(pendingActions.id, id)))[0]!;
const shown = async (id: string) => (await h.t.db.select().from(cards).where(eq(cards.actionId, id)))[0]!.state;

describe('/v1/actions', () => {
  it('휴대폰 일정 카드는 그 휴대폰에서만 누르고, 거두는 것은 어디서나 한다', async () => {
    const s = await newSession(h);
    const elsewhere = await action(s, 'calendar_delete', { device: { deviceId: randomUUID() } });
    jobs.length = 0;
    const refused = await answer(s, elsewhere, 'approve', 0);
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'other_device']);
    expect((await row(elsewhere)).state).toBe('open');
    expect((await answer(s, elsewhere, 'dismiss', 0)).statusCode).toBe(204);
    expect(await shown(elsewhere)).toMatchObject({ status: 'dismissed', statusText: '지우지 않았어요' });

    const here = await action(s, 'calendar_delete', { device: { deviceId: s.deviceId } });
    expect((await answer(s, here, 'approve', 0)).statusCode).toBe(204);
    expect((await answer(s, here, 'approve', 0)).statusCode).toBe(409);
    expect(jobs).toEqual([{ kind: 'calendar_add', userId: s.user.id, actionId: here }]);
  });

  it('두 번 눌러도 작업은 하나고, 실패한 것은 새 version 으로 다시 누른다', async () => {
    const s = await newSession(h);
    const id = await action(s);
    jobs.length = 0;
    expect((await answer(await newSession(h), id, 'approve', 0)).statusCode).toBe(404);
    expect((await answer(s, id, 'approve', 0)).statusCode).toBe(204);
    expect((await answer(s, id, 'approve', 0)).statusCode).toBe(409);
    expect(jobs).toEqual([{ kind: 'calendar_add', userId: s.user.id, actionId: id }]);
    expect(await row(id)).toMatchObject({ state: 'approved', version: 1, payload: { connectionId: 'c1', approvedAt: new Date(h.clock.now).toISOString() } });
    expect(await shown(id)).toMatchObject({ status: 'approved', version: 1 });

    await h.t.db.update(pendingActions).set({ state: 'failed', version: 2 }).where(eq(pendingActions.id, id));
    expect((await answer(s, id, 'approve', 2)).statusCode).toBe(204);
    expect(jobs).toHaveLength(2);
  });

  it('닫으면 넣지 않고, 시간이 지난 것은 만료로 닫는다. 연결 카드는 「나중에」만 받는다', async () => {
    const s = await newSession(h);
    const closed = await action(s);
    jobs.length = 0;
    expect((await answer(s, closed, 'dismiss', 0)).statusCode).toBe(204);
    expect((await answer(s, closed, 'approve', 1)).statusCode).toBe(409);
    expect(await shown(closed)).toMatchObject({ status: 'dismissed', statusText: '일정에 넣지 않았어요' });

    const failed = await action(s);
    await h.t.db.update(pendingActions).set({ state: 'failed' }).where(eq(pendingActions.id, failed));
    expect((await answer(s, failed, 'dismiss', 0)).statusCode).toBe(204);
    expect(await shown(failed)).toMatchObject({ status: 'dismissed', statusText: '일정에 넣지 않았어요' });

    const late = await action(s);
    h.clock.now += 60_000;
    expect((await answer(s, late, 'approve', 0)).statusCode).toBe(409);
    expect((await row(late)).state).toBe('expired');
    expect(await shown(late)).toMatchObject({ status: 'expired', version: 1 });
    h.clock.now -= 60_000;

    const connect = await action(s, 'connect');
    expect((await answer(s, connect, 'approve', 0)).statusCode).toBe(404);
    expect((await answer(s, connect, 'dismiss', 0)).statusCode).toBe(204);
    expect((await row(connect)).state).toBe('dismissed');
    expect(await shown(connect)).toMatchObject({ statusText: '닫았어요' });
    expect(jobs).toEqual([]);
  });

  it('메일 카드를 다시 누를 때 뺀 줄이 없으면 앞의 것이 남지 않는다', async () => {
    const s = await newSession(h);
    const id = await action(s, 'mail_change', { connectionId: 'c1', items: [{ key: '0-0' }, { key: '0-1' }], exclude: ['0-1'] });
    await h.t.db.update(pendingActions).set({ state: 'failed' }).where(eq(pendingActions.id, id));
    expect((await answer(s, id, 'approve', 0)).statusCode).toBe(204);
    expect((await row(id)).payload).toMatchObject({ exclude: [] });
  });

  it('메일 보내기 카드: 받는 사람을 골라야 하는 카드는 보인 주소 중 하나를 골라야 받는다', async () => {
    const s = await newSession(h);
    const id = await action(s, 'mail_send', { connectionId: 'c1', to: [], choice: { field: 'to', options: ['a@example.com', 'b@example.com'] } });
    const approve = (pick?: string) => h.app.inject({ method: 'POST', url: `/v1/actions/${id}/approve`, headers: bearer(s), payload: { version: 0, pick } });
    jobs.length = 0;
    expect((await approve()).statusCode).toBe(400);
    expect((await approve('c@example.com')).statusCode).toBe(400);
    expect((await row(id)).state).toBe('open');
    expect((await approve('b@example.com')).statusCode).toBe(204);
    expect((await row(id)).payload).toMatchObject({ pick: 'b@example.com' });
    expect(jobs).toEqual([{ kind: 'mail_send', userId: s.user.id, actionId: id }]);
  });

  it('권하는 카드: 고른 시각으로 받고, 다시 눌러도 예약은 하나다', async () => {
    const s = await newSession(h);
    await h.t.db.update(users).set({ briefingState: 'offered' }).where(eq(users.id, s.user.id));
    const [a] = await h.t.db.insert(pendingActions).values({ userId: s.user.id, kind: 'automation_offer', payload: { offer: 'briefing' } }).returning();
    await h.t.db.transaction((tx) => insertCard(tx, { userId: s.user.id, actionId: a!.id, bundleRef: OFFER_CARD_REF, state: { actionId: a!.id, version: 0, text: 't', status: 'open', statusText: null } }));
    const accept = () => h.app.inject({ method: 'POST', url: `/v1/actions/${a!.id}/approve`, headers: bearer(s), payload: { version: 0, time: '07:30' } });
    expect((await accept()).statusCode).toBe(204);
    expect((await accept()).statusCode).toBe(409);
    expect(await h.t.db.select({ rule: schedules.rule }).from(schedules).where(eq(schedules.userId, s.user.id))).toEqual([{ rule: { every: 'daily', time: '07:30' } }]);
    expect(await shown(a!.id)).toMatchObject({ status: 'done', requestId: a!.id });
  });
});
