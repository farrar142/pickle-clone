// 실제 전화의 확인 카드·승인·내 번호·다시 걸기(명세 14 §6.4·§14·§18.2). 실제 발신은 없다.
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, messages, pendingActions, phoneCalls, phoneQuestions, phoneUsage, tasks, userPhone } from '@pickle/db';
import { blockPhoneNumber, phoneAnsweringKey, insertPhoneQuestionCard, insertRealPhoneCallCard, phoneNumberHash, readMyPhoneNumber, unblockPhoneNumber } from '@pickle/events';
import { loadCallSettings, PHONE_PAST_DATE_TEXT } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test',
  PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p', PHONE_SIP_NUMBER: '07000000000', PHONE_SIP_PUBLIC_IP: '192.0.2.1',
  PHONE_NUMBER_HASH_KEY: 'test-hash-key',
});
const DAY = Date.parse('2026-03-02T14:00:00+09:00');
const NIGHT = Date.parse('2026-03-02T22:00:00+09:00');
const queued: string[] = [];
let allowed = true;
const checked: string[] = [];
let whileChecking: () => Promise<void> = async () => {};

describe('실제 전화 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: settings, rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway(), phoneQueue: { add: async (_n, job) => void queued.push(job.phoneCallId) as never }, phoneContent: async (_u, content) => (checked.push(String(content.answer)), await whileChecking(), allowed) });
  });
  afterAll(async () => h.close());

  const user = async (now: number) => {
    h.clock.now = now;
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    return { id: s.user.id, call };
  };
  const row = async (id: string) => (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, id)))[0]!;
  const asked = async (userId: string, taskId?: string) => {
    const [p] = await h.t.db
      .insert(phoneCalls)
      .values({ userId, practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', number: '0223456789', numberSource: 'user', terms: { people: 2 }, status: 'awaiting_approval' })
      .returning();
    await h.t.db.transaction((tx) => insertRealPhoneCallCard(tx, { userId, phoneCallId: p!.id, taskId, now: new Date(h.clock.now) }));
    const [a] = await h.t.db.select().from(pendingActions).where(eq(pendingActions.userId, userId));
    return { phoneId: p!.id, actionId: a!.id };
  };
  const cardState = async (actionId: string) => (await h.t.db.select().from(cards).where(eq(cards.actionId, actionId)))[0]!.state as Record<string, unknown>;

  it('지난 앱의 승인(cardVersion 없음)과 빠진 값은 받지 않고 걸지 않는다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    for (const body of [{ version: 0 }, { version: 0, cardVersion: 3, when: 'now' }, { version: 0, cardVersion: 3, shareNumber: false }, { version: 0, cardVersion: 2, shareNumber: false, when: 'now' }]) {
      expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).statusCode).toBe(400);
    }
    expect((await row(phoneId)).status).toBe('awaiting_approval');
    expect(queued).not.toContain(phoneId);
  });

  it('카드를 올린 작업이 끝났거나 취소돼도 카드를 눌러 걸 수 있다', async () => {
    for (const end of ['succeeded', 'cancel'] as const) {
      const me = await user(DAY);
      const [task] = await h.t.db.insert(tasks).values({ userId: me.id, title: '치과 예약', status: end === 'cancel' ? 'queued' : end }).returning();
      const { phoneId, actionId } = await asked(me.id, task!.id);
      if (end === 'cancel') expect((await me.call('POST', `/v1/tasks/${task!.id}/cancel`)).statusCode).toBe(204);
      expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0, cardVersion: 3, shareNumber: false, when: 'now' })).statusCode).toBe(204);
      expect((await row(phoneId)).status).toBe('queued');
    }
  });

  it('누르면 한 번만 줄 서고 지난 앱의 「걸려 옴」 상태(calling)는 되지 않는다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    const body = { version: 0, cardVersion: 3, shareNumber: false, when: 'now' };
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).statusCode).toBe(204);
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).statusCode).toBe(409);
    expect((await row(phoneId)).status).toBe('queued');
    expect(queued.filter((id) => id === phoneId)).toHaveLength(1);
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/pick-up`)).statusCode).toBe(404);
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/decline`)).statusCode).toBe(404);
  });

  it('카드를 그린 뒤 밤이 되면 409 로 버튼을 고치고, 다시 누르면 아침 8시에 예약한다. 예약은 취소할 수 있다', async () => {
    const me = await user(Date.parse('2026-03-02T20:59:00+09:00'));
    const { phoneId, actionId } = await asked(me.id);
    h.clock.now = Date.parse('2026-03-02T21:00:00+09:00');
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0, cardVersion: 3, shareNumber: false, when: 'now' })).statusCode).toBe(409);
    expect(await cardState(actionId)).toMatchObject({ version: 1, when: 'morning', approveLabel: '아침 8시에 걸기', status: 'open' });
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 1, cardVersion: 3, shareNumber: false, when: 'morning' })).statusCode).toBe(204);
    expect(await row(phoneId)).toMatchObject({ status: 'scheduled', scheduledAt: new Date('2026-03-03T08:00:00+09:00') });
    expect((await me.call('GET', `/v1/phone-calls/${phoneId}`)).json().phoneCall).toMatchObject({ practice: false, number: '02-2345-6789', scheduledAt: '2026-03-02T23:00:00.000Z' });
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/end`)).statusCode).toBe(204);
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/end`)).statusCode).toBe(204);
    expect((await row(phoneId)).status).toBe('cancelled');
  });

  it('밤 카드의 「지금 걸기」만 바로 줄에 서고, 「아침」과 지난 앱의 승인은 08:00 예약이다', async () => {
    for (const when of ['nightNow', 'morning'] as const) {
      const me = await user(NIGHT);
      const { phoneId, actionId } = await asked(me.id);
      expect(await cardState(actionId)).toMatchObject({ when: 'morning', approveLabel: '아침 8시에 걸기' });
      expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0, cardVersion: 3, shareNumber: false, when })).statusCode).toBe(204);
      expect(await row(phoneId)).toMatchObject(when === 'nightNow' ? { status: 'queued', nightOk: true } : { status: 'scheduled', nightOk: false, scheduledAt: new Date('2026-03-03T08:00:00+09:00') });
      expect(queued.includes(phoneId)).toBe(when === 'nightNow');
    }
  });

  it('밤에 그린 카드의 「지금 걸기」를 아침에 눌러도 바로 걸고, 밤을 넘겨 걸 허락은 남기지 않는다', async () => {
    const me = await user(Date.parse('2026-03-03T07:59:00+09:00'));
    const { phoneId, actionId } = await asked(me.id);
    h.clock.now = Date.parse('2026-03-03T08:00:00+09:00');
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0, cardVersion: 3, shareNumber: false, when: 'nightNow' })).statusCode).toBe(204);
    expect(await row(phoneId)).toMatchObject({ status: 'queued', nightOk: false });
  });

  it('카드에 보인 내 번호가 그 뒤에 바뀌었으면 걸지 않고, 다시 확인해 누르면 건다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    await me.call('PUT', '/v1/me/phone', { number: '010-1111-2222' });
    const body = { version: 0, cardVersion: 3, shareNumber: true, when: 'now', myNumber: '010-1234-5678' };
    const refused = await me.call('POST', `/v1/actions/${actionId}/approve`, body);
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'phone_number_changed']);
    expect((await row(phoneId)).status).toBe('awaiting_approval');
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { ...body, myNumber: '010-1111-2222' })).statusCode).toBe(204);
    expect(await row(phoneId)).toMatchObject({ status: 'queued', sharedNumberHash: phoneNumberHash('01011112222', 'test-hash-key') });
  });

  it('내 번호를 알려 주려면 저장한 번호가 있어야 한다. 번호는 암호문으로 두고 지울 수 있다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    const body = { version: 0, cardVersion: 3, shareNumber: true, when: 'now' };
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).json().error.code).toBe('no_phone_number');
    expect((await me.call('GET', '/v1/me/phone')).json()).toEqual({ number: null });
    expect((await me.call('PUT', '/v1/me/phone', { number: '02-123-4567' })).statusCode).toBe(400);
    expect((await me.call('PUT', '/v1/me/phone', { number: '+82 10-1234-5678' })).json()).toEqual({ number: '010-1234-5678' });
    const [stored] = await h.t.db.select().from(userPhone).where(eq(userPhone.userId, me.id));
    expect(JSON.stringify(stored!.record)).not.toContain('1234');
    expect(await readMyPhoneNumber(h.t.db, { userId: me.id, secret: 'test-hash-key' })).toBe('01012345678');
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).statusCode).toBe(204);
    expect((await row(phoneId)).shareNumber).toBe(true);
    expect((await me.call('DELETE', '/v1/me/phone')).statusCode).toBe(204);
    expect((await me.call('GET', '/v1/me/phone')).json()).toEqual({ number: null });
  });

  it('예약 날짜가 지난 카드는 눌러도 걸지 않는다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    await h.t.db.update(phoneCalls).set({ terms: { date: '2026-01-05', time: '19:00' } }).where(eq(phoneCalls.id, phoneId));
    const refused = (await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0, cardVersion: 3, shareNumber: false, when: 'now' })).json().error;
    expect(refused).toEqual(expect.objectContaining({ code: 'phone_refused', message: PHONE_PAST_DATE_TEXT }));
    expect((await row(phoneId)).status).toBe('awaiting_approval');
    expect(queued).not.toContain(phoneId);
  });

  it('누를 때 남은 분이나 차단에 걸리면 카드를 닫지 않고 까닭을 보인다', async () => {
    const me = await user(DAY);
    const { phoneId, actionId } = await asked(me.id);
    const body = { version: 0, cardVersion: 3, shareNumber: false, when: 'now' };
    const hash = phoneNumberHash('0223456789', 'test-hash-key');
    await blockPhoneNumber(h.t.db, hash, null, new Date(DAY));
    const blocked = (await me.call('POST', `/v1/actions/${actionId}/approve`, body)).json().error;
    expect(blocked.code).toBe('phone_refused');
    expect(await cardState(actionId)).toMatchObject({ version: 0, status: 'open', warning: blocked.message });
    await unblockPhoneNumber(h.t.db, hash);

    const [used] = await h.t.db
      .insert(phoneUsage)
      .values({ callId: crypto.randomUUID(), phoneCallId: phoneId, direction: 'outbound', periodStart: new Date('2026-03-01T00:00:00+09:00'), reservedMinutes: 5, billedMinutes: settings.phonePlan.monthlyMinutes, settledAt: new Date(DAY) })
      .returning();
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).json().error.message).toContain('4월 1일부터');
    expect((await row(phoneId)).status).toBe('awaiting_approval');
    expect(queued).not.toContain(phoneId);
    await h.t.db.delete(phoneUsage).where(eq(phoneUsage.id, used!.id));
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, body)).statusCode).toBe(204);
  });

  it('다시 걸기 카드는 앞 전화에서 끈 내 번호를 켜지 않고, 켠 것은 켠 채다', async () => {
    for (const shareNumber of [false, true]) {
      const me = await user(DAY);
      expect((await me.call('PUT', '/v1/me/phone', { number: '010-1234-5678' })).statusCode).toBe(200);
      const [from] = await h.t.db
        .insert(phoneCalls)
        .values({ userId: me.id, practice: false, kind: 'book', label: '빵집', purpose: '케이크 예약', number: '0312345678', numberSource: 'user', terms: { people: 2 }, shareNumber, status: 'completed', result: { outcome: 'voicemail', agreed: 'unclear' } })
        .returning();
      expect((await me.call('POST', `/v1/phone-calls/${from!.id}/redial`)).statusCode).toBe(204);
      expect((await h.t.db.select().from(cards).where(eq(cards.userId, me.id)))[0]!.state).toMatchObject({ shareDefault: shareNumber });
    }
  });

  it('다시 걸기는 걸지 않고 카드만 올린다. 연달아 눌러도 하나다', async () => {
    const me = await user(NIGHT);
    const [from] = await h.t.db
      .insert(phoneCalls)
      .values({ userId: me.id, practice: false, kind: 'ask', label: '빵집', purpose: '영업 확인', number: '0312345678', numberSource: 'web', numberHash: phoneNumberHash('0312345678', 'test-hash-key'), sourceUrl: 'https://example.com/bakery', sourceTitle: '빵집', status: 'completed', result: { outcome: 'voicemail', agreed: 'unclear' } })
      .returning();
    expect((await me.call('GET', `/v1/phone-calls/${from!.id}`)).json()).toMatchObject({
      phoneCall: { source: { kind: 'web', url: 'https://example.com/bakery', title: '빵집' } },
      rows: [{ label: '용건' }, { label: '확정해도 되는 것', value: '묻기만 해요' }, { label: '알려 줄 것' }, { label: '결과', value: '음성 사서함으로 넘어갔어요' }],
    });
    expect((await me.call('POST', `/v1/phone-calls/${from!.id}/redial`)).statusCode).toBe(204);
    expect((await me.call('POST', `/v1/phone-calls/${from!.id}/redial`)).statusCode).toBe(204);
    const made = await h.t.db.select().from(cards).where(eq(cards.userId, me.id));
    expect(made).toHaveLength(1);
    expect(made[0]!.state).toMatchObject({ number: '031-234-5678', when: 'morning', sourceUrl: 'https://example.com/bakery' });
    const calls = await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, me.id));
    expect(calls.map((c) => c.status).sort()).toEqual(['awaiting_approval', 'completed']);
    expect(made[0]!.state).toMatchObject({ phoneCallId: calls.find((c) => c.status === 'awaiting_approval')!.id });
    expect((await me.call('POST', `/v1/phone-calls/${calls.find((c) => c.status === 'awaiting_approval')!.id}/redial`)).statusCode).toBe(409);
    // 걸 수 없게 된 번호는 기록에서 까닭을 알린다.
    const blocked = async () => (await me.call('GET', `/v1/phone-calls/${from!.id}`)).json().redialBlocked;
    expect(await blocked()).toBeNull();
    await blockPhoneNumber(h.t.db, from!.numberHash!, null, new Date(NIGHT));
    expect(await blocked()).toBe((await me.call('POST', `/v1/phone-calls/${from!.id}/redial`)).json().error.message);
    await unblockPhoneNumber(h.t.db, from!.numberHash!);
  });

  it('연락처 번호로 건 전화는 다시 걸기에 번호를 옮기지 않는다', async () => {
    const me = await user(DAY);
    const [from] = await h.t.db
      .insert(phoneCalls)
      .values({ userId: me.id, practice: false, kind: 'ask', label: '민수', purpose: '약속 확인', number: '01098765432', numberSource: 'phonebook', sourceTitle: '휴대폰 주소록', status: 'completed', result: { outcome: 'voicemail', agreed: 'unclear' } })
      .returning();
    expect((await me.call('GET', `/v1/phone-calls/${from!.id}`)).json().redialBlocked).toBe('번호를 적어 주세요.');
    expect((await me.call('POST', `/v1/phone-calls/${from!.id}/redial`)).statusCode).toBe(409);
    expect(await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, me.id))).toHaveLength(1);
    expect(await h.t.db.select().from(cards).where(eq(cards.userId, me.id))).toHaveLength(0);
  });

  /** 끝난 전화에 남은 질문 카드. */
  const question = async (userId: string, askedAt: number) => {
    const [p] = await h.t.db
      .insert(phoneCalls)
      .values({ userId, practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', number: '0223456789', numberSource: 'user', terms: { time: '15:00' }, status: 'completed' })
      .returning();
    const [q] = await h.t.db.insert(phoneQuestions).values({ phoneCallId: p!.id, question: '4시는 어떠세요', createdAt: new Date(askedAt) }).returning();
    await h.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId, phoneCallId: p!.id, questionId: q!.id, question: q!.question, proposed: { time: '16:00' }, real: { name: '바른치과', answerBy: new Date(askedAt + 30_000).toISOString() } }));
    return { phoneId: p!.id, questionId: q!.id };
  };
  const others = async (userId: string, phoneId: string) => (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId))).filter((r) => r.id !== phoneId);

  it('늦은 「그렇게 해요」는 걸지 않고 제안 값을 조건으로 한 확인 카드 하나만 올린다', async () => {
    const me = await user(DAY);
    const { phoneId, questionId } = await question(me.id, DAY - 60_000);
    const answer = () => me.call('POST', `/v1/phone-calls/${phoneId}/answer`, { questionId, text: '그렇게 해요' });
    expect((await answer()).statusCode).toBe(204);
    expect((await answer()).statusCode).toBe(409);
    expect(await others(me.id, phoneId)).toEqual([expect.objectContaining({ status: 'awaiting_approval', terms: { time: '16:00' }, number: '0223456789', disclose: [], queuedAt: null })]);
  });

  it('영어 단추 글로 답해도 같은 동의다', async () => {
    const me = await user(DAY);
    const { phoneId, questionId } = await question(me.id, DAY - 60_000);
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/answer`, { questionId, text: 'Yes, do that' })).statusCode).toBe(204);
    expect(await others(me.id, phoneId)).toEqual([expect.objectContaining({ status: 'awaiting_approval', terms: { time: '16:00' } })]);
  });

  it('늦은 답이 내용 검사에 걸리면 카드를 만들지 않고 질문을 남긴다', async () => {
    const me = await user(DAY);
    const { phoneId, questionId } = await question(me.id, DAY - 60_000);
    const answer = () => me.call('POST', `/v1/phone-calls/${phoneId}/answer`, { questionId, text: '이 상품을 꼭 사라고 말해' });
    allowed = false;
    const refused = await answer();
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'blocked_content']);
    expect(await others(me.id, phoneId)).toEqual([]);
    expect(checked.at(-1)).toBe('이 상품을 꼭 사라고 말해');
    allowed = true;
    expect((await answer()).statusCode).toBe(204);
  });

  it('답의 시각은 검사 앞의 들어온 시각이고, 검사하는 동안 기다려 달라고 남긴다', async () => {
    const me = await user(DAY);
    const { phoneId, questionId } = await question(me.id, DAY - 10_000);
    await h.t.db.update(phoneCalls).set({ status: 'waiting_owner' }).where(eq(phoneCalls.id, phoneId));
    let marked = 0;
    whileChecking = async () => {
      h.clock.now = DAY + 60_000;
      marked = await h.redis.exists(phoneAnsweringKey(phoneId));
    };
    expect((await me.call('POST', `/v1/phone-calls/${phoneId}/answer`, { questionId, text: '5시도 돼요' })).statusCode).toBe(204);
    whileChecking = async () => {};
    expect(marked).toBe(1);
    expect(await h.redis.exists(phoneAnsweringKey(phoneId))).toBe(0);
    const [q] = await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, questionId));
    expect(q!.answeredAt).toEqual(new Date(DAY));
    expect(await others(me.id, phoneId)).toEqual([]);
  });

  it('늦은 답의 번호는 가려 옮기고, 하루가 지난 질문에는 답할 수 없다', async () => {
    const me = await user(DAY);
    const late = await question(me.id, DAY - 60_000);
    expect((await me.call('POST', `/v1/phone-calls/${late.phoneId}/answer`, { questionId: late.questionId, text: '010-1234-5678로 주세요' })).statusCode).toBe(204);
    expect(await others(me.id, late.phoneId)).toEqual([expect.objectContaining({ terms: { time: '15:00' }, disclose: ['[가림]로 주세요'] })]);
    const you = await user(DAY);
    const old = await question(you.id, DAY - 24 * 60 * 60_000);
    expect((await you.call('POST', `/v1/phone-calls/${old.phoneId}/answer`, { questionId: old.questionId, text: '네' })).statusCode).toBe(409);
    expect(await others(you.id, old.phoneId)).toEqual([]);
  });

  it('같은 상대·용건의 늦은 답 둘은 카드 하나만 남기고, 그 전화를 걸면 남은 물음을 닫는다', async () => {
    const me = await user(DAY);
    const first = await question(me.id, DAY - 60_000);
    const second = await question(me.id, DAY - 60_000);
    const third = await question(me.id, DAY - 60_000);
    for (const q of [first, second]) expect((await me.call('POST', `/v1/phone-calls/${q.phoneId}/answer`, { questionId: q.questionId, text: '그렇게 해요' })).statusCode).toBe(204);
    const open = await h.t.db.select().from(pendingActions).where(and(eq(pendingActions.userId, me.id), eq(pendingActions.state, 'open')));
    expect(open).toHaveLength(1);
    expect((await me.call('POST', `/v1/actions/${open[0]!.id}/approve`, { version: open[0]!.version, cardVersion: 3, shareNumber: false, when: 'now' })).statusCode).toBe(204);
    const [left] = await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, third.questionId));
    expect(left!.status).toBe('expired');
  });

  it('직접 끊은 전화는 채팅에 남고 열린 물음은 닫힌다. 목록에는 짧은 결과가 있다', async () => {
    const me = await user(DAY);
    const q = await question(me.id, DAY);
    await h.t.db.update(phoneCalls).set({ status: 'dialing', calledAt: new Date(DAY) }).where(eq(phoneCalls.id, q.phoneId));
    expect((await me.call('POST', `/v1/phone-calls/${q.phoneId}/end`)).statusCode).toBe(204);
    const [said] = await h.t.db.select().from(messages).where(and(eq(messages.userId, me.id), eq(messages.kind, 'text')));
    expect((said!.body as { text: string }).text).toBe('바른치과 · 연결되기 전에 직접 끊었어요.');
    const [asked] = await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q.questionId));
    expect(asked!.status).toBe('expired');
    const booked = await question(me.id, DAY);
    await h.t.db.update(phoneCalls).set({ calledAt: new Date(DAY - 1000), result: { outcome: 'done', agreed: 'yes' } }).where(eq(phoneCalls.id, booked.phoneId));
    const listed = (await me.call('GET', '/v1/phone-calls')).json().phoneCalls as Array<{ id: string; resultLabel: string | null }>;
    expect(listed.map((p) => [p.id, p.resultLabel])).toEqual([[q.phoneId, '취소'], [booked.phoneId, '예약됨']]);
  });

});

