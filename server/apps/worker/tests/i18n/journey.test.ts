// 영어·일본어 사용자가 가입부터 Explore 까지 지나는 길에서 서버가 내는 글(응답·WebSocket·푸시·카드)에 한글이 남지 않는다.
// 이름·가게 이름·사용자가 친 글·모델이 지은 글은 모두 그 언어로 넣는다. 그래서 남은 한글은 서버가 만든 글이다.
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cards, devices, messages, phoneCalls, users } from '@pickle/db';
import { postMessage } from '@pickle/events';
import { loadCallSettings, loadConnectSettings } from '@pickle/protocol';
import { createQueues, type Queues } from '@pickle/queues';
import { StubVoiceGateway } from '@pickle/voice/testing';
import type { FeatureDeps, Features } from '@pickle/core/base/feature.js';
import { handleChatJob } from '@pickle/core/chat/chat.js';
import { createTurnRunner } from '@pickle/core/chat/turn.js';
import { FcmPush } from '@pickle/core/notify/push.js';
import { phoneFeature } from '@pickle/core/phone/phoneFeature.js';
import { scheduleToolsFeature } from '@pickle/core/schedule/tools.js';
import { appPair, createHarness, login, newInvite, type Harness } from '../../../api/tests/helpers.js';
import { TestWs } from '../../../api/tests/wsClient.js';
import { TERMS_VERSION } from '../../../api/src/routes/onboarding.js';
import { suggestFor } from '../../src/chat/explore.js';
import { scheduleEngineFeature, sweepSchedules } from '../../src/schedule/engine.js';
import { runTask } from '../../src/run/task.js';
import { runSetup } from '../../src/setup.js';
import { noopWorkspace } from '../../src/computer/workspace.js';
import { FakeComputer, scriptedRouter, seedTask, textReply, toolReply } from '../computerHelpers.js';
import type { Env } from '../helpers.js';

const env = {
  CALLS_ENABLED: '1', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: 'ws://livekit:7880', LIVEKIT_API_KEY: 'k', LIVEKIT_API_SECRET: 's',
  VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't',
  PHONE_LINE: 'sip', PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1', PHONE_SIP_HOST: 'sip.test', PHONE_SIP_USERNAME: 'u', PHONE_SIP_PASSWORD: 'p', PHONE_SIP_NUMBER: '07000000000',
  PHONE_SIP_PUBLIC_IP: '192.0.2.1', PHONE_NUMBER_HASH_KEY: 'hash-key', PHONE_MONTHLY_MINUTES: '12',
};

const SAID = {
  en: {
    name: 'Alex', hello: 'Remind me to water the plants tomorrow at 9 am', call: 'Call 02-345-6789 and book a check-up at Bright Dental', shop: 'Bright Dental', purpose: 'Book a check-up',
    task: 'Plant care', step: 'I found three guides.', suggestion: { title: 'Plant care', body: 'A weekly watering plan', message: 'Make me a weekly watering plan' }, reminder: 'Water the plants', done: 'Done.',
  },
  ja: {
    name: 'ゆき', hello: '明日の朝9時に植物の水やりを知らせて', call: '02-345-6789に電話して、明るい歯科の検診を予約して', shop: '明るい歯科', purpose: '検診の予約',
    task: '植物の世話', step: '案内を三つ見つけました。', suggestion: { title: '植物の世話', body: '週ごとの水やり計画', message: '週ごとの水やり計画を作って' }, reminder: '植物の水やり', done: 'できました。',
  },
} as const;

let h: Harness;
let queues: Queues;
let fcm: FcmPush;
const pushes: unknown[] = [];
const computer = new FakeComputer();

beforeAll(async () => {
  h = await createHarness({}, { connect: loadConnectSettings({ CONNECTIONS_ENABLED: '1', VAULT_GATE_URL: 'http://gate' }) });
  await h.app.listen({ port: 0, host: '127.0.0.1' });
  queues = createQueues(h.redis, { prefix: `t${randomBytes(4).toString('hex')}` });
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const fetchFn = (async (url: string, init: { body: unknown }) => {
    if (String(url).includes('token')) return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600 }));
    pushes.push((JSON.parse(String(init.body)) as { message: { data: unknown } }).message.data);
    return new Response('{}');
  }) as typeof fetch;
  fcm = new FcmPush({ db: h.t.db, account: { project_id: 'p', client_email: 'e@p.test', private_key: privateKey, token_uri: 'https://token.test/token' }, fetchFn });
});
afterAll(async () => {
  await queues.close();
  await h.close();
});

/** 글 가운데 한글이 든 것의 자리와 값. `record` 는 모델에게만 가는 기록 줄이다. */
function korean(value: unknown, path = '$'): string[] {
  if (typeof value === 'string') return /[가-힣]/.test(value) ? [`${path}: ${value}`] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([k, v]) => (k === 'record' ? [] : korean(v, `${path}.${k}`)));
}

describe.each(['en', 'ja'] as const)('%s 사용자의 길', (locale) => {
  it('가입부터 Explore 까지 서버가 내는 글에 한글이 없다', async () => {
    const say = SAID[locale];
    const language = { 'accept-language': locale };
    pushes.length = 0;

    // 가입: 계정이 만들어지는 순간의 언어가 남아 첫 인사가 그 언어로 나온다.
    const { verifier, challenge } = appPair();
    const inv = await newInvite(h);
    const signed = await login(h, { challenge, sub: `journey-${locale}`, inviteToken: inv.token, language: locale });
    const redeemed = await h.app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', headers: language, payload: { ticket: signed.ticket, appVerifier: verifier, device: { id: crypto.randomUUID(), model: 'Pixel', appVersion: '1.0' } } });
    const session = redeemed.json<{ accessToken: string; user: { id: string } }>();
    const userId = session.user.id;
    const headers = { ...language, authorization: `Bearer ${session.accessToken}` };
    expect((await h.t.db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)))[0]!.locale).toBe(locale);
    const onboard = async (step: string, payload: object) => expect((await h.app.inject({ method: 'POST', url: `/v1/onboarding/${step}`, headers, payload })).statusCode).toBe(200);
    await onboard('terms', { termsVersion: TERMS_VERSION });
    await onboard('profile', { name: say.name, birthDate: '1990-01-01' });
    await onboard('pickle-name', { name: say.name });
    await h.t.db.update(devices).set({ fcmToken: `token-${locale}` }).where(eq(devices.userId, userId));

    const address = h.app.server.address() as { port: number };
    const ws = await TestWs.connect(`ws://127.0.0.1:${address.port}/v1/ws?after=0`, session.accessToken, language);

    let clock = new Date('2026-12-20T03:00:00Z');
    let next: ReturnType<typeof toolReply> | null = null;
    const scripted = scriptedRouter(
      (p) => (p.roles.at(-1) === 'tool' ? textReply(say.done) : (next ?? textReply(say.done))),
      (prompt) => (prompt.includes('[최근에 맡긴 일]') ? JSON.stringify([say.suggestion]) : prompt.includes('명사구') ? say.task : '{"ok":true}'),
    );
    const settings = loadCallSettings(env);
    const phone = phoneFeature({ settings, queues, gateway: new StubVoiceGateway() });
    const deps: FeatureDeps = { db: h.t.db, redis: h.redis, now: () => clock, router: scripted.router, queues, connect: undefined as never, push: fcm };
    const features: Features = { list: [scheduleEngineFeature, scheduleToolsFeature, phone], deps };
    const turn = async (text: string, reply: ReturnType<typeof toolReply>) => {
      next = reply;
      const { message } = await postMessage(h.t.db, h.redis, { userId, role: 'user', kind: 'text', body: { text }, clientId: crypto.randomUUID() });
      await h.t.db.update(messages).set({ createdAt: clock }).where(eq(messages.id, message.id));
      await createTurnRunner(scripted.router, { features })({ db: h.t.db, redis: h.redis }, userId, message.id);
    };

    // 첫 인사 → 권한 선택.
    await runSetup({ db: h.t.db, redis: h.redis, workspace: noopWorkspace }, userId);
    const listed = await h.app.inject({ method: 'GET', url: '/v1/messages', headers });
    const choice = listed.json<{ messages: Array<{ id: string; kind: string; body: { options?: Array<{ id: string }> } }> }>().messages.find((m) => m.kind === 'choice')!;
    ws.send('choice.select', { messageId: choice.id, choiceId: choice.body.options![1]!.id });
    const [job] = await h.waitJobs(userId, 1);
    await handleChatJob({ db: h.t.db, redis: h.redis }, job as never);
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, userId));

    // 예약: 만들고, 때가 되어 알린다.
    await turn(say.hello, toolReply([{ id: 's1', name: 'create_schedule', input: { title: say.reminder, quotes: [say.hello], rule: { every: 'once', date: '2026-12-21', time: '09:00' } } }]));
    clock = new Date('2026-12-21T00:00:10Z');
    await sweepSchedules(deps);

    // 전화 카드 → 안내·푸시 → 결과.
    clock = new Date('2026-12-21T03:00:00Z');
    await turn(say.call, toolReply([{ id: 'p1', name: 'phone_call', input: { kind: 'book', contact: say.shop, number: '023456789', purpose: '검진 예약', purposeShown: say.purpose, terms: { date: '2026-12-26', time: '15:00' } } }]));
    const [made] = await h.t.db.select().from(phoneCalls).where(eq(phoneCalls.userId, userId));
    expect(made).toBeDefined();
    const run = () => phone.phoneJob!(deps, { phoneCallId: made!.id, userId });
    await h.t.db.update(phoneCalls).set({ status: 'queued', queuedAt: clock }).where(eq(phoneCalls.id, made!.id));
    await run();
    await h.t.db.update(phoneCalls).set({ status: 'waiting_owner' }).where(eq(phoneCalls.id, made!.id));
    await run();
    await h.t.db.update(phoneCalls).set({ status: 'completed', calledAt: clock, answeredAt: clock, connectedSeconds: 40, result: { outcome: 'done', agreed: 'yes', date: '2026-12-26', time: '15:00' } }).where(eq(phoneCalls.id, made!.id));
    await run();

    // 작업 카드 → 끝 알림. 마지막 도구가 실패한 작업의 고정 문구도 본다.
    const inEnv = { t: h.t, redis: h.redis } as unknown as Env;
    for (const ok of [true, false]) {
      const { taskId } = await seedTask(inEnv, userId, undefined, say.task);
      computer.outcome = (tool) => ({ ok, label: say.task, text: tool });
      next = textReply(say.step);
      await runTask({ db: h.t.db, redis: h.redis, router: scripted.router, computer, push: fcm }, taskId);
    }

    // Explore 추천.
    await suggestFor(deps, userId);

    // 화면이 읽는 응답.
    const get = async (url: string) => (await h.app.inject({ method: 'GET', url, headers })).json<Record<string, unknown>>();
    const made_cards = await h.t.db.select({ id: cards.id }).from(cards).where(eq(cards.userId, userId));
    const responses = {
      messages: await get('/v1/messages'),
      cards: await Promise.all(made_cards.map((c) => get(`/v1/cards/${c.id}`))),
      schedules: await get('/v1/schedules'),
      phoneCalls: await get('/v1/phone-calls'),
      phoneCall: await get(`/v1/phone-calls/${made!.id}`),
      tasks: await get('/v1/tasks'),
      explore: await get('/v1/explore'),
    };
    const [last] = await h.t.db.select({ seq: users.lastEventSeq }).from(users).where(eq(users.id, userId));
    await ws.until(() => ws.frames.some((f) => f.id === last!.seq));
    await ws.close();

    expect(JSON.stringify(responses.explore)).toContain(say.suggestion.title);
    expect(JSON.stringify(responses.cards)).toContain(say.purpose);
    expect(pushes.length).toBeGreaterThan(2);
    // 통화에서 할 말은 카드와 기록에 한국어 그대로 보인다.
    const label = locale === 'en' ? 'To be said on the call' : '通話で伝える内容';
    expect(JSON.stringify(responses.cards)).toContain(`{"label":"${label}","value":"검진 예약"}`);
    expect(JSON.stringify(responses.phoneCalls)).toContain(`${say.purpose}\\n${label}: 검진 예약`);
    const spoken = <T>(v: T): T => JSON.parse(JSON.stringify(v).replaceAll('"value":"검진 예약"', '"value":""').replaceAll(`${label}: 검진 예약`, ''));
    expect([...korean(spoken(responses)), ...korean(spoken(ws.frames.map((f) => f.payload)), '$ws'), ...korean(pushes, '$push')]).toEqual([]);
  });
});
