/**
 * 연습 전화의 핵심 흐름(명세 07 §17): 「연습 전화 걸기」 → 받기 → 대본 「바로 승낙」 → 「연습 전화」 결과 말풍선 → 전화 기록.
 * 실제 api 경로 + worker 의 전화 기능·음성 에이전트 + 실제 모델 라우터 + dev-llm. 방·인식·합성은 스텁, 큐의 job 은 시험이 돌린다.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createModelRouter, loadLlmConfig, withoutUsage, withUsageCharge } from '@pickle/agent';
import { cards, messages, pickles, users } from '@pickle/db';
import { postMessage, Subscriber } from '@pickle/events';
import { loadCallSettings, PHONE_CALL_CARD_REF, type PhoneCallCardState, type PhoneCallDetail } from '@pickle/protocol';
import { createQueues, type PhoneJob, type Queues } from '@pickle/queues';
import { userIdentity } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech, StubVoiceGateway } from '@pickle/voice/testing';
import { bearer, createHarness, newSession, type Harness } from '../../api/tests/helpers.js';
import { DEV_LLM_API_KEY, startDevLlm } from '../../api/src/dev/devLlm.js';
import type { FeatureDeps } from '@pickle/core/base/feature.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { PhraseCache, runCall, type AgentDeps } from '../src/agent.js';
import { phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { loudness, ManualClock } from './voiceHelpers.js';

const settings = loadCallSettings({
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', PHONE_LINE: 'practice',
});

const transport = new LoopbackTransport();
const jobs: PhoneJob[] = [];
let h: Harness;
let llm: Awaited<ReturnType<typeof startDevLlm>>;
let queues: Queues;
let subscriber: Subscriber;

beforeAll(async () => {
  h = await createHarness({}, { calls: settings, rooms: transport, voiceGateway: new StubVoiceGateway(), phoneQueue: { add: async (_n, job) => void jobs.push(job) as never } });
  llm = await startDevLlm({ port: 0, shopUrl: 'http://shop.invalid', otherShopUrl: 'http://shop.invalid' });
  queues = createQueues(h.redis, { prefix: `t${randomBytes(4).toString('hex')}` });
  subscriber = new Subscriber(h.redis.duplicate());
});
afterAll(async () => {
  await llm.close();
  await queues.close();
  await subscriber.close();
  await h.close();
});

describe('연습 전화 핵심 흐름', { timeout: 30_000 }, () => {
  it('채팅 → 「연습 전화 걸기」 → 받기 → 대본 「바로 승낙」 → 결과 말풍선과 기록', async () => {
    const session = await newSession(h);
    const userId = session.user.id;
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));
    await h.t.db.insert(pickles).values({ userId, name: '피클이' }).onConflictDoNothing();
    const now = () => new Date(h.clock.now);
    const router = createModelRouter(loadLlmConfig({ ANTHROPIC_API_KEY: DEV_LLM_API_KEY, ANTHROPIC_BASE_URL: llm.url, DEV_LLM_ALLOW: '1' }));
    const feature = phoneFeature({ settings, queues, gateway: new StubVoiceGateway() });
    const deps = { db: h.t.db, redis: h.redis, now, router, queues, push: {} } as never as FeatureDeps;
    const call = async (method: 'GET' | 'POST', url: string, payload?: object) => {
      const res = await h.app.inject({ method, url, headers: bearer(session), ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url} ${res.body}`).toBeLessThan(300);
      return res.body ? res.json() : null;
    };
    const work = async () => {
      for (const job of jobs.splice(0)) await withUsageCharge(async () => {}, () => feature.phoneJob!(deps, job));
    };

    const { message } = await postMessage(h.t.db, h.redis, { userId, role: 'user', kind: 'text', body: { text: '확인 치과에 12월 30일 저녁 7시 진료 예약 되는지 연습 전화해 줘' }, clientId: randomUUID() });
    await withUsageCharge(async () => {}, () => createTurnRunner(router, { features: { list: [feature], deps } })({ db: h.t.db, redis: h.redis }, userId, message.id));
    const [card] = await h.t.db.select().from(cards).where(and(eq(cards.userId, userId), eq(cards.bundleRef, PHONE_CALL_CARD_REF)));
    const state = card!.state as PhoneCallCardState;
    expect(state.approveLabel).toBe('연습 전화 걸기');

    await call('POST', `/v1/actions/${state.actionId}/approve`, { version: state.version });
    const [{ phoneCallId }] = jobs as [PhoneJob];
    await work();
    const { callId } = (await call('POST', `/v1/phone-calls/${phoneCallId}/pick-up`)) as { callId: string };
    await call('POST', `/v1/phone-calls/${phoneCallId}/script`, { script: 'accept' });

    await transport.join(callId, userIdentity(userId));
    const agent: AgentDeps = {
      db: h.t.db, redis: h.redis, now, router, queues,
      clock: new ManualClock(),
      transport,
      speech: () => ({ stt: new StubSpeechToText(), tts: new StubTextToSpeech() }),
      detector: () => loudness,
      turn: async function* () {},
      subscriber,
      phrases: new PhraseCache(),
    };
    await withoutUsage('phone_call', () => runCall(agent, { callId, userId }, new AbortController().signal));
    // 음성 에이전트가 넣은 결과 job 은 worker 가 돈다.
    await withUsageCharge(async () => {}, () => feature.phoneJob!(deps, { phoneCallId, userId }));

    const said = await h.t.db.select({ body: messages.body }).from(messages).where(eq(messages.userId, userId));
    expect(said.map((m) => m.body as { text?: string; fromCall?: string }).find((b) => b.fromCall === phoneCallId)?.text).toBe(
      `연습 전화 · 확인 치과 · 통화 종료\n12월 30일 오후 7시\n상대가 조건대로 답했어요\n실제로 예약·결제·약속된 것은 없어요`,
    );
    const detail = (await call('GET', `/v1/phone-calls/${phoneCallId}`)) as PhoneCallDetail;
    expect(detail.phoneCall).toMatchObject({ status: 'completed', practice: true, result: { outcome: 'done', agreed: 'yes' } });
    expect(detail.lines.map((l) => l.speaker)).toContain('other');
    expect(((await call('GET', '/v1/phone-calls')) as { phoneCalls: Array<{ id: string }> }).phoneCalls.map((p) => p.id)).toEqual([phoneCallId]);
  });
});
