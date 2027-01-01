import { readFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import { screenStyleOf } from '@pickle/agent';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appendEvent, messages, pickles, users } from '@pickle/db';
import { postMessage, publishEnvelope, publishStatus } from '@pickle/events';
import { AUTONOMY_OPTIONS } from '@pickle/protocol';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';

let h: Harness;
let base: string;
const open: TestWs[] = [];

beforeAll(async () => {
  h = await createHarness();
  await h.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = h.app.server.address();
  base = `ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});
afterAll(async () => {
  for (const c of open) if (c.ws.readyState === c.ws.OPEN) c.ws.terminate();
  await h.close();
});

const connect = async (s: Session, after?: number): Promise<TestWs> => {
  const c = await TestWs.connect(`${base}/v1/ws${after === undefined ? '' : `?after=${after}`}`, s.accessToken);
  open.push(c);
  return c;
};

/** 피클이 말한 말풍선 하나(이벤트 한 줄). */
const pickleSays = (s: Session, text: string) => postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'text', body: { text } });

describe('재접속과 재생', () => {
  it('after 뒤의 이벤트를 순서대로 한 번씩만 받고, 이어서 실시간으로 받는다', async () => {
    const s = await newSession(h);
    for (const t of ['하나', '둘', '셋']) await pickleSays(s, t);
    const c = await connect(s, 1);
    const hello = await c.waitForFrame('hello');
    expect(hello.payload.lastEventId).toBe(3);
    await pickleSays(s, '넷');
    expect(await c.waitForEvents(3)).toEqual([2, 3, 4]);
    const texts = c.frames.filter((f) => f.type === 'message.created').map((f) => (f.payload.message as { body: { text: string } }).body.text);
    expect(texts).toEqual(['둘', '셋', '넷']);
    // 한 번 더 도착한 것이 없다
    expect(c.frames.filter((f) => f.id !== undefined)).toHaveLength(3);
  });

  it('끊긴 사이에 놓친 이벤트를 마지막 번호로 다시 붙어 받는다', async () => {
    const s = await newSession(h);
    await pickleSays(s, '처음');
    const first = await connect(s, 0);
    const [seen] = await first.waitForEvents(1);
    await first.close();
    await pickleSays(s, '놓친1');
    await pickleSays(s, '놓친2');
    const second = await connect(s, seen);
    expect(await second.waitForEvents(2)).toEqual([2, 3]);
  });

  it('번호가 비어 도착하면(앞 번호의 발행이 늦음) DB 에서 메워 순서를 지킨다', async () => {
    const s = await newSession(h);
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    const a = await appendEvent(h.t.db, s.user.id, 'pickle.ready', {});
    const b = await appendEvent(h.t.db, s.user.id, 'pickle.ready', {});
    // 뒤 번호가 먼저 발행되고 앞 번호는 나중에 발행된다
    await publishEnvelope(h.redis, s.user.id, { id: b.seq, type: b.type, ts: b.createdAt.toISOString(), payload: b.payload });
    await publishEnvelope(h.redis, s.user.id, { id: a.seq, type: a.type, ts: a.createdAt.toISOString(), payload: a.payload });
    expect(await c.waitForEvents(2)).toEqual([a.seq, b.seq]);
  });

  it('남의 이벤트는 오지 않는다', async () => {
    const mine = await newSession(h);
    const other = await newSession(h);
    const c = await connect(mine, 0);
    await c.waitForFrame('hello');
    await pickleSays(other, '남의 말');
    await pickleSays(mine, '내 말');
    await c.waitForEvents(1);
    expect(c.frames.filter((f) => f.type === 'message.created')).toHaveLength(1);
  });

  it('status.changed 는 번호가 없고 재생되지 않으며 hello 가 현재 값을 담는다', async () => {
    const s = await newSession(h);
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    await publishStatus(h.redis, s.user.id, '생각 중...');
    const st = await c.waitForFrame('status.changed');
    expect(st.id).toBeUndefined();
    expect(st.payload).toEqual({ text: '생각 중...' });
    await c.close();

    const again = await connect(s, 0);
    const hello = await again.waitForFrame('hello');
    expect(hello.payload.status).toBe('생각 중...');
    expect(again.frames.some((f) => f.type === 'status.changed')).toBe(false);
    await publishStatus(h.redis, s.user.id, null);
    expect((await again.waitForFrame('status.changed')).payload).toEqual({ text: null });
  });
});

describe('인증', () => {
  it('토큰 없이는 업그레이드가 401', async () => {
    await expect(TestWs.connect(`${base}/v1/ws`, 'nope')).rejects.toMatchObject({ status: 401 });
  });

  it('액세스 토큰이 만료되면 4401 로 닫힌다', async () => {
    const s = await newSession(h);
    // 만료 직전으로 시각을 당겨 붙는다(토큰은 아직 유효, 남은 시간 0.2초).
    const saved = h.clock.now;
    h.clock.now += h.config.accessTokenTtlSeconds * 1000 - 200;
    try {
      const c = await connect(s, 0);
      expect(await c.waitClosed()).toMatchObject({ code: 4401 });
    } finally {
      h.clock.now = saved;
    }
  });
});

const CID1 = '00000000-0000-4000-8000-000000000001';
const CID2 = '00000000-0000-4000-8000-000000000002';
const setStep = (s: Session, step: string) => h.t.db.update(users).set({ onboardingStep: step }).where(eq(users.id, s.user.id));

describe('message.send', () => {
  it('온보딩 전(autonomy 이전)에는 받지 않고 오류 프레임만 보낸다(저장·대화 차례 없음)', async () => {
    const s = await newSession(h); // terms 단계
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: CID1, text: '안녕' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'onboarding_required', clientId: CID1 });
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toHaveLength(0);
    expect(h.chatJobs.filter((j) => j.userId === s.user.id)).toHaveLength(0);
  });

  it('사용자당 분당 한도를 넘으면 저장도 대화 차례도 없이 rate_limited', async () => {
    const s = await newSession(h);
    await setStep(s, 'done');
    await h.redis.set(`pickle:rate:${s.user.id}:${Math.floor(h.clock.now / 60_000)}`, String(h.config.chatRatePerMinute), 'EX', 120);
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: CID1, text: '안녕' });
    expect((await c.waitForFrame('error')).payload).toEqual({ code: 'rate_limited', clientId: CID1 });
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toHaveLength(0);
  });

  it('말투 화면에서 고른 말은 모델을 기다리지 않고 바로 저장한다', async () => {
    const s = await newSession(h);
    await setStep(s, 'done');
    await h.t.db.insert(pickles).values({ userId: s.user.id, name: '콩이' }).onConflictDoNothing();
    const style = async () => (await h.t.db.select({ style: pickles.speechStyle }).from(pickles).where(eq(pickles.userId, s.user.id)))[0]!.style;
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: CID1, text: '편하게 말해 줘' });
    await c.waitForFrame('message.created');
    expect(await style()).toBe('casual');
  });

  it('말투 화면이 보내는 말을 앱의 문자열과 똑같이 안다', () => {
    // 경로를 그대로 적는다: CI 가 시험에서 이 경로를 찾아 이 파일이 바뀌면 서버 검사를 돌린다.
    for (const path of [
      '../../../../android/ui/src/commonMain/composeResources/values/strings_speech.xml',
      '../../../../android/ui/src/commonMain/composeResources/values-en/strings_speech.xml',
      '../../../../android/ui/src/commonMain/composeResources/values-ja/strings_speech.xml',
      '../../../../android/ui/src/commonMain/composeResources/values-zh/strings_speech.xml',
      '../../../../android/ui/src/commonMain/composeResources/values-tr/strings_speech.xml',
    ]) {
      const xml = readFileSync(new URL(path, import.meta.url), 'utf8');
      for (const style of ['polite', 'casual']) expect(screenStyleOf(new RegExp(`name="speech_${style}_say">([^<]*)<`).exec(xml)![1]!)).toBe(style);
    }
  });

  it('UUID 가 아닌 clientId(서버가 쓰는 setup:choice 같은 이름)는 1008', async () => {
    const s = await newSession(h);
    await setStep(s, 'done');
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: 'setup:choice', text: '안녕' });
    expect(await c.waitClosed()).toMatchObject({ code: 1008 });
  });

  it('같은 clientId 재전송은 같은 ack 이고 메시지는 한 줄, 대화 차례도 한 번', async () => {
    const s = await newSession(h);
    await setStep(s, 'done');
    const c = await connect(s, 0);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: CID1, text: '안녕' });
    const ack1 = await c.waitForFrame('message.ack');
    c.send('message.send', { clientId: CID1, text: '안녕' });
    const ack2 = await c.until(() => c.frames.filter((f) => f.type === 'message.ack')[1]);
    expect(ack2.payload).toEqual(ack1.payload);
    const rows = await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ role: 'user', kind: 'text', body: { text: '안녕' }, clientId: CID1 });
    expect(h.chatJobs.filter((j) => j.userId === s.user.id)).toEqual([{ kind: 'turn', userId: s.user.id, messageId: ack1.payload.messageId }]);
    // 내 말도 message.created 이벤트로 나간다(다른 기기·재생용)
    expect((await c.waitForFrame('message.created')).payload).toMatchObject({ message: { id: ack1.payload.messageId, role: 'user', seq: 1 } });
  });

  it('잘못된 메시지는 1008 로 닫는다', async () => {
    const s = await newSession(h);
    const c = await connect(s);
    await c.waitForFrame('hello');
    c.send('message.send', { clientId: 'x' });
    expect(await c.waitClosed()).toMatchObject({ code: 1008 });
  });
});

describe('choice.select', () => {
  const seedChoice = async (s: Session) => {
    await h.t.db.update(users).set({ onboardingStep: 'autonomy' }).where(eq(users.id, s.user.id));
    await h.t.db.insert(pickles).values({ userId: s.user.id, name: '피클', readyAt: new Date(h.clock.now) });
    const body = { purpose: 'autonomy', text: '어디까지 알아서 할까요?', options: AUTONOMY_OPTIONS };
    return (await postMessage(h.t.db, h.redis, { userId: s.user.id, role: 'pickle', kind: 'choice', body })).message.id;
  };

  it('자율 수준을 저장하고 done 으로 넘기며 확인 작업을 한 번만 낸다', async () => {
    const s = await newSession(h);
    const messageId = await seedChoice(s);
    const c = await connect(s);
    await c.waitForFrame('hello');
    c.send('choice.select', { messageId, choiceId: 'ask_irreversible' });
    c.send('choice.select', { messageId, choiceId: 'ask_always' }); // 두 번째는 무시
    c.send('message.send', { clientId: CID2, text: '끝' }); // 앞 둘이 처리된 뒤에야 ack 가 온다
    await c.waitForFrame('message.ack');
    const jobs = await h.waitJobs(s.user.id, 2);
    // 고른 것이 내 말풍선으로 남는다(「제목: 설명」)
    const [bubble] = (await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).filter((m) => m.clientId === `choice:${messageId}`);
    expect(bubble).toMatchObject({ role: 'user', kind: 'text', body: { text: `${AUTONOMY_OPTIONS[1]!.title}: ${AUTONOMY_OPTIONS[1]!.description}` } });
    expect(jobs.filter((j) => j.kind === 'choice')).toEqual([{ kind: 'choice', userId: s.user.id, messageId, choiceId: 'ask_irreversible' }]);
    const [p] = await h.t.db.select().from(pickles).where(eq(pickles.userId, s.user.id));
    expect(p!.autonomy).toBe('ask_irreversible');
    const [u] = await h.t.db.select().from(users).where(eq(users.id, s.user.id));
    expect(u!.onboardingStep).toBe('done');
    const [m] = await h.t.db.select().from(messages).where(eq(messages.id, messageId));
    expect(m!.body).toMatchObject({ selected: 'ask_irreversible' });
  });

  it('화면에서 먼저 바꾼 뒤 남은 첫 선택지를 누르면 고른 값이 되고 autonomy.changed 가 온다', async () => {
    const s = await newSession(h);
    const messageId = await seedChoice(s);
    const put = await h.app.inject({ method: 'PUT', url: '/v1/pickle/autonomy', headers: bearer(s), payload: { autonomy: 'ask_when_needed' } });
    expect(put.statusCode).toBe(200);
    const c = await connect(s);
    await c.waitForFrame('hello');
    c.send('choice.select', { messageId, choiceId: 'ask_irreversible' });
    expect(await c.waitForFrame('autonomy.changed')).toMatchObject({ payload: { autonomy: 'ask_irreversible' } });
    const [p] = await h.t.db.select().from(pickles).where(eq(pickles.userId, s.user.id));
    expect(p!.autonomy).toBe('ask_irreversible');
  });

  it('모르는 선택지나 남의 메시지는 1008 로 닫는다', async () => {
    const s = await newSession(h);
    const messageId = await seedChoice(s);
    const c = await connect(s);
    await c.waitForFrame('hello');
    c.send('choice.select', { messageId, choiceId: 'nope' });
    expect(await c.waitClosed()).toMatchObject({ code: 1008 });
  });
});

describe('GET /v1/messages', () => {
  it('seq 기준으로 쪽을 넘기고 lastEventId 를 함께 준다', async () => {
    const s = await newSession(h);
    for (const t of ['a', 'b', 'c', 'd', 'e']) await pickleSays(s, t);
    const get = async (q: string) => (await h.app.inject({ method: 'GET', url: `/v1/messages${q}`, headers: bearer(s) })).json() as { messages: Array<{ seq: number; body: { text: string } }>; lastEventId: number };
    const latest = await get('?limit=2');
    expect(latest.messages.map((m) => m.body.text)).toEqual(['d', 'e']);
    expect(latest.lastEventId).toBe(5);
    const older = await get(`?before=${latest.messages[0]!.seq}&limit=2`);
    expect(older.messages.map((m) => m.body.text)).toEqual(['b', 'c']);
    expect((await get('?before=2')).messages.map((m) => m.body.text)).toEqual(['a']);
    expect((await h.app.inject({ method: 'GET', url: '/v1/messages?limit=0', headers: bearer(s) })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'GET', url: '/v1/messages' })).statusCode).toBe(401);
  });

  it('남의 메시지는 보이지 않는다', async () => {
    const mine = await newSession(h);
    const other = await newSession(h);
    await pickleSays(other, '남의 것');
    const res = await h.app.inject({ method: 'GET', url: '/v1/messages', headers: bearer(mine) });
    expect(res.json().messages).toEqual([]);
  });
});
