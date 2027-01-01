// 주소록 맞추기(명세 17 §5). 문자는 보내지 않고, 맞추기 job 은 시험이 바로 돌린다. 번호는 모두 가짜다.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blocks, contacts, devices, messages, neverItems, peerErrands, phonebookDeleted, phonebookEntries, phonebookProbes, phonebookUnlinked, pickles, sessions, users, verifiedPhones } from '@pickle/db';
import { matchPhonebook, phoneMatchHash, sealVerifiedNumber, sweepPhonebook, type PhonebookMatchDeps } from '@pickle/events';
import type { PhonebookMatchJob } from '@pickle/queues';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

describe('주소록 맞추기', () => {
  let h: Harness;
  let deps: PhonebookMatchDeps;
  const jobs: PhonebookMatchJob[] = [];
  const sent: string[] = [];
  let seq = 0;
  /** 시험마다 다른 가짜 번호. */
  const fake = () => `0100000${String(++seq).padStart(4, '0')}`;

  beforeAll(async () => {
    h = await createHarness(
      { sms: { provider: 'stub', dailyCap: 1000, monthlyCap: 10000 } },
      { smsSender: { send: async (_to, text) => (sent.push(text), { ok: true, id: 'x' }) }, phonebookQueue: { add: async (_name, job) => (jobs.push(job), undefined as never) } },
    );
    deps = {
      secret: h.config.phonebookKey!,
      db: h.t.db,
      redis: h.redis,
      now: () => new Date(h.clock.now),
      transport: { deliver: async () => {} },
      tasks: { create: async () => {}, cancel: async () => {} },
    };
  });
  afterAll(async () => h.close());

  const drain = async () => {
    while (jobs.length) await matchPhonebook(deps, jobs.shift()!);
  };

  /** 새 계정. `number` 를 주면 인증한 것으로 적는다. */
  const person = async (name: string, o: { number?: string; discoverable?: boolean } = {}) => {
    const s = await newSession(h);
    const id = s.user.id;
    await h.t.db.update(users).set({ name }).where(eq(users.id, id));
    if (o.number) await h.t.db.insert(verifiedPhones).values({ userId: id, numberHash: phoneMatchHash(deps.secret, o.number), record: sealVerifiedNumber({ secret: deps.secret, userId: id, number: o.number }), discoverable: o.discoverable ?? true });
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const r = await h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
      return { status: r.statusCode, body: r.body ? r.json() : null };
    };
    const save = async (bookName: string, ...numbers: string[]) => {
      const r = await call('POST', '/v1/phonebook/entries', { name: bookName, numbers: numbers.map((number) => ({ number, label: 'mobile' })) });
      expect(Object.keys(r.body)).toEqual(['id']);
      await drain();
      return r.body.id as string;
    };
    const mine = () => h.t.db.select().from(contacts).where(eq(contacts.userId, id));
    const asks = async () => (await call('GET', '/v1/contacts')).body.asks ?? [];
    let device: string | undefined;
    /** 휴대폰 주소록을 통째로 올린다. 빠진 사람은 「끝」에 지워진다. */
    const sync = async (book: Array<[name: string, number: string]>) => {
      if (!device) {
        [{ id: device }] = (await h.t.db.insert(devices).values({ userId: id, model: 'Pixel' }).returning({ id: devices.id })) as [{ id: string }];
        await h.t.db.update(sessions).set({ deviceId: device }).where(eq(sessions.userId, id));
      }
      const { syncId } = (await call('POST', '/v1/phonebook/syncs', { total: book.length, partial: false })).body;
      if (book.length) await call('PUT', `/v1/phonebook/syncs/${syncId}/chunks/0`, { region: 'KR', contacts: book.map(([name, number]) => ({ id: number, name, numbers: [{ number, label: 'mobile' }] })) });
      await call('POST', `/v1/phonebook/syncs/${syncId}/end`);
      await drain();
    };
    const disconnect = () => call('DELETE', `/v1/phonebook?deviceId=${device}`);
    const contactOf = async (peerId: string) => (await mine()).find((c) => c.peerUserId === peerId);
    const listed = async () => (await call('GET', '/v1/contacts')).body.contacts as Array<{ id: string; fromPhonebook?: boolean; phonebook?: { name: string; numbers: unknown[]; entryIds: string[] } }>;
    return { id, call, save, mine, asks, sync, disconnect, contactOf, listed };
  };
  const peersOf = async (p: { mine: () => Promise<Array<{ peerUserId: string }>> }) => (await p.mine()).map((c) => c.peerUserId).sort();

  it('인증하고 찾기를 켠 상대만 찾아 알림 없이 연락처에 넣는다', async () => {
    const [open, hidden, unverified] = [fake(), fake(), fake()];
    const peer = await person('김지우', { number: open });
    await person('숨김', { number: hidden, discoverable: false });
    const me = await person('나', { number: fake() });
    await h.t.db.update(users).set({ phonebookLevel: 'acquaintance' }).where(eq(users.id, me.id));
    await me.save('우리 지우', `+82 10-${open.slice(3, 7)}-${open.slice(7)}`);
    await me.save('숨긴 사람', hidden);
    await me.save('안 한 사람', unverified);
    expect(await me.mine()).toMatchObject([{ peerUserId: peer.id, alias: '김지우', level: 'acquaintance', fromPhonebook: true }]);
    expect((await me.call('GET', '/v1/contacts')).body.asks).toBeUndefined();
    expect(await peer.mine()).toEqual([]);
    for (const userId of [me.id, peer.id]) expect(await h.t.db.select().from(messages).where(eq(messages.userId, userId))).toEqual([]);
  });

  it('인증하지 않은 계정은 찾지 못하고, 인증하면 주소록 전체를 맞춘다', async () => {
    const number = fake();
    const peer = await person('박서준', { number });
    const me = await person('나');
    await me.save('서준', number);
    await sweepPhonebook(deps);
    expect(await me.mine()).toEqual([]);
    const own = fake();
    const asked = await me.call('POST', '/v1/me/verified-phone/codes', { number: own, discoverable: true });
    await me.call('POST', '/v1/me/verified-phone/verify', { codeId: asked.body.codeId, code: /\d{6}/.exec(sent.at(-1)!)![0] });
    await drain();
    expect(await peersOf(me)).toEqual([peer.id]);
  });

  it('상대가 찾기를 켜면 그 번호를 가진 주소록이 이어진다. 상대도 저장했으면 양쪽이다', async () => {
    const [mineNumber, theirs] = [fake(), fake()];
    const me = await person('나', { number: mineNumber });
    const peer = await person('이하린', { number: theirs, discoverable: false });
    await me.save('하린', theirs);
    await peer.save('그 사람', mineNumber);
    expect(await me.mine()).toEqual([]);
    expect(await peersOf(peer)).toEqual([me.id]);
    expect((await peer.call('PATCH', '/v1/me/verified-phone', { discoverable: true })).status).toBe(200);
    await drain();
    expect(await peersOf(me)).toEqual([peer.id]);
  });

  it('동기화한 010 번호는 기기 지역이 US 여도 「끝」 뒤에 맞추고, 차단한 사이는 뺀다', async () => {
    const [a, b, c] = [fake(), fake(), fake()];
    const peer = await person('최수아', { number: a });
    const iBlocked = await person('막은', { number: b });
    const blockedMe = await person('막힌', { number: c });
    const me = await person('나', { number: fake() });
    await h.t.db.insert(blocks).values([{ userId: me.id, peerUserId: iBlocked.id }, { userId: blockedMe.id, peerUserId: me.id }]);
    const [device] = await h.t.db.insert(devices).values({ userId: me.id, model: 'Pixel' }).returning({ id: devices.id });
    await h.t.db.update(sessions).set({ deviceId: device!.id }).where(eq(sessions.userId, me.id));
    const { syncId } = (await me.call('POST', '/v1/phonebook/syncs', { total: 3, partial: false })).body;
    const contactsIn = [a, b, c].map((number, i) => ({ id: String(i), name: `사람${i}`, numbers: [{ number: `(${number.slice(0, 3)}) ${number.slice(3, 7)}-${number.slice(7)}`, label: 'mobile' }] }));
    await me.call('PUT', `/v1/phonebook/syncs/${syncId}/chunks/0`, { region: 'US', contacts: contactsIn });
    await matchPhonebook(deps, { owner: me.id });
    expect(await me.mine()).toEqual([]);
    const end = await me.call('POST', `/v1/phonebook/syncs/${syncId}/end`);
    expect(end.body).toEqual({ count: 3, capped: false });
    await drain();
    expect(await peersOf(me)).toEqual([peer.id]);
  });

  it('두 번째 계정과 용건을 주고받은 상대는 묻는다. 「아니요」는 다시 묻지 않는다', async () => {
    const [first, second, seen] = [fake(), fake(), fake()];
    const one = await person('정민', { number: first });
    const two = await person('정민새', { number: second });
    const old = await person('한결', { number: seen });
    const me = await person('나', { number: fake() });
    await h.t.db.insert(peerErrands).values({ requesterId: me.id, responderId: old.id, turnUserId: old.id, state: 'closed', closedReason: 'done', quote: '' } as typeof peerErrands.$inferInsert);
    await me.save('민이', first, second);
    await me.save('한결이', seen);
    expect(await peersOf(me)).toEqual([one.id]);
    const asks = await me.asks();
    expect(asks.map((x: { name: string; kind: string }) => [x.name, x.kind]).sort()).toEqual([['민이', 'other_account'], ['한결이', 'seen_before']]);
    const byName = (name: string) => asks.find((x: { name: string }) => x.name === name).id as string;
    // 남의 물음에는 답할 수 없다.
    expect((await one.call('POST', `/v1/phonebook/links/${byName('민이')}`, { accept: true })).status).toBe(404);
    expect((await me.call('POST', `/v1/phonebook/links/${byName('한결이')}`, { accept: false })).status).toBe(204);
    expect((await me.call('POST', `/v1/phonebook/links/${byName('민이')}`, { accept: true })).status).toBe(204);
    await sweepPhonebook(deps);
    expect(await me.asks()).toEqual([]);
    expect(await peersOf(me)).toEqual([one.id, two.id].sort());
    // 앞 연락처는 상대의 공개 이름으로 남는다.
    const [left] = await h.t.db.select().from(contacts).where(and(eq(contacts.userId, me.id), eq(contacts.peerUserId, one.id)));
    expect(left).toMatchObject({ alias: '정민', fromPhonebook: false });
  });

  it('말하지 않기를 적은 연락처는 남긴다', async () => {
    const number = fake();
    const peer = await person('오다인', { number });
    const me = await person('나', { number: fake() });
    const id = await me.save('다인', number);
    const contact = (await me.contactOf(peer.id))!;
    await h.t.db.insert(neverItems).values({ userId: me.id, text: '이직 이야기', contactId: contact.id });
    await me.call('DELETE', `/v1/phonebook/entries/${id}`);
    await sweepPhonebook(deps);
    expect(await me.contactOf(peer.id)).toMatchObject({ id: contact.id, fromPhonebook: false });
    expect(await h.t.db.select().from(neverItems).where(eq(neverItems.contactId, contact.id))).toHaveLength(1);
  });

  it('이미 있는 연락처는 그대로 두고, 지운 연락처는 다시 만들지 않는다. 찾기를 끈 상대의 물음은 감춘다', async () => {
    const [a, b] = [fake(), fake()];
    const added = await person('윤슬', { number: a });
    const later = await person('서로', { number: b });
    const me = await person('나', { number: fake() });
    await h.t.db.insert(contacts).values({ userId: me.id, peerUserId: added.id, alias: '슬이', level: 'close' });
    await me.save('윤슬', a);
    expect(await me.mine()).toMatchObject([{ alias: '슬이', level: 'close', fromPhonebook: false }]);
    await me.call('DELETE', `/v1/contacts/${(await me.mine())[0]!.id}`);
    await sweepPhonebook(deps);
    expect(await me.mine()).toEqual([]);

    await h.t.db.insert(peerErrands).values({ requesterId: me.id, responderId: later.id, turnUserId: later.id, state: 'closed', closedReason: 'done', quote: '' } as typeof peerErrands.$inferInsert);
    await me.save('서로', b);
    expect(await me.asks()).toHaveLength(1);
    await h.t.db.update(verifiedPhones).set({ discoverable: false }).where(eq(verifiedPhones.userId, later.id));
    expect(await me.asks()).toEqual([]);
  });

  it('새 번호는 30일 상한까지만 맞추고, 창이 지나면 이어서 맞춘다', async () => {
    const numbers = [fake(), fake(), fake()];
    const peers = [];
    for (const number of numbers) peers.push(await person('상대', { number }));
    const me = await person('나', { number: fake() });
    deps.probeLimit = 2;
    for (const number of numbers) await me.save(number, number);
    await sweepPhonebook(deps);
    expect(await me.mine()).toHaveLength(2);
    expect(await h.t.db.select().from(phonebookProbes).where(eq(phonebookProbes.userId, me.id))).toHaveLength(2);
    h.clock.now += 31 * 86_400_000;
    await sweepPhonebook(deps);
    expect(await me.mine()).toHaveLength(3);
    deps.probeLimit = undefined;
  });

  it('이어진 연락처는 주소록 이름과 번호를 합쳐 한 줄로 준다', async () => {
    const [mobile, work] = [fake(), fake()];
    await person('도윤', { number: mobile });
    const me = await person('나', { number: fake() });
    const first = await me.save('도윤 형', mobile);
    const second = await me.save('도윤 회사', mobile, work);
    const rows = await me.listed();
    expect(rows).toMatchObject([{ fromPhonebook: true, phonebook: { name: '도윤 형', entryIds: [first, second] } }]);
    expect(rows[0]!.phonebook!.numbers).toHaveLength(2);
  });

  it('앱에 주는 이름은 같으면 뒤 4자를 붙이고, 직접 추가했거나 별명을 고친 연락처는 별명이다', async () => {
    const [a, b, c] = [fake(), fake(), fake()];
    const [one, two, added] = [await person('하나', { number: a }), await person('두리', { number: b }), await person('세나', { number: c })];
    const me = await person('나', { number: fake() });
    await h.t.db.insert(contacts).values({ userId: me.id, peerUserId: added.id, alias: '단짝' });
    await me.save('민수', a);
    await me.save('민수', b);
    await me.save('회사 세나', c);
    const shown = async () => Object.fromEntries((await me.listed()).map((r) => [r.id, r.phonebook!.name]));
    const id = async (peerId: string) => (await me.contactOf(peerId))!.id;
    const [first, second, manual] = [await id(one.id), await id(two.id), await id(added.id)];
    expect(await shown()).toEqual({ [first]: `민수 ${first.slice(-4)}`, [second]: `민수 ${second.slice(-4)}`, [manual]: '단짝' });
    await me.call('PATCH', `/v1/contacts/${first}`, { alias: '고친 이름' });
    expect(await shown()).toEqual({ [first]: '고친 이름', [second]: '민수', [manual]: '단짝' });
  });

  it('연락처를 지우면 주소록 항목도 지우고, 다시 불러와도 안 돌아온다. ID 로 다시 추가하면 잊는다', async () => {
    const number = fake();
    const peer = await person('지운', { number });
    const me = await person('나', { number: fake() });
    await me.sync([['지운 사람', number]]);
    expect((await me.call('DELETE', `/v1/contacts/${(await me.contactOf(peer.id))!.id}`)).status).toBe(204);
    expect(await h.t.db.select().from(phonebookEntries).where(eq(phonebookEntries.userId, me.id))).toEqual([]);
    await me.sync([['지운 사람', number]]);
    await me.save('다른 이름', number);
    await sweepPhonebook(deps);
    // 번호를 직접 넣으면 다시 잇는다.
    expect(await peersOf(me)).toEqual([peer.id]);
    await me.call('DELETE', `/v1/contacts/${(await me.contactOf(peer.id))!.id}`);
    await h.t.db.insert(pickles).values({ userId: peer.id, contactId: 'ABCDEFGHJK' } as typeof pickles.$inferInsert).onConflictDoUpdate({ target: pickles.userId, set: { contactId: 'ABCDEFGHJK' } });
    expect((await me.call('POST', '/v1/contacts', { contactId: 'ABCDEFGHJK' })).status).toBe(201);
    expect(await h.t.db.select().from(phonebookUnlinked).where(eq(phonebookUnlinked.userId, me.id))).toEqual([]);
  });

  it('「이 사람이 아니에요」는 연락처만 지우고 다시 잇지 않는다', async () => {
    const number = fake();
    const peer = await person('남', { number });
    const me = await person('나', { number: fake() });
    const entry = await me.save('옛 친구', number);
    const { id } = (await me.contactOf(peer.id))!;
    expect((await me.call('POST', `/v1/contacts/${id}/unlink`)).status).toBe(204);
    await sweepPhonebook(deps);
    expect(await me.mine()).toEqual([]);
    expect((await h.t.db.select().from(phonebookEntries).where(eq(phonebookEntries.userId, me.id))).map((r) => r.id)).toEqual([entry]);
    const other = await person('손', { number: fake() });
    await h.t.db.insert(contacts).values({ userId: me.id, peerUserId: other.id, alias: '손' });
    expect((await me.call('POST', `/v1/contacts/${(await me.contactOf(other.id))!.id}/unlink`)).status).toBe(404);
  });

  it('끊으면 손대지 않은 자동 추가만 지우고, 주소록이 비면 삭제 기억도 지운다', async () => {
    const [a, b, c, d] = [fake(), fake(), fake(), fake()];
    const [plain, changed, typedToo, gone] = [await person('그냥', { number: a }), await person('손댄', { number: b }), await person('직접', { number: c }), await person('삭제', { number: d })];
    const me = await person('나', { number: fake() });
    await me.sync([['그냥', a], ['손댄', b], ['직접', c], ['삭제', d]]);
    const typed = await me.save('직접', c);
    await me.call('PATCH', `/v1/contacts/${(await me.contactOf(changed.id))!.id}`, { level: 'close' });
    await me.call('DELETE', `/v1/contacts/${(await me.contactOf(gone.id))!.id}`);
    // 동기화에서 빠진 항목도 끊기와 같다.
    await me.sync([['손댄', b], ['직접', c]]);
    expect(await peersOf(me)).toEqual([changed.id, typedToo.id].sort());
    expect(await me.contactOf(plain.id)).toBeUndefined();
    expect((await me.disconnect()).status).toBe(204);
    expect(await peersOf(me)).toEqual([changed.id, typedToo.id].sort());
    expect(await me.contactOf(changed.id)).toMatchObject({ fromPhonebook: false, level: 'close' });
    // 직접 넣은 항목이 남아 삭제 기억도 남는다.
    expect(await h.t.db.select().from(phonebookDeleted).where(eq(phonebookDeleted.userId, me.id))).not.toEqual([]);
    await me.call('DELETE', `/v1/phonebook/entries/${typed}`);
    expect(await peersOf(me)).toEqual([changed.id]);
    await me.sync([]);
    await me.disconnect();
    for (const table of [phonebookDeleted, phonebookUnlinked]) expect(await h.t.db.select().from(table).where(eq(table.userId, me.id))).toEqual([]);
  });
});
