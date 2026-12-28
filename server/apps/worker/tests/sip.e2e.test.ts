// 명세 14 §18.2 SIP e2e: 진짜 LiveKit·livekit-sip 로 가짜 상대에게 TLS·SRTP 로 건다. `deploy/fake-carrier/test.sh` 가 띄우고 돌린다.
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PhoneSipSettings } from '@pickle/protocol';
import type { DialRequest, RoomSession, SipLine } from '@pickle/voice';
import { createLiveKitTransport } from '../src/voice/livekit.js';
import { createSipLines } from '../src/voice/sipLine.js';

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

  beforeAll(async () => {
    transport = createLiveKitTransport(livekit);
    lines = createSipLines(livekit, sip);
    fake = new Logs('fake-carrier');
    await lines.trunk();
  });

  afterAll(async () => {
    fake?.close();
    for (const { name, session } of rooms) {
      await session.leave().catch(() => {});
      await transport.deleteRoom(name).catch(() => {});
    }
  });

  async function call(number: string, options: { ringSeconds?: number; line?: (room: RoomSession) => SipLine } = {}) {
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
      maxSeconds: 30,
    };
    const dial = (signal = new AbortController().signal) => line.dial(request, signal);
    return { session, line, dial, heard, left };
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

  it('거절·없는 번호·업체 오류를 나눈다', async () => {
    const dial = async (number: string) => (await call(number)).dial();
    expect(await Promise.all([NUMBER.busy, NUMBER.decline, NUMBER.unknown, NUMBER.unavailable].map(dial))).toEqual([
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
      const c = await call(NUMBER.greeting, { line: wrong.line });
      expect(await c.dial()).toEqual({ kind: 'failed', reason: 'auth' });
    } finally {
      // 트렁크는 하나라 다음 실행을 위해 되돌린다.
      await createSipLines(livekit, sip).trunk();
    }
  }, 20_000);

  it('livekit 과 livekit-sip 로그에 번호가 남지 않는다', () => {
    const [command, ...args] = process.env.SIP_E2E_LOGS!.split(' ');
    const log = execFileSync(command!, [...args, 'livekit', 'livekit-sip'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    expect(log).not.toMatch(/0200000\d{3}|07000000000/);
  });
});
