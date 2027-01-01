// 번호 연락처(명세 15 §6·§9).
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { cards, pendingActions, phoneCalls, phonebookEntries, phonebookSyncs, users } from '@pickle/db';
import { insertPhoneRedial, insertRealPhoneCallCard, openPhonebookText, reaskRealPhone } from '@pickle/events';
import { appPair, bearer, createHarness, login, newInvite, newSession, TEST_ENV, type Harness } from './helpers.js';

type S = Awaited<ReturnType<typeof newSession>>;
interface Item {
  id: string;
  name: string;
  numbers: Array<{ number: string; label: string }>;
  alias: string | null;
  source: 'device' | 'manual';
}

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

const call = (s: S, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
const who = (id: string, name: string, number: string) => ({ id, name, numbers: [{ number, label: 'mobile' }] });
const list = async (s: S) => (await call(s, 'GET', '/v1/phonebook')).json() as { devices: Array<{ deviceId: string; count: number; current: boolean; syncedAt: string | null }>; items: Item[] };
const names = async (s: S) => (await list(s)).items.map((i) => i.name).sort();

async function begin(s: S, total: number, partial = false): Promise<string> {
  const r = await call(s, 'POST', '/v1/phonebook/syncs', { total, partial });
  expect(r.statusCode, r.body).toBe(200);
  return r.json<{ syncId: string }>().syncId;
}
const chunk = (s: S, syncId: string, contacts: object[], n = 0) => call(s, 'PUT', `/v1/phonebook/syncs/${syncId}/chunks/${n}`, { region: 'KR', contacts });
const end = (s: S, syncId: string) => call(s, 'POST', `/v1/phonebook/syncs/${syncId}/end`);
async function sync(s: S, contacts: object[], partial = false) {
  const syncId = await begin(s, contacts.length, partial);
  expect((await chunk(s, syncId, contacts)).statusCode).toBe(200);
  expect((await end(s, syncId)).statusCode).toBe(200);
}
/** 한 사용자의 두 기기. */
async function twoDevices(): Promise<[S, S]> {
  const sub = `pb-${randomUUID()}`;
  const redeem = async (inviteToken?: string): Promise<S> => {
    const { verifier, challenge } = appPair();
    const { ticket } = await login(h, { challenge, sub, ...(inviteToken ? { inviteToken } : {}) });
    const deviceId = randomUUID();
    const res = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: deviceId, model: 'Pixel', appVersion: '1.0' } } });
    return { ...(res.json() as S), deviceId };
  };
  const first = await redeem((await newInvite(h)).token);
  return [first, await redeem()];
}

describe('번호 연락처', () => {
  it('남에게 말해도 되는지는 「말하지 않음」이 기본이고, 주소록이 다 지워지면 기본으로 돌아간다', async () => {
    const [s] = await twoDevices();
    const share = async () => ((await call(s, 'GET', '/v1/phonebook')).json() as { peerShare: string }).peerShare;
    await sync(s, [who('1', '김민수', '010-1234-5678')]);
    expect(await share()).toBe('never');
    expect((await call(s, 'PATCH', '/v1/phonebook', { peerShare: 'friends' })).statusCode).toBe(400);
    expect((await call(s, 'PATCH', '/v1/phonebook', { peerShare: 'by_level' })).statusCode).toBe(204);
    expect(await share()).toBe('by_level');
    // 직접 넣은 사람이 남아도 휴대폰 연결을 끊으면 기본으로 돌아가고, 보내려던 답은 다시 본다.
    await call(s, 'POST', '/v1/phonebook/entries', { name: '직접 넣은 사람', numbers: [{ number: '010-0000-0000', label: 'mobile' }] });
    const version = async () => (await h.t.db.select({ v: users.shareVersion }).from(users).where(eq(users.id, s.user.id)))[0]!.v;
    const before = await version();
    await call(s, 'DELETE', `/v1/phonebook?deviceId=${s.deviceId}`);
    expect(await share()).toBe('never');
    expect(await version()).toBe(before + 1);
  });

  it('이름과 번호는 잠가 두고 서버가 잘라 저장한다', async () => {
    const s = await newSession(h);
    const numbers = Array.from({ length: 25 }, (_, i) => ({ number: `010-0000-${String(i).padStart(4, '0')}`, label: i ? 'x' : 'work', email: 'a@b.c' }));
    await sync(s, [{ id: 'k1', name: '가'.repeat(130), numbers, memo: '비밀' }, { id: 'k2', name: ' ', numbers: [{ number: '010' }] }, { id: 'k3', name: '번호 없음', numbers: [] }]);
    const rows = await h.t.db.select().from(phonebookEntries).where(eq(phonebookEntries.userId, s.user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.name).not.toContain('가');
    expect(rows[0]!.numbers).not.toContain('010-0000');
    expect(openPhonebookText({ secret: TEST_ENV.PHONEBOOK_KEY!, userId: s.user.id, field: 'name', sealed: rows[0]!.name })).toBe('가'.repeat(120));
    const [item] = (await list(s)).items;
    expect(item!.numbers).toHaveLength(20);
    expect(item!.numbers.slice(0, 2).map((n) => n.label)).toEqual(['work', 'mobile']);
    expect(item!.source).toBe('device');
  });

  it('끝까지 온 동기화만 휴대폰에서 없어진 사람을 지운다', async () => {
    const s = await newSession(h);
    await sync(s, [who('a', '하나', '01011111111'), who('b', '둘', '01022222222')]);
    const unfinished = await begin(s, 2);
    await chunk(s, unfinished, [who('a', '하나', '01011111111')]);
    expect(await names(s)).toEqual(['둘', '하나']);
    // 한 시간이 지난 동기화는 버린다.
    await h.t.db.update(phonebookSyncs).set({ createdAt: new Date(h.clock.now - 61 * 60_000) }).where(eq(phonebookSyncs.id, unfinished));
    expect((await end(s, unfinished)).statusCode).toBe(404);
    await sync(s, [who('a', '하나', '01011111111')], true);
    expect(await names(s)).toEqual(['둘', '하나']);
    await sync(s, [who('a', '하나', '01011111111')]);
    expect(await names(s)).toEqual(['하나']);
    expect(await h.t.db.select().from(phonebookSyncs).where(eq(phonebookSyncs.userId, s.user.id))).toHaveLength(1);
  });

  it('둘째 기기는 첫 기기의 것을 지우지 않고, 끊으면 그 기기 것만 지운다', async () => {
    const [s, t] = await twoDevices();
    await sync(s, [who('a', '하나', '010-1111-1111'), who('b', '둘', '01022222222')]);
    await call(s, 'POST', '/v1/phonebook/entries', { name: '직접', numbers: [{ number: '01033333333' }] });
    await sync(t, [who('z', '하나', '01011111111')]);
    const before = await list(s);
    expect(before.items.map((i) => i.name).sort()).toEqual(['둘', '직접', '하나']);
    expect(before.devices.map((d) => [d.deviceId, d.count, d.current]).sort()).toEqual([[s.deviceId, 2, true], [t.deviceId, 1, false]].sort());

    expect((await call(t, 'DELETE', `/v1/phonebook?deviceId=${s.deviceId}`)).statusCode).toBe(204);
    expect(await h.t.db.select().from(phonebookEntries).where(eq(phonebookEntries.deviceId, s.deviceId))).toHaveLength(0);
    expect(await names(s)).toEqual(['직접', '하나']);
    expect((await list(s)).devices.map((d) => d.deviceId)).toEqual([t.deviceId]);
  });

  it('앱에서 지운 사람은 다시 불러와도 되살아나지 않고, 직접 추가하면 풀린다', async () => {
    const s = await newSession(h);
    await sync(s, [who('a', '하나', '01011111111'), who('b', '둘', '01022222222')]);
    const one = (await list(s)).items.find((i) => i.name === '하나')!;
    expect((await call(s, 'DELETE', `/v1/phonebook/entries/${one.id}`)).statusCode).toBe(204);
    await sync(s, [who('a', '하나', '010-1111-1111'), who('b', '둘', '01022222222')]);
    expect(await names(s)).toEqual(['둘']);
    await call(s, 'POST', '/v1/phonebook/entries', { name: '하나', numbers: [{ number: '01011111111' }] });
    await sync(s, [who('a', '하나', '01011111111'), who('b', '둘', '01022222222')]);
    expect((await list(s)).items.filter((i) => i.name === '하나')).toHaveLength(1);
  });

  it('직접 추가한 사람만 고친다', async () => {
    const s = await newSession(h);
    await sync(s, [who('a', '하나', '01011111111')]);
    const imported = (await list(s)).items[0]!;
    expect((await call(s, 'PATCH', `/v1/phonebook/entries/${imported.id}`, { name: '바꿈' })).statusCode).toBe(409);
    const id = (await call(s, 'POST', '/v1/phonebook/entries', { name: '둘', numbers: [{ number: '01022222222' }] })).json<{ id: string }>().id;
    expect((await call(s, 'PATCH', `/v1/phonebook/entries/${id}`, { name: '셋' })).statusCode).toBe(204);
    const got = (await call(s, 'GET', `/v1/phonebook/entries?ids=${id},x`)).json<{ items: Item[] }>().items;
    expect(got.map((i) => [i.name, i.numbers[0]!.number])).toEqual([['셋', '01022222222']]);
    expect((await call(s, 'POST', '/v1/phonebook/entries', { name: '번호 없음', numbers: [{ number: '없음' }] })).statusCode).toBe(400);
    // 남의 것은 보이지 않는다.
    const other = await newSession(h);
    expect((await call(other, 'GET', `/v1/phonebook/entries?ids=${id}`)).json<{ items: Item[] }>().items).toEqual([]);
    expect((await call(other, 'DELETE', `/v1/phonebook/entries/${id}`)).statusCode).toBe(404);
  });

  it('끊으면 그 사람의 확인 카드를 만료시키고 번호를 지운다', async () => {
    const s = await newSession(h);
    await sync(s, [who('a', '하나', '01011111111')]);
    const entry = (await list(s)).items[0]!;
    const [phone] = await h.t.db
      .insert(phoneCalls)
      .values({ userId: s.user.id, practice: false, label: '하나', purpose: '안부', kind: 'ask', number: '01011111111', numberSource: 'user', numberHash: 'h', phonebookEntryId: entry.id, status: 'awaiting_approval' })
      .returning();
    await h.t.db.transaction((tx) => insertRealPhoneCallCard(tx, { userId: s.user.id, phoneCallId: phone!.id, now: new Date(h.clock.now) }));
    await call(s, 'DELETE', `/v1/phonebook?deviceId=${s.deviceId}`);
    const [after] = await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phone!.id));
    expect(after).toMatchObject({ status: 'cancelled', number: null, numberHash: null, label: '' });
    const [action] = await h.t.db.select().from(pendingActions).where(eq(pendingActions.userId, s.user.id));
    expect(action!.state).toBe('expired');
    const [card] = await h.t.db.select().from(cards).where(eq(cards.userId, s.user.id));
    expect(JSON.stringify(card)).not.toContain('하나');
  });

  it('다시 묻는 전화 카드도 연락처를 따라가 함께 닫히고 번호가 지워진다', async () => {
    const s = await newSession(h);
    await sync(s, [who('a', '하나', '01011111111')]);
    const entry = (await list(s)).items[0]!;
    const userId = s.user.id;
    const now = new Date(h.clock.now);
    const mine = () => h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId));
    const [queued] = await h.t.db
      .insert(phoneCalls)
      .values({ userId, practice: false, label: '하나', purpose: '안부', kind: 'ask', number: '01011111111', numberSource: 'phonebook', numberHash: 'h', phonebookEntryId: entry.id, status: 'queued', queuedAt: now })
      .returning();
    const plan = { monthlyMinutes: 50, perDay: 3, planName: '요금제', billingAnchor: null, lines: 2 };
    expect(await reaskRealPhone({ db: h.t.db, redis: h.redis }, { phoneCallId: queued!.id, userId, now, text: '다시 여쭤요', plan })).toBe(true);
    const asked = (await mine()).find((c) => c.status === 'awaiting_approval')!;
    const again = await h.t.db.transaction((tx) => insertPhoneRedial(tx, { userId, phone: asked, answer: '그렇게 해요', at: now }));
    const [latest] = await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, again.phoneCallId));
    expect(latest).toMatchObject({ phonebookEntryId: entry.id, status: 'awaiting_approval' });
    await call(s, 'DELETE', `/v1/phonebook/entries/${entry.id}`);
    const after = (await mine()).find((c) => c.id === again.phoneCallId);
    expect(after).toMatchObject({ status: 'cancelled', number: null, numberHash: null, label: '' });
    const actions = await h.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
    expect(actions.every((a) => a.state !== 'open' && (a.payload as { phonebookId?: string }).phonebookId === entry.id)).toBe(true);
  });

  it('10,000명을 넘기지 않고, 넘친 동기화는 지우지 않는다', async () => {
    const s = await newSession(h);
    await sync(s, [who('old', '옛사람', '01000000000')]);
    const filler = Array.from({ length: 9_998 }, () => ({ userId: s.user.id, name: 'x', numbers: 'x' }));
    for (let i = 0; i < filler.length; i += 3_000) await h.t.db.insert(phonebookEntries).values(filler.slice(i, i + 3_000));
    const syncId = await begin(s, 2);
    expect((await chunk(s, syncId, [who('a', '하나', '01011111111'), who('b', '둘', '01022222222')])).json()).toEqual({ capped: false });
    await h.t.db.insert(phonebookEntries).values({ userId: s.user.id, name: 'x', numbers: 'x' });
    expect((await chunk(s, syncId, [who('c', '셋', '01033333333')], 1)).json()).toEqual({ capped: true });
    expect((await end(s, syncId)).json()).toMatchObject({ capped: true });
    expect((await call(s, 'POST', '/v1/phonebook/entries', { name: '넷', numbers: [{ number: '01044444444' }] })).statusCode).toBe(409);
    expect((await h.t.db.select().from(phonebookEntries).where(eq(phonebookEntries.externalId, 'old'))).length).toBe(1);
  });

  it('조각은 1,000명·2MiB 까지다', async () => {
    const s = await newSession(h);
    const syncId = await begin(s, 1_001);
    expect((await chunk(s, syncId, Array.from({ length: 1_001 }, (_, i) => who(`${i}`, 'n', '010')))).statusCode).toBe(400);
    expect((await chunk(s, syncId, [{ id: 'a', name: 'n', numbers: [], junk: 'x'.repeat(2 * 1024 * 1024) }])).statusCode).toBe(413);
  });

  it('불러오기가 끝나면 채팅의 연결 카드를 닫는다', async () => {
    const s = await newSession(h);
    const [a] = await h.t.db.insert(pendingActions).values({ userId: s.user.id, kind: 'connect', payload: { provider: 'phonebook' } }).returning();
    await sync(s, [who('1', '홍길동', '010-1111-2222')]);
    expect((await h.t.db.select().from(pendingActions).where(eq(pendingActions.id, a!.id)))[0]!.state).toBe('done');
  });

  it('이름·번호를 로그에 남기지 않는다', async () => {
    const s = await newSession(h);
    const seen: string[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => void seen.push(JSON.stringify(a))));
    await sync(s, [who('a', '로그에없어야', '01098765432')]);
    await call(s, 'DELETE', `/v1/phonebook?deviceId=${s.deviceId}`);
    for (const spy of spies) spy.mockRestore();
    expect(seen.join()).not.toMatch(/로그에없어야|01098765432/);
  });

  it('키가 없는 서버에서는 404 다', async () => {
    const off = await createHarness({ phonebookKey: null });
    const s = await newSession(off);
    expect((await off.app.inject({ method: 'GET', url: '/v1/phonebook', headers: bearer(s) })).statusCode).toBe(404);
    await off.close();
  });
});
