// 연습 전화 API 와 허락 카드(명세 07 §8·§13).
import { eq, ne } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calls, cards, messages, pendingActions, phoneCalls, phoneLines, phoneQuestions, schedules } from '@pickle/db';
import { activateCall, insertCard, insertPhoneQuestionCard, insertRealPhoneCallCard, postMessage } from '@pickle/events';
import { loadCallSettings, PHONE_CALL_CARD_REF, WAKE_CALL_TITLE, type PhoneCallStatus } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice',
});
const phoneJobs: string[] = [];

describe('연습 전화 API', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: settings, rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway(), phoneQueue: { add: async (_n, job) => void phoneJobs.push(job.phoneCallId) as never } });
  });
  afterAll(async () => h.close());
  beforeEach(async () => {
    await h.t.db.update(calls).set({ status: 'ended' }).where(ne(calls.status, 'ended'));
  });

  const user = async () => {
    const s = await newSession(h);
    const call = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => h.app.inject({ method, url, headers: bearer(s), ...(payload ? { payload } : {}) });
    return { id: s.user.id, call };
  };
  const phone = async (userId: string, status: PhoneCallStatus, over: Partial<typeof phoneCalls.$inferInsert> = {}) => {
    let callId: string | null = null;
    if (status === 'calling') callId = (await h.t.db.insert(calls).values({ userId, kind: 'phone' }).returning())[0]!.id;
    return (await h.t.db.insert(phoneCalls).values({ userId, label: '치과', purpose: '묻기', status, callId, calledAt: callId ? new Date(h.clock.now) : null, ...over }).returning())[0]!;
  };
  const row = async (id: string) => (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, id)))[0]!;
  const withCard = async (userId: string, expiresIn = 3_600_000) => {
    const p = await phone(userId, 'awaiting_approval');
    const [a] = await h.t.db.insert(pendingActions).values({ userId, kind: 'phone_call', payload: { phoneCallId: p.id }, expiresAt: new Date(h.clock.now + expiresIn) }).returning();
    await h.t.db.transaction((tx) => insertCard(tx, { userId, actionId: a!.id, bundleRef: PHONE_CALL_CARD_REF, state: { actionId: a!.id, version: 0, title: '연습 전화', body: '', rows: [{ label: '상대', value: '치과' }], approveLabel: '연습 전화 걸기', status: 'open', statusText: null } }));
    return { phoneId: p.id, actionId: a!.id };
  };
  const card = async (actionId: string) => (await h.t.db.select().from(cards).where(eq(cards.actionId, actionId)))[0]!.state as { status: string; rows: unknown[] };

  it('실제 전화 카드는 전화 행에서 내용을 읽고, 밤이면 아침 8시 버튼이다. 지우면 상대·번호·출처가 비워진다', async () => {
    const me = await user();
    const p = await phone(me.id, 'awaiting_approval', { practice: false, kind: 'book', label: '바른치과', purpose: '검진 예약', number: '0212345678', numberSource: 'web', sourceUrl: 'https://example.com/dental', sourceTitle: '바른치과 안내', terms: { dates: ['2026-03-07'], people: 2 }, disclose: ['이름'], secrets: [{ id: 'v1', label: '회원 번호' }] });
    const night = new Date('2026-03-02T22:00:00+09:00');
    await h.t.db.transaction((tx) => insertRealPhoneCallCard(tx, { userId: me.id, phoneCallId: p.id, now: night }));
    const state = async () => (await h.t.db.select().from(cards).where(eq(cards.userId, me.id)))[0]!.state;
    expect(await state()).toMatchObject({ title: '전화 걸기', name: '바른치과', number: '02-1234-5678', sourceUrl: 'https://example.com/dental', when: 'morning', approveLabel: '아침 8시에 걸기', status: 'open' });

    expect((await me.call('DELETE', `/v1/phone-calls/${p.id}`)).statusCode).toBe(204);
    expect((await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, p.id)))[0]!.secrets).toEqual([]);
    expect(await state()).toMatchObject({ name: '', number: '', sourceUrl: null, sourceTitle: null, rows: [], status: 'dismissed' });
  });

  it('남의 전화는 어느 길로도 못 보고 못 바꾼다', async () => {
    const [me, other] = [await user(), await user()];
    const p = await phone(me.id, 'calling');
    for (const [method, path, body] of [
      ['GET', ''], ['PATCH', '', { archived: true }], ['DELETE', ''], ['POST', '/end'], ['POST', '/pick-up'], ['POST', '/decline'],
    ] as const) {
      expect((await other.call(method, `/v1/phone-calls/${p.id}${path}`, body)).statusCode).toBe(404);
    }
    expect((await other.call('GET', '/v1/phone-calls')).json()).toEqual({ phoneCalls: [] });
    expect(await row(p.id)).toMatchObject({ status: 'calling', deletedAt: null, archivedAt: null });
  });

  it('받으면 방 토큰을 준다. 60초가 지났거나 이미 받았으면 409', async () => {
    const me = await user();
    const p = await phone(me.id, 'calling');
    const res = await me.call('POST', `/v1/phone-calls/${p.id}/pick-up`);
    expect(res.json()).toEqual({ callId: p.callId, url: 'wss://rtc.pickle.test', token: `loopback:${p.callId}:user:${me.id}` });
    expect((await row(p.id)).status).toBe('active');
    expect((await me.call('POST', `/v1/phone-calls/${p.id}/pick-up`)).statusCode).toBe(409);
    expect((await me.call('DELETE', `/v1/phone-calls/${p.id}`)).statusCode).toBe(409);
    // 이어진 통화를 주인이 끊으면 통화 종료(cut)다.
    await activateCall({ db: h.t.db, redis: h.redis }, p.callId!, h.clock.now);
    expect((await me.call('POST', `/v1/phone-calls/${p.id}/end`)).statusCode).toBe(204);
    expect(await row(p.id)).toMatchObject({ status: 'completed', outcome: 'cut' });

    const late = await phone(me.id, 'calling', { calledAt: new Date(h.clock.now - 60_000) });
    expect((await me.call('POST', `/v1/phone-calls/${late.id}/pick-up`)).statusCode).toBe(409);
  });

  it('받았지만 연결되기 전에 끝난 전화는 「통화 종료」가 아니라 연결 실패다', async () => {
    const me = await user();
    const p = await phone(me.id, 'calling');
    await me.call('POST', `/v1/phone-calls/${p.id}/pick-up`);
    expect((await me.call('POST', `/v1/phone-calls/${p.id}/end`)).statusCode).toBe(204);
    expect(await row(p.id)).toMatchObject({ status: 'failed', outcome: null, result: null });
  });

  it('방에 들어온 앱이 연결에 실패해 not_joined 로 끊으면 연결 실패다', async () => {
    const me = await user();
    const p = await phone(me.id, 'calling');
    await me.call('POST', `/v1/phone-calls/${p.id}/pick-up`);
    await activateCall({ db: h.t.db, redis: h.redis }, p.callId!, h.clock.now);
    expect((await me.call('POST', `/v1/phone-calls/${p.id}/end`, { reason: 'not_joined' })).statusCode).toBe(204);
    expect(await row(p.id)).toMatchObject({ status: 'failed', outcome: null, result: null });
  });

  it('질문이 열린 채 끊으면 질문 카드도 닫힌다', async () => {
    const me = await user();
    const p = await phone(me.id, 'calling');
    await me.call('POST', `/v1/phone-calls/${p.id}/pick-up`);
    await h.t.db.update(phoneCalls).set({ status: 'waiting_owner' }).where(eq(phoneCalls.id, p.id));
    const [q] = await h.t.db.insert(phoneQuestions).values({ phoneCallId: p.id, question: '예약금을 달래요' }).returning();
    await h.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId: me.id, phoneCallId: p.id, questionId: q!.id, question: q!.question }));

    expect((await me.call('POST', `/v1/phone-calls/${p.id}/end`)).statusCode).toBe(204);
    expect((await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q!.id)))[0]!.status).toBe('expired');
    const [shown] = await h.t.db.select().from(cards).where(eq(cards.userId, me.id));
    expect(shown!.state).toMatchObject({ status: 'expired', doneText: '답하기 전에 전화가 끝났어요' });
  });

  it('거절하면 거절됨이고 통화를 닫는다', async () => {
    const me = await user();
    const p = await phone(me.id, 'calling');
    expect((await me.call('POST', `/v1/phone-calls/${p.id}/decline`)).statusCode).toBe(204);
    expect((await row(p.id)).status).toBe('declined');
    expect((await h.t.db.select().from(calls).where(eq(calls.id, p.callId!)))[0]!.status).toBe('ended');
    // 결과 말풍선·알림을 정리 주기까지 미루지 않는다.
    expect(phoneJobs).toContain(p.id);
  });

  it('카드의 단추로 줄 세운다. 다 쓴 날은 실패, 만료·닫기는 취소', async () => {
    const me = await user();
    const ok = await withCard(me.id);
    expect((await me.call('POST', `/v1/actions/${ok.actionId}/approve`, { version: 0 })).statusCode).toBe(204);
    expect((await row(ok.phoneId)).status).toBe('queued');
    expect((await card(ok.actionId)).status).toBe('done');
    expect(phoneJobs).toContain(ok.phoneId);
    expect((await me.call('POST', `/v1/actions/${ok.actionId}/approve`, { version: 0 })).statusCode).toBe(409);

    const old = await withCard(me.id, 0);
    expect((await me.call('POST', `/v1/actions/${old.actionId}/approve`, { version: 0 })).statusCode).toBe(409);
    expect((await card(old.actionId)).status).toBe('expired');
    const no = await withCard(me.id);
    await me.call('POST', `/v1/actions/${no.actionId}/dismiss`, { version: 0 });
    expect((await row(no.phoneId)).status).toBe('cancelled');

    for (let n = 0; n < 10; n++) await phone(me.id, 'completed', { calledAt: new Date(h.clock.now) });
    const full = await withCard(me.id);
    await me.call('POST', `/v1/actions/${full.actionId}/approve`, { version: 0 });
    expect(await card(full.actionId)).toMatchObject({ status: 'failed', statusText: '오늘 걸 수 있는 횟수를 다 썼어요' });
    expect((await row(full.phoneId)).status).toBe('cancelled');
  });

  it('안 걸기로 닫으면 「걸기를 누르면」 말풍선도 닫힌 글이 된다. 뒤에 올린 카드의 말풍선은 그대로다', async () => {
    const me = await user();
    const bubble = async () => {
      const posted = await postMessage(h.t.db, h.redis, { userId: me.id, role: 'pickle', kind: 'text', body: { text: '연습 전화 카드를 올렸어요. 「연습 전화 걸기」를 누르면 걸게요' } });
      return posted.message.id;
    };
    const text = async (id: string) => ((await h.t.db.select().from(messages).where(eq(messages.id, id)))[0]!.body as { text: string }).text;
    const first = await withCard(me.id);
    const firstBubble = await bubble();
    const second = await withCard(me.id);
    const secondBubble = await bubble();
    expect((await me.call('POST', `/v1/actions/${first.actionId}/dismiss`, { version: 0 })).statusCode).toBe(204);
    expect(await text(firstBubble)).toBe('전화 카드를 닫았어요. 전화는 걸지 않았어요');
    expect(await text(secondBubble)).toContain('누르면 걸게요');
    expect((await card(second.actionId)).status).toBe('open');
  });

  it('목록은 건 시각 순이고, 걸기 전이면 만든 시각이다', async () => {
    const me = await user();
    const at = (min: number) => new Date(h.clock.now + min * 60_000);
    const early = await phone(me.id, 'completed', { createdAt: at(0), calledAt: at(10) });
    const queued = await phone(me.id, 'queued', { createdAt: at(5) });
    const late = await phone(me.id, 'completed', { createdAt: at(1), calledAt: at(2) });
    const list = (await me.call('GET', '/v1/phone-calls')).json().phoneCalls as Array<{ id: string; calledAt: string | null }>;
    expect(list.map((p) => [p.id, p.calledAt])).toEqual([[early.id, at(10).toISOString()], [queued.id, null], [late.id, at(2).toISOString()]]);
  });

  it('본인에게 거는 정해 둔 전화는 승인하면 걸지 않고 예약을 만든다', async () => {
    const me = await user();
    const { phoneId, actionId } = await withCard(me.id);
    await h.t.db.update(phoneCalls).set({ label: '나', purpose: '일어날 시간이에요', terms: { wake: true } }).where(eq(phoneCalls.id, phoneId));
    const rule = { every: 'daily', time: '07:00' };
    await h.t.db.update(pendingActions).set({ payload: { phoneCallId: phoneId, repeat: rule } }).where(eq(pendingActions.id, actionId));
    phoneJobs.length = 0;
    expect((await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0 })).statusCode).toBe(204);
    const [made] = await h.t.db.select().from(schedules).where(eq(schedules.userId, me.id));
    expect(made).toMatchObject({ title: WAKE_CALL_TITLE, rule, target: { call: { practice: true, values: { purpose: '일어날 시간이에요', terms: { wake: true } } } } });
    expect((await me.call('GET', '/v1/phone-calls')).json().phoneCalls).toEqual([]);
    expect(phoneJobs).toEqual([]);
    expect((await card(actionId)).status).toBe('done');
  });

  it('목록·이름·삭제: 삭제하면 말·조건·카드의 행을 지운다', async () => {
    const me = await user();
    const { phoneId, actionId } = await withCard(me.id);
    expect((await me.call('GET', '/v1/phone-calls')).json().phoneCalls).toEqual([]);
    await me.call('POST', `/v1/actions/${actionId}/approve`, { version: 0 });
    await h.t.db.insert(phoneLines).values({ phoneCallId: phoneId, seq: 1, speaker: 'pickle', text: '연습 전화예요' });
    expect((await me.call('PATCH', `/v1/phone-calls/${phoneId}`, { title: '치과 문의', archived: true })).json()).toMatchObject({ title: '치과 문의', archived: true, practice: true });
    expect((await me.call('GET', `/v1/phone-calls/${phoneId}`)).json().lines).toHaveLength(1);
    expect((await me.call('DELETE', `/v1/phone-calls/${phoneId}`)).statusCode).toBe(204);
    expect(await row(phoneId)).toMatchObject({ status: 'cancelled', label: '', purpose: '', title: null });
    expect(await h.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phoneId))).toEqual([]);
    expect((await card(actionId)).rows).toEqual([]);
    expect((await me.call('GET', `/v1/phone-calls/${phoneId}`)).statusCode).toBe(404);
  });
});
