// 받은 전화의 대본과 주인 답(명세 07 §8·§13, #519).
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, phoneCalls, phoneQuestions } from '@pickle/db';
import { insertPhoneQuestionCard, phoneAnsweringKey, phoneScriptKey } from '@pickle/events';
import { loadCallSettings, type PhoneCallStatus } from '@pickle/protocol';
import { LoopbackTransport, StubVoiceGateway } from '@pickle/voice/testing';
import { RECALL_BODY } from '../src/routes/phoneTalk.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice',
});

describe('실제 전화의 질문 카드에 영어로 답하기', () => {
  const checked: unknown[] = [];
  let allowed = true;
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: settings, rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway(), phoneKorean: async () => '5시는 되나요', phoneContent: async (_userId, content) => (checked.push(content.answer), allowed) });
  });
  afterAll(async () => h.close());

  it('한국어로 옮긴 말을 검사해 전하고, 적은 말과 함께 보인다', async () => {
    const s = await newSession(h);
    const userId = s.user.id;
    const answer = async () => {
      const [p] = await h.t.db.insert(phoneCalls).values({ userId, practice: false, label: '치과', purpose: '묻기', number: '023456789', numberSource: 'user', terms: {}, status: 'waiting_owner' }).returning();
      const [q] = await h.t.db.insert(phoneQuestions).values({ phoneCallId: p!.id, question: '4시는 어떠세요?' }).returning();
      await h.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId, phoneCallId: p!.id, questionId: q!.id, question: q!.question }));
      const res = await h.app.inject({ method: 'POST', url: `/v1/phone-calls/${p!.id}/answer`, headers: bearer(s), payload: { questionId: q!.id, text: 'Is 5 OK?' } });
      expect(await h.redis.exists(phoneAnsweringKey(p!.id))).toBe(0);
      return { res, question: (await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, q!.id)))[0]! };
    };
    const sent = await answer();
    expect(sent.res.statusCode).toBe(204);
    expect(sent.question.answer).toBe('5시는 되나요');
    const card = (await h.t.db.select().from(cards).where(eq(cards.userId, userId)))[0]!.state;
    expect(card).toMatchObject({ doneText: '답했어요\n내 답: Is 5 OK?\n통화에서 할 말: 5시는 되나요' });
    allowed = false;
    const blocked = await answer();
    expect(blocked.res.statusCode).toBe(409);
    expect(blocked.question.answer).toBeNull();
    expect(checked).toEqual(['5시는 되나요', '5시는 되나요']);
  });
});

describe('연습 전화의 대본과 주인 답', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await createHarness({}, { calls: settings, rooms: new LoopbackTransport(), voiceGateway: new StubVoiceGateway() });
  });
  afterAll(async () => h.close());

  const user = async () => {
    const s = await newSession(h);
    const post = (url: string, payload?: object) => h.app.inject({ method: 'POST', url, headers: bearer(s), ...(payload ? { payload } : {}) });
    const remove = (url: string) => h.app.inject({ method: 'DELETE', url, headers: bearer(s) });
    return { id: s.user.id, post, remove };
  };
  const phone = async (userId: string, status: PhoneCallStatus) =>
    (await h.t.db.insert(phoneCalls).values({ userId, label: '치과', purpose: '묻기', terms: { people: 2 }, status }).returning())[0]!;
  const ask = async (userId: string, phoneCallId: string, status: 'open' | 'expired' = 'open') => {
    const [q] = await h.t.db.insert(phoneQuestions).values({ phoneCallId, question: '주차가 필요한가요', status }).returning();
    await h.t.db.transaction((tx) => insertPhoneQuestionCard(tx, { userId, phoneCallId, questionId: q!.id, question: q!.question }));
    return q!.id;
  };
  const states = async (userId: string) => (await h.t.db.select().from(cards).where(eq(cards.userId, userId)).orderBy(asc(cards.eventSeq))).map((c) => ({ ref: c.bundleRef, state: c.state as Record<string, unknown> }));

  it('대본은 받은 전화에서 한 번만 고른다', async () => {
    const me = await user();
    const p = await phone(me.id, 'active');
    const url = `/v1/phone-calls/${p.id}/script`;
    expect((await me.post(url, { script: 'nope' })).statusCode).toBe(400);
    expect((await (await user()).post(url, { script: 'accept' })).statusCode).toBe(404);
    expect((await me.post(url, { script: 'accept' })).statusCode).toBe(204);
    expect(await h.redis.get(phoneScriptKey(p.id))).toBe('accept');
    expect((await me.post(url, { script: 'hangup' })).statusCode).toBe(409);
    const ended = await phone(me.id, 'completed');
    expect((await me.post(`/v1/phone-calls/${ended.id}/script`, { script: 'accept' })).json()).toMatchObject({ error: { code: 'phone_ended' } });
  });

  it('제때 온 답은 전화를 이어 가고 카드를 닫는다. 카드 번호는 가려 둔다', async () => {
    const me = await user();
    const p = await phone(me.id, 'waiting_owner');
    const questionId = await ask(me.id, p.id);
    const url = `/v1/phone-calls/${p.id}/answer`;
    expect((await (await user()).post(url, { questionId, text: '네' })).statusCode).toBe(404);
    expect((await me.post(url, { questionId, text: '4111 1111 1111 1111' })).statusCode).toBe(204);
    const [q] = await h.t.db.select().from(phoneQuestions).where(eq(phoneQuestions.id, questionId));
    expect(q).toMatchObject({ status: 'answered', answer: '[가림]' });
    expect((await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, me.id)))[0]!.status).toBe('active');
    expect((await states(me.id))[0]!.state).toMatchObject({ status: 'answered', doneText: '답했어요\n내 답: [가림]' });
    expect((await me.post(url, { questionId, text: '아니' })).statusCode).toBe(409);
  });

  it('늦게 온 답은 전해진 것처럼 보이지 않고 「다시 걸까요?」 카드가 된다. 지우면 질문 카드의 글도 지운다', async () => {
    const me = await user();
    const p = await phone(me.id, 'completed');
    const questionId = await ask(me.id, p.id, 'expired');
    expect((await me.post(`/v1/phone-calls/${p.id}/answer`, { questionId, text: '필요 없어요' })).statusCode).toBe(204);
    const again = (await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, me.id))).find((r) => r.id !== p.id);
    expect(again).toMatchObject({ status: 'awaiting_approval', purpose: '묻기', terms: { people: 2 }, disclose: ['필요 없어요'] });
    expect((await states(me.id)).find((c) => c.ref === 'phone-question-card@1')!.state).toMatchObject({ status: 'expired', doneText: '상대에게 전하지 못했어요\n내 답: 필요 없어요' });
    expect((await states(me.id)).find((c) => c.ref === 'phone-call-card@2')).toMatchObject({ state: { title: '연습 전화를 걸까요?', body: RECALL_BODY, approveLabel: '연습 전화 걸기', status: 'open' } });

    expect((await me.remove(`/v1/phone-calls/${p.id}`)).statusCode).toBe(204);
    expect((await states(me.id)).find((c) => c.ref === 'phone-question-card@1')!.state).toMatchObject({ question: '' });
  });
});
