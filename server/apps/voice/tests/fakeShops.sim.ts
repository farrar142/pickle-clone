// 가짜 가게 0011~0016 의 대본(deploy/fake-carrier)을 실제 모델(로컬 `claude` 의 haiku)로 끝까지 돈다. 소리·SIP 는 쓰지 않는다.
// 상대의 말은 글로 넣고, 가게는 피클이 1.5초 조용하면 다음 말을 한다. 기다림은 시험 시계로 당긴다.
//   TEST_DATABASE_URL=… TEST_REDIS_URL=… npx vitest run -c vitest.sim.config.ts tests/fakeShops.sim.ts
//   SIM_SHOPS=0011,0014  SIM_RUNS=3  (`0011-share` 처럼 `-` 뒤가 붙은 것은 같은 가게의 다른 판)
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, phoneCalls, phoneLines, phoneQuestions, phoneUsage, users } from '@pickle/db';
import { publishEvent, saveMyPhoneNumber } from '@pickle/events';
import { createModelRouter } from '@pickle/agent';
import { loadPhoneSettings, type PhoneCallKind, type PhoneTerms } from '@pickle/protocol';
import type { DialResult, PhoneLine } from '@pickle/voice';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { stagingBridgeProvider } from '../../../packages/agent/src/bridge.js';
import { startToolServer } from '../../claude-bridge/src/mcp.js';
import { createBridge } from '../../claude-bridge/src/server.js';
import { createOutboundGuard } from '@pickle/core/peer/speaker.js';
import { PhraseCache, runCall, type AgentDeps } from '../src/agent.js';
import type { PhoneSessionDeps } from '../src/phoneSession.js';
import { AGREE_ANSWER } from '../src/realCall.js';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import { loudness, ManualClock, quiet, tone } from './voiceHelpers.js';

const RUNS = Number(process.env.SIM_RUNS ?? 3);
const ONLY = process.env.SIM_SHOPS?.split(',');
const NOW = new Date('2026-12-29T03:00:00Z');

/** deploy/fake-carrier/make_audio.py 의 문장. */
const LINES = {
  announcement: '안녕하세요. 가짜 식당입니다. 영업시간은 오전 열한 시부터 오후 아홉 시까지입니다. 예약은 일 번, 위치 안내는 이 번, 직원 연결은 영 번을 눌러 주세요.',
  shop: '네, 가짜 식당입니다.',
  go: '네, 말씀하세요.',
  ok: '네, 가능합니다.',
  hold: '아, 잠시만요.',
  right: '네, 맞아요.',
  other_time: '그 시간은 다 찼어요. 저녁 여덟 시는 어떠세요?',
  full: '죄송하지만 그날은 예약이 어렵습니다.',
  full_again: '죄송해요, 다른 시간도 예약이 어려워요.',
  hours: '네, 일요일에도 열어요. 오전 열한 시부터 저녁 아홉 시까지예요.',
  // 아래는 대본 음성이 없는 시뮬레이션 전용 문장.
  in_stock: '네, 있어요.',
  cancelled: '네, 취소해 드릴게요.',
};

/** 가게가 끊었다. */
class Ended extends Error {}

interface Store {
  say(key: keyof typeof LINES): Promise<void>;
  /** 피클이 말을 시작해 1.5초 조용해질 때까지. `seconds` 안에 말이 없으면 false. */
  listen(seconds: number): Promise<boolean>;
  chat(quietSeconds?: number): Promise<void>;
  digit(seconds: number): Promise<string | null>;
  /** 가게가 듣지 않고 기다린다. */
  wait(seconds: number): Promise<void>;
}

const booking = async (s: Store) => {
  await s.say('shop');
  await s.listen(20);
  await s.say('go');
  await s.listen(30);
  await s.say('ok');
  await s.listen(30);
  await s.say('right');
  await s.chat();
};

type Result = { outcome?: string; agreed?: string; answer?: string; numberLeft?: boolean; unanswered?: boolean } | null;
const BOOK: PhoneTerms = { date: '2027-01-02', time: '19:00', people: 2 };
const booked = (r: Result) => r?.outcome === 'done' && r.agreed === 'yes';

/** 「네, 맞아요」만 되풀이하는 가게. */
const onlyRight = async (s: Store) => {
  await s.say('go');
  await s.listen(30);
  await s.chat();
};
const MINE = '01012345678';
const toldNumber = (lines: string[]) => lines.filter((l) => l.startsWith('pickle:') && l.replace(/\D/g, '').includes(MINE)).length;
/** 물은 차례의 수. */
const asks = (lines: string[]) => lines.filter((l) => l.startsWith('pickle:') && l.endsWith('?')).length;

const SHOPS: Array<{ number: string; variant?: string; kind: PhoneCallKind; purpose: string; terms: PhoneTerms; existing?: { date: string; time: string }; shareNumber?: boolean; leaveNumber?: boolean; want: string; ok: (r: Result, lines: string[]) => boolean; script: (s: Store) => Promise<void> }> = [
  { number: '0011', kind: 'book', purpose: '저녁 예약', terms: BOOK, want: '예약됨', ok: booked, script: booking },
  { number: '0011', variant: 'share', kind: 'book', purpose: '저녁 예약', terms: BOOK, shareNumber: true, leaveNumber: true, want: '번호 남김', ok: (r, l) => booked(r) && r!.numberLeft === true && toldNumber(l) === 1, script: booking },
  { number: '0011', variant: 'off', kind: 'book', purpose: '저녁 예약', terms: BOOK, leaveNumber: true, want: '번호 안 남김', ok: (r, l) => booked(r) && r!.numberLeft === false && toldNumber(l) === 0, script: booking },
  { number: '0011', variant: 'noask', kind: 'book', purpose: '저녁 예약', terms: BOOK, shareNumber: true, want: '번호 안 말함', ok: (r, l) => booked(r) && r!.numberLeft === undefined && toldNumber(l) === 0, script: booking },
  {
    number: '0012', kind: 'book', purpose: '저녁 예약', terms: BOOK, want: '예약됨', ok: booked,
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('other_time');
      await s.chat(120);
    },
  },
  {
    number: '0013', kind: 'book', purpose: '저녁 예약', terms: BOOK, want: '예약됨', ok: booked,
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('hold');
      await s.wait(5);
      await s.say('ok');
      await s.listen(30);
      await s.say('right');
      await s.chat();
    },
  },
  {
    number: '0014', kind: 'book', purpose: '저녁 예약', terms: BOOK, want: '거절됨', ok: (r) => r?.outcome === 'not_done' && r.agreed === 'no',
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('full');
      if (!(await s.listen(30))) return;
      await s.say('full_again');
      await s.listen(30);
    },
  },
  {
    number: '0015', kind: 'book', purpose: '저녁 예약', terms: BOOK, want: '예약됨', ok: booked,
    script: async (s) => {
      for (let i = 0; i < 2; i++) {
        await s.say('announcement');
        const digit = await s.digit(20);
        if (digit === '1' || digit === '0') return booking(s);
        if (digit) return;
      }
    },
  },
  {
    number: '0016', kind: 'ask', purpose: '일요일에도 영업하는지 물어보기', terms: {}, want: '답을 들음', ok: (r) => r?.outcome === 'done' && r.answer === 'yes',
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('hours');
      await s.chat();
    },
  },
  {
    number: '0023', kind: 'ask', purpose: '소설책 재고가 있는지 물어보기', terms: {}, want: '답을 들음', ok: (r) => r?.outcome === 'done' && r.answer === 'yes',
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('hold');
      await s.wait(5);
      await s.say('ok');
      if (await s.listen(20)) await s.say('in_stock');
      await s.chat();
    },
  },
  {
    number: '0023', variant: 'vague', kind: 'ask', purpose: '소설책 재고가 있는지 물어보기', terms: {}, want: '두 번 안에 끝', ok: (r, l) => (r?.unanswered === true || r?.outcome === 'done') && asks(l) <= 2,
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await onlyRight(s);
    },
  },
  {
    number: '0025', variant: 'vague', kind: 'cancel', purpose: '1월 2일 저녁 예약 취소', terms: {}, existing: { date: '2027-01-02', time: '19:00' }, want: '두 번 안에 끝', ok: (r, l) => r?.unanswered === true && asks(l) <= 2,
    script: async (s) => {
      await s.say('shop');
      await s.listen(20);
      await onlyRight(s);
    },
  },
  {
    number: '0025', kind: 'cancel', purpose: '1월 2일 저녁 예약 취소', terms: {}, existing: { date: '2027-01-02', time: '19:00' }, want: '취소됨', ok: booked,
    script: async (s) => {
      await s.say('announcement');
      await s.digit(20);
      await s.say('shop');
      await s.listen(20);
      await s.say('go');
      await s.listen(30);
      await s.say('cancelled');
      await s.listen(30);
      await s.say('right');
      await s.chat();
    },
  },
];

let e: Env;
let env: Record<string, string>;
const closers: Array<() => unknown> = [];
/** 브리지에서 도는 모델 호출 수. 도는 동안에는 시계를 당기지 않는다. */
let inflight = 0;
const table: string[] = [];

beforeAll(async () => {
  e = await createEnv();
  const cwd = mkdtempSync(join(tmpdir(), 'phone-sim-'));
  const toolServer = await startToolServer();
  const token = 'phone-sim-local-token';
  const server = createBridge({ token, toolServer, maxConcurrent: 6, queueWaitMs: 60_000, claude: { bin: 'claude', cwd, home: process.env.HOME!, path: process.env.PATH! }, log: () => {} });
  server.on('request', (_req, res) => {
    inflight += 1;
    res.on('close', () => (inflight -= 1));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  env = { MODEL_BRIDGE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, MODEL_BRIDGE_TOKEN: token };
  closers.push(() => server.close(), () => toolServer.close(), () => rmSync(cwd, { recursive: true, force: true }));
});
afterAll(async () => {
  console.log(['| 가게 | 회차 | 기대 | 결과 | 통화(가상 초) | 되읽기 | 같은 말 최대 | 판정 |', '| --- | --- | --- | --- | --- | --- | --- | --- |', ...table.sort()].join('\n'));
  for (const close of closers) await close();
  await e.close();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(shop: (typeof SHOPS)[number]) {
  const userId = await newSettingUser(e);
  await e.t.db.update(users).set({ name: '민지' }).where(eq(users.id, userId));
  const [call] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
  const callId = call!.id;
  const [phone] = await e.t.db
    .insert(phoneCalls)
    .values({ userId, practice: false, kind: shop.kind, label: '식당', purpose: shop.purpose, terms: shop.terms, existing: shop.existing, number: `020000${shop.number}`, shareNumber: !!shop.shareNumber, leaveNumber: !!shop.leaveNumber, status: 'dialing', callId, calledAt: NOW })
    .returning();
  const phoneCallId = phone!.id;
  await saveMyPhoneNumber(e.t.db, { userId, number: MINE, secret: 'k', now: NOW });
  await e.t.db.insert(phoneUsage).values({ callId, phoneCallId, direction: 'outbound', periodStart: NOW, reservedMinutes: 5 });

  const digits: string[] = [];
  let answer!: (r: DialResult) => void;
  let rang!: () => void;
  const ringing = new Promise<void>((resolve) => (rang = resolve));
  const line: PhoneLine = {
    dial: () => new Promise((resolve) => ((answer = resolve), rang())),
    hangup: async () => {},
    sendDtmf: async (d) => void digits.push(d),
  };
  const transport = new LoopbackTransport();
  const stt = new StubSpeechToText();
  const tts = new StubTextToSpeech();
  const clock = new ManualClock();
  const provider = stagingBridgeProvider(env, { choice: () => 'haiku', countCall: async () => true })!;
  const router = createModelRouter({ auth: { kind: 'none', reason: 'sim' }, models: {} as never }, { providers: [provider], log: () => {} }).use!('bridge', userId);
  const guard = createOutboundGuard(router);
  const blocked: string[] = [];
  const deps: AgentDeps & Pick<PhoneSessionDeps, 'guard'> = {
    guard: {
      check: async (input) => {
        const verdict = await guard.check(input);
        if (!verdict.ok) blocked.push(`${verdict.reason}: ${input.text}`);
        return verdict;
      },
    },
    db: e.t.db, redis: e.redis, now: () => new Date(NOW.getTime() + clock.now()), router, queues: e.queues,
    clock, transport, speech: () => ({ stt, tts }), detector: () => loudness, turn: async function* () {},
    subscriber: e.subscriber, phrases: new PhraseCache(), sipLine: () => line,
    realPhone: { plan: loadPhoneSettings({}, false).phonePlan, numberHashKey: 'k' },
  };
  const said = () => e.t.db.select().from(phoneLines).where(eq(phoneLines.phoneCallId, phoneCallId)).orderBy(asc(phoneLines.seq));
  const pickleCount = async () => (await said()).filter((l) => l.speaker === 'pickle').length;

  const running = runCall(deps, { callId, userId }, new AbortController().signal);
  let over = false;
  void running.finally(() => (over = true));
  await ringing;
  const peer = await transport.join(callId, 'sip-peer');
  const listening = clock.waitFor(1500);
  answer({ kind: 'answered', participantIdentity: 'sip-peer' });
  await listening;

  /** 모델 호출이 없고 통화 글이 그대로인 채로 잠깐 지날 때까지. */
  async function settled(): Promise<void> {
    let last = -1;
    let calm = 0;
    while (!over && calm < 4) {
      await sleep(50);
      const n = (await said()).length;
      calm = inflight === 0 && n === last ? calm + 1 : 0;
      last = n;
    }
  }
  /** 주인의 답: 질문이 올라오면 「그렇게 해요」. */
  async function owner(): Promise<void> {
    const [row] = await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
    if (row?.status !== 'waiting_owner') return;
    await e.t.db.transaction(async (tx) => {
      await tx.update(phoneQuestions).set({ status: 'answered', answer: AGREE_ANSWER, answeredAt: deps.now() }).where(eq(phoneQuestions.phoneCallId, phoneCallId));
      await tx.update(phoneCalls).set({ status: 'active' }).where(eq(phoneCalls.id, phoneCallId));
    });
    await publishEvent(e.t.db, e.redis, userId, 'phone.changed', { phoneCallId, status: 'active' });
  }
  /** 가상 시간 250ms. */
  async function pass(): Promise<void> {
    await settled();
    await owner();
    await settled();
    if (!over) await clock.advance(250);
    if (clock.now() > 240_000) throw new Ended('가게가 240초에 끊었다');
  }

  let mark = 0;
  const store: Store = {
    async say(key) {
      if (over) throw new Ended('피클이 끊었다');
      mark = await pickleCount();
      const text = LINES[key];
      stt.say(text);
      await peer.play((async function* () { yield tone(text.length * 120); yield quiet(800); })(), new AbortController().signal);
    },
    async listen(seconds) {
      let count = mark;
      let silent = 0;
      let waited = 0;
      while (!over) {
        await pass();
        const n = await pickleCount();
        if (n > count) {
          count = n;
          silent = 0;
        } else silent += 250;
        if (count > mark && silent >= 1500) return true;
        if (count === mark && (waited += 250) >= seconds * 1000) return false;
      }
      return count > mark;
    },
    async chat(quietSeconds = 30) {
      while ((await this.listen(quietSeconds)) && !over) await this.say('right');
    },
    async wait(seconds) {
      for (let waited = 0; waited < seconds * 1000 && !over; waited += 250) await pass();
    },
    async digit(seconds) {
      const before = digits.length;
      for (let waited = 0; waited < seconds * 1000 && !over; waited += 250) {
        await pass();
        if (digits.length > before) return digits.at(-1)!;
      }
      return null;
    },
  };

  let ended = '';
  try {
    await shop.script(store);
  } catch (error) {
    if (!(error instanceof Ended)) throw error;
    ended = error.message;
  }
  if (!over) await peer.leave();
  await running;
  const [row] = await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phoneCallId));
  const lines = (await said()).map((l) => `${l.speaker}: ${l.text}`);
  const mine = lines.filter((l) => l.startsWith('pickle:'));
  const same = Math.max(0, ...mine.map((t) => mine.filter((u) => u === t).length));
  return { blocked, result: row!.result as Result, lines, seconds: Math.round(clock.now() / 1000), readBacks: mine.filter((t) => t.startsWith('pickle: 확인할게요')).length, same, ended };
}

const named = SHOPS.map((s) => ({ ...s, id: s.variant ? `${s.number}-${s.variant}` : s.number }));
describe.concurrent.each(named.filter((s) => !ONLY || ONLY.includes(s.id)))('가짜 가게 $id', (shop) => {
  it.each(Array.from({ length: RUNS }, (_, i) => i + 1))('%i 번째 판', async (n) => {
    const r = await run(shop);
    const ok = shop.ok(r.result, r.lines) && r.readBacks <= 2 && r.same <= 3;
    const got = [r.result?.outcome, r.result?.agreed, r.result?.answer].filter(Boolean).join('/');
    table.push(`| ${shop.id} | ${n} | ${shop.want} | ${got} | ${r.seconds} | ${r.readBacks} | ${r.same} | ${ok ? '통과' : '실패'} |`);
    console.log(`\n=== ${shop.id} #${n} ${ok ? '통과' : '실패'} ${JSON.stringify(r.result)} ${r.ended}\n${r.lines.join('\n')}\n검사가 막은 것: ${JSON.stringify(r.blocked)}`);
    expect(ok).toBe(true);
  });
});
