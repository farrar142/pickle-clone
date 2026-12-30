// 명세 14 §18.2 SIP e2e: 진짜 LiveKit·livekit-sip 로 가짜 상대에게 TLS·SRTP 로 건다. `deploy/fake-carrier/test.sh` 가 띄우고 돌린다.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { eq } from 'drizzle-orm';
import { SipClient } from 'livekit-server-sdk';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { calls, phoneBlocks, phoneCalls, phoneUsage } from '@pickle/db';
import { loadPhoneSettings, type PhoneSipSettings } from '@pickle/protocol';
import { type DialRequest, type DialResult, type RoomSession, type SipLine } from '@pickle/voice';
import { StubSpeechToText, StubTextToSpeech } from '@pickle/voice/testing';
import { PhraseCache, runCall, type AgentDeps } from '../src/agent.js';
import { createLiveKitTransport } from '../src/livekit.js';
import type { PhoneSessionDeps } from '../src/phoneSession.js';
import { createSipLines } from '../src/sipLine.js';
import { textReply, toolReply } from '../../worker/tests/computerHelpers.js';
import { createEnv, newSettingUser, type Env } from '../../worker/tests/helpers.js';
import { OPENING, router, tool } from '../../worker/tests/realPhoneHelpers.js';
import { loudness } from './voiceHelpers.js';

const url = process.env.SIP_E2E_LIVEKIT_URL;

const NUMBER = {
  greeting: '0200000001',
  announcement: '0200000002',
  silent: '0200000003',
  voicemail: '0200000004',
  unanswered: '0200000005',
  busy: '0200000486',
  decline: '0200000603',
  unknown: '0200000404',
  unavailable: '0200000503',
  talker: '0200000006',
  menu: '0200000007',
  shop: '0200000011',
  full: '0200000014',
  shopMenu: '0200000015',
  hours: '0200000016',
  otherTime: '0200000012',
  offCard: '0200000017',
};

/** 사람 소리로 셀 만한 크기(PCM16 RMS). */
const LOUD = 500;

function loud(pcm: Int16Array): boolean {
  let sum = 0;
  for (const v of pcm) sum += v * v;
  return Math.sqrt(sum / pcm.length) > LOUD;
}

/** 끊을 때까지 이어지는 440Hz. 상대가 듣는지 보는 소리다. */
async function* tone(signal: AbortSignal): AsyncIterable<Int16Array> {
  for (let frame = 0; !signal.aborted; frame++) {
    yield Int16Array.from({ length: 480 }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 440 * (frame * 480 + i)) / 24000)));
  }
}

/** 가짜 상대는 소리가 있어야 말이 끝난 것을 안다. 글자당 0.1초. */
class ToneTextToSpeech extends StubTextToSpeech {
  override async *synth(text: string, _voice: string | null, signal: AbortSignal): AsyncIterable<Int16Array> {
    this.spoken.push(text);
    let left = text.length * 5;
    if (left === 0) return;
    for await (const frame of tone(signal)) {
      yield frame;
      if (--left === 0) return;
    }
  }
}

/** 사람이 한마디 하는 만큼의 440Hz. 첫 말은 상대가 트랙을 받기까지 앞이 잘리므로 1.5초를 낸다. */
async function* word(): AsyncIterable<Int16Array> {
  let frames = 75;
  for await (const frame of tone(new AbortController().signal)) {
    yield frame;
    if (--frames === 0) return;
  }
}

/** 가짜 상대의 콘솔 명령. `SIP_E2E_LOGS` 의 `logs …` 자리에 `exec` 를 둔다. */
function asterisk(command: string): void {
  execFileSync('docker', [...process.env.SIP_E2E_LOGS!.split(' ').slice(1, -3), 'exec', '-T', 'fake-carrier', 'asterisk', '-rx', command]);
}

function logs(...services: string[]): string {
  const [command, ...args] = process.env.SIP_E2E_LOGS!.split(' ');
  return execFileSync(command!, [...args, ...services], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/** 컨테이너 로그를 따라 읽으며 줄을 기다린다. */
class Logs {
  readonly lines: string[] = [];
  private waiters: Array<() => void> = [];
  private readonly child: ChildProcess;

  constructor(service: string) {
    const [command, ...args] = process.env.SIP_E2E_LOGS!.split(' ');
    this.child = spawn(command!, [...args, '-f', service], { stdio: ['ignore', 'pipe', 'ignore'] });
    createInterface({ input: this.child.stdout! }).on('line', (line) => {
      this.lines.push(line);
      for (const w of this.waiters.splice(0)) w();
    });
  }

  /** `from` 번째 줄부터 본다. */
  async wait(pattern: RegExp, from: number): Promise<string> {
    for (let i = from; ; i++) {
      while (i >= this.lines.length) await new Promise<void>((done) => this.waiters.push(done));
      if (pattern.test(this.lines[i]!)) return this.lines[i]!;
    }
  }

  close(): void {
    this.child.kill();
  }
}

describe.skipIf(!url)('SIP e2e(가짜 상대)', () => {
  const livekit = { url: url!, publicUrl: url!, apiKey: process.env.LIVEKIT_API_KEY!, apiSecret: process.env.LIVEKIT_API_SECRET! };
  const sip = { carrier: 'fake', host: 'fake-carrier', port: 5061, username: 'pickle', password: 'fake-secret', number: '07000000000' } as PhoneSipSettings;
  // describe 본문은 건너뛸 때도 실행되므로, 주소가 필요한 것은 beforeAll 에서 만든다.
  let transport: ReturnType<typeof createLiveKitTransport>;
  let lines: ReturnType<typeof createSipLines>;
  const rooms: Array<{ name: string; session: RoomSession }> = [];
  let fake: Logs;
  const participants = vi.spyOn(SipClient.prototype, 'createSipParticipant');

  beforeAll(async () => {
    transport = createLiveKitTransport(livekit);
    lines = createSipLines(livekit, sip);
    fake = new Logs('fake-carrier');
    await lines.trunk();
  });

  afterAll(async () => {
    participants.mockRestore();
    fake?.close();
    for (const { name, session } of rooms) {
      await session.leave().catch(() => {});
      await transport.deleteRoom(name).catch(() => {});
    }
  });

  async function call(number: string, options: { ringSeconds?: number; maxSeconds?: number; line?: (room: RoomSession) => SipLine } = {}) {
    const name = `e2e-${randomUUID()}`;
    await transport.createRoom(name);
    const session = await transport.join(name, 'agent');
    rooms.push({ name, session });
    // 상대의 소리와 입장은 걸기 전부터 듣는다.
    const heard = new Promise<void>((done) => session.onAudio((pcm) => loud(pcm) && done()));
    const left = new Promise<void>((done) => session.onParticipant((_, here) => !here && done()));
    const line = (options.line ?? lines.line)(session);
    const request: DialRequest = {
      phoneCallId: randomUUID(),
      userId: randomUUID(),
      callId: name,
      room: name,
      number,
      ringSeconds: options.ringSeconds ?? 20,
      maxSeconds: options.maxSeconds ?? 30,
    };
    const dial = (signal = new AbortController().signal) => line.dial(request, signal);
    return { session, line, dial, heard, left };
  }

  /**
   * 거절을 보는 발신. livekit-sip v1.30.0 은 가끔 최종 응답을 놓쳐 `network` 가 된다(livekit/sip#950). 그때만 한 번 더 건다.
   * 고친 판의 이미지로 올리면 지운다.
   */
  async function refused(number: string, options?: Parameters<typeof call>[1]): Promise<DialResult> {
    const dial = async () => (await call(number, options)).dial();
    const first = await dial();
    if (first.kind !== 'failed' || first.reason !== 'network') return first;
    const at = participants.mock.calls.findLastIndex((args) => args[1] === number);
    const error: unknown = await participants.mock.results[at]?.value.then(() => null, (e: unknown) => e);
    const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.warn(`SIP 다시 걸기: ${text.replace(/sips?:\S+|\+?\d{7,}/g, '…')}`);
    return dial();
  }

  /** 상대가 방에서 사라질 때까지. 나간 사건은 지우기 요청의 응답보다 늦게 올 수 있다. */
  async function gone(c: { session: RoomSession; left: Promise<void> }): Promise<void> {
    if (c.session.participants().length > 0) await c.left;
    expect(c.session.participants()).toEqual([]);
  }

  it('울린 뒤에 받고, 양쪽 소리와 DTMF 가 가고, 끊으면 상대도 끊긴다', async () => {
    const from = fake.lines.length;
    const c = await call(NUMBER.greeting);
    let answered = false;
    const dialed = c.dial().then((r) => ((answered = true), r));
    await fake.wait(/FAKE ringing 0200000001/, from);
    expect(answered).toBe(false);
    expect((await dialed).kind).toBe('answered');
    await c.heard;
    // 상대는 인사를 마친 뒤부터 듣는다. 들었다고 적을 때까지 소리를 낸다.
    const talking = new AbortController();
    const talk = c.session.play(tone(talking.signal), talking.signal);
    expect(await fake.wait(/FAKE heard/, from)).toContain('NOISE');
    talking.abort();
    await talk;
    for (const digit of '1234') await c.line.sendDtmf(digit);
    expect(await fake.wait(/FAKE dtmf/, from)).toContain('FAKE dtmf 1234');
    await c.line.hangup();
    await fake.wait(/FAKE ended/, from);
  }, 20_000);

  it('긴 안내와 사서함은 소리가 오고, 말없이 받아도 받은 것이다', async () => {
    const [announcement, voicemail, silent] = await Promise.all([call(NUMBER.announcement), call(NUMBER.voicemail), call(NUMBER.silent)]);
    const results = await Promise.all([announcement.dial(), voicemail.dial(), silent.dial()]);
    expect(results.map((r) => r.kind)).toEqual(['answered', 'answered', 'answered']);
    await Promise.all([announcement.heard, voicemail.heard]);
    await Promise.all([announcement, voicemail, silent].map((c) => c.line.hangup()));
  }, 20_000);

  it('가게는 조용해질 때까지 대답하고, 번호마다 정한 말을 한다', async () => {
    // 조용해서 끊는 30초와 안내의 20초를 당긴다. livekit-sip 은 15초 동안 소리가 안 오면 끊으므로, 그보다 길게 조용해도 상대가 남는지 본다.
    asterisk('dialplan set global QUIET 17');
    asterisk('dialplan set global MENU_WAIT 2');
    const from = fake.lines.length;
    const say = (number: string) => new RegExp(`FAKE (say|listening|hung up) ${number}(?: (\\w+))?`);

    /** 상대가 들을 때마다 `words` 번까지 말한다. 상대가 끊을 때까지 한 말의 이름과, 마지막으로 듣기 시작해 끊기까지의 초를 돌려준다. */
    async function converse(number: string, words: number): Promise<{ said: string[]; quiet: number }> {
      const c = await call(number, { maxSeconds: 90 });
      expect((await c.dial()).kind).toBe('answered');
      const said: string[] = [];
      let listened = Date.now();
      for (let at = from; ; ) {
        const line = await fake.wait(say(number), at);
        at = fake.lines.indexOf(line, at) + 1;
        const [, what, name] = say(number).exec(line)!;
        if (what === 'hung up') return { said, quiet: (Date.now() - listened) / 1000 };
        if (what === 'say') said.push(name!);
        else {
          listened = Date.now();
          if (words-- > 0) await c.session.play(word(), new AbortController().signal);
        }
      }
    }

    /** 안내를 두 번 들은 뒤에 0번을 누른다. */
    async function menu(): Promise<void> {
      const c = await call(NUMBER.shopMenu, { maxSeconds: 90 });
      expect((await c.dial()).kind).toBe('answered');
      const announced = new RegExp(`FAKE say ${NUMBER.shopMenu} announcement`);
      const first = await fake.wait(announced, from);
      await fake.wait(announced, fake.lines.indexOf(first, from) + 1);
      await c.line.sendDtmf('0');
      await fake.wait(new RegExp(`FAKE say ${NUMBER.shopMenu} shop`), from);
      await c.line.hangup();
    }

    /** 「기다려 달라」는 말과 되읽기가 1.5초보다 붙어서 온 뒤와, 한참 뒤에 되읽기를 한 번 더 들은 뒤에도 답하는지 본다. */
    async function readback(): Promise<void> {
      const c = await call(NUMBER.otherTime, { maxSeconds: 90 });
      expect((await c.dial()).kind).toBe('answered');
      let at = from;
      const next = async (what: string) => {
        const pattern = new RegExp(`FAKE ${what}`);
        at = fake.lines.indexOf(await fake.wait(pattern, at), at) + 1;
      };
      const speak = () => c.session.play(word(), new AbortController().signal);
      const listening = `listening ${NUMBER.otherTime}`;
      for (const answer of ['go', 'other_time']) {
        await next(listening);
        await speak();
        await next(`say ${NUMBER.otherTime} ${answer}`);
      }
      await next(listening);
      await speak();
      await delay(500);
      await speak();
      await next(`say ${NUMBER.otherTime} right`);
      await next(listening);
      // 당긴 QUIET(17초)보다 오래 조용해도 끊지 않는다.
      await delay(18_000);
      await speak();
      await next(`say ${NUMBER.otherTime} right`);
      await c.line.hangup();
    }

    /** 카드에 없는 것을 물은 뒤 「확인해 볼게요」를 듣고, 그다음에 온 답을 되말하고 받는지 본다. */
    async function offCard(): Promise<void> {
      const c = await call(NUMBER.offCard, { maxSeconds: 90 });
      expect((await c.dial()).kind).toBe('answered');
      let at = from;
      const next = async (what: string) => {
        const pattern = new RegExp(`FAKE ${what}`);
        at = fake.lines.indexOf(await fake.wait(pattern, at), at) + 1;
      };
      const speak = () => c.session.play(word(), new AbortController().signal);
      const listening = `listening ${NUMBER.offCard}`;
      for (const answer of ['go', 'baby_chair']) {
        await next(listening);
        await speak();
        await next(`say ${NUMBER.offCard} ${answer}`);
      }
      await next(listening);
      await speak();
      await next(`waiting ${NUMBER.offCard}`);
      await speak();
      await next(`say ${NUMBER.offCard} echo`);
      await next(`say ${NUMBER.offCard} ok`);
      await c.line.hangup();
    }

    const [shop, full, hours] = await Promise.all([converse(NUMBER.shop, 4), converse(NUMBER.full, 4), converse(NUMBER.hours, 4), menu(), readback(), offCard()]);
    expect({ shop: shop.said, full: full.said, hours: hours.said }).toEqual({
      shop: ['shop', 'go', 'ok', 'right', 'right'],
      full: ['shop', 'go', 'full', 'full_again'],
      hours: ['shop', 'go', 'hours', 'right', 'right'],
    });
    expect(Math.min(shop.quiet, hours.quiet)).toBeGreaterThan(17);
  }, 90_000);

  it('거절·없는 번호·업체 오류를 나눈다', async () => {
    expect(await Promise.all([NUMBER.busy, NUMBER.decline, NUMBER.unknown, NUMBER.unavailable].map((number) => refused(number)))).toEqual([
      { kind: 'declined' },
      { kind: 'declined' },
      { kind: 'failed', reason: 'unknown_number' },
      { kind: 'failed', reason: 'capacity' },
    ]);
  }, 20_000);

  it('받지 않으면 울림 한도에서 no_answer 다', async () => {
    const c = await call(NUMBER.unanswered, { ringSeconds: 3 });
    expect(await c.dial()).toEqual({ kind: 'no_answer' });
  }, 20_000);

  it('울리는 동안 끊으면 참가자를 지우고 상대의 울림도 멎는다', async () => {
    const from = fake.lines.length;
    const c = await call(NUMBER.unanswered);
    const abort = new AbortController();
    const dialed = c.dial(abort.signal);
    await fake.wait(/FAKE ringing 0200000005/, from);
    abort.abort();
    expect((await dialed).kind).not.toBe('answered');
    await fake.wait(/FAKE ended/, from);
    await gone(c);
  }, 20_000);

  it('울리기 전에 끊어도 참가자가 남지 않는다', async () => {
    const c = await call(NUMBER.unanswered);
    const abort = new AbortController();
    const dialed = c.dial(abort.signal);
    abort.abort();
    expect((await dialed).kind).not.toBe('answered');
    await gone(c);
  }, 20_000);

  it('암호가 틀리면 auth 다', async () => {
    const wrong = createSipLines(livekit, { ...sip, password: 'wrong' });
    try {
      expect(await refused(NUMBER.greeting, { line: wrong.line })).toEqual({ kind: 'failed', reason: 'auth' });
    } finally {
      // 트렁크는 하나라 다음 실행을 위해 되돌린다.
      await createSipLines(livekit, sip).trunk();
    }
  }, 20_000);

  it('전에 만든 수신 트렁크를 지우면 걸어 온 전화는 거절된다', async () => {
    const client = new SipClient(livekit.url.replace(/^ws/, 'http'), livekit.apiKey, livekit.apiSecret);
    const trunk = await client.createSipInboundTrunk('pickle-inbound', [], { allowedAddresses: ['0.0.0.0/0'] });
    await client.createSipDispatchRule({ type: 'callee', roomPrefix: 'phone-in' }, { name: 'pickle-inbound', trunkIds: [trunk.sipTrunkId] });
    await lines.removeInbound();
    expect([await client.listSipInboundTrunk(), await client.listSipDispatchRule()]).toEqual([[], []]);
    const seen = fake.lines.length;
    asterisk(`channel originate Local/${NUMBER.greeting}@inbound-out extension s@inbound-talk`);
    expect(await fake.wait(/FAKE inbound dial/, seen)).not.toContain('ANSWER');
  }, 20_000);

  it('livekit 과 livekit-sip 로그에 번호가 남지 않고, offer 가 거절되지 않는다', () => {
    const log = logs('livekit', 'livekit-sip');
    // 국내 꼴, +82 꼴, sip: 주소의 사용자 부분 모두 남지 않는다.
    expect(log.match(/.*(0200000\d{3}|07000000000|827000000000|sips?:(?!\*\*\*@)[^\s"@]+@).{0,60}/g)).toBeNull();
    // 거절되면 그 참가자의 소리가 상대에게 가지 않는다. 앞의 시험이 소리를 못 보내 시간 초과가 나면 까닭이 여기에 남는다.
    expect(log.match(/remote description exceeds transport limits/g)).toBeNull();
  });
});

describe.skipIf(!url)('SIP e2e: 통화 세션', () => {
  const livekit = { url: url!, publicUrl: url!, apiKey: process.env.LIVEKIT_API_KEY!, apiSecret: process.env.LIVEKIT_API_SECRET! };
  const sip = { carrier: 'fake', host: 'fake-carrier', port: 5061, username: 'pickle', password: 'fake-secret', number: '07000000000' } as PhoneSipSettings;
  const NOW = new Date('2026-12-23T03:00:00Z');
  const BOOK = { date: '2027-01-02', time: '15:00' };
  let e: Env;
  let fake: Logs;

  beforeAll(async () => {
    e = await createEnv();
    fake = new Logs('fake-carrier');
    await createSipLines(livekit, sip).trunk();
  });
  afterAll(async () => {
    fake?.close();
    await e?.close();
  });

  /** 상대의 말은 `heard` 의 차례대로 받아써진다. */
  async function session(number: string, heard: string[], model: (last: string) => unknown) {
    const userId = await newSettingUser(e);
    const [row] = await e.t.db.insert(calls).values({ userId, kind: 'phone', createdAt: NOW }).returning();
    const callId = row!.id;
    const [phone] = await e.t.db
      .insert(phoneCalls)
      .values({ userId, practice: false, kind: 'book', label: '식당', purpose: '자리 예약', terms: BOOK, number, status: 'dialing', callId, calledAt: NOW })
      .returning();
    await e.t.db.insert(phoneUsage).values({ callId, phoneCallId: phone!.id, direction: 'outbound', periodStart: NOW, reservedMinutes: 2 });
    const stt = new StubSpeechToText();
    for (const text of heard) stt.say(text);
    const lines = createSipLines(livekit, sip);
    const started = Date.now();
    const deps: AgentDeps & Pick<PhoneSessionDeps, 'guard'> = {
      db: e.t.db, redis: e.redis, now: () => new Date(NOW.getTime() + Date.now() - started), router: router(model).router, queues: e.queues,
      clock: { now: Date.now, after: (ms, fn) => { const timer = setTimeout(fn, ms); return () => clearTimeout(timer); } },
      transport: createLiveKitTransport(livekit),
      speech: () => ({ stt, tts: new ToneTextToSpeech() }),
      detector: () => loudness,
      turn: async function* () {},
      subscriber: e.subscriber,
      phrases: new PhraseCache(),
      sipLine: lines.line,
      realPhone: { plan: loadPhoneSettings({}, false).phonePlan, numberHashKey: 'k' },
      guard: { check: async ({ text }) => ({ ok: true, text }) } as PhoneSessionDeps['guard'],
    };
    await runCall(deps, { callId, userId }, new AbortController().signal);
    return (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phone!.id)))[0]!;
  }

  it('걸고, 되읽은 뒤의 긍정으로 확정한다', async () => {
    const phone = await session(NUMBER.talker, ['여보세요?', '네', '네 됩니다', '네 맞아요'], (last) => {
      if (last.includes('됩니다')) return tool('confirm_back', BOOK);
      if (last.includes('맞아요')) return tool('end_call', { outcome: 'done', agreed: 'yes' });
      return textReply(OPENING);
    });
    expect(phone).toMatchObject({ status: 'completed', outcome: 'done', result: { outcome: 'done', agreed: 'yes', ...BOOK } });
  }, 60_000);

  it('거절하면 끊고 그 번호를 막는다', async () => {
    const before = (await e.t.db.select().from(phoneBlocks)).length;
    const phone = await session(NUMBER.talker, ['여보세요?', '네', '다시 전화하지 마세요'], (last) => (last.includes('다시 전화') ? tool('end_call', { outcome: 'refused' }) : textReply(OPENING)));
    expect(phone).toMatchObject({ status: 'completed', outcome: 'refused' });
    expect(await e.t.db.select().from(phoneBlocks)).toHaveLength(before + 1);
  }, 60_000);

  it('자동 안내에 번호를 누르면 상대가 받는다', async () => {
    const from = fake.lines.length;
    let turns = 0;
    await session(NUMBER.menu, ['예약은 일 번을 눌러 주세요'], () => (++turns === 1 ? toolReply([{ id: 'k', name: 'line_kind', input: { kind: 'ars' } }, { id: 'd', name: 'send_dtmf', input: { digit: '1' } }]) : textReply('네.')));
    expect(await fake.wait(/FAKE dtmf/, from)).toContain('FAKE dtmf 1');
  }, 60_000);
});
