import { chargeUsage } from '@pickle/events';
import { storeLimits } from '@pickle/events/testing';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { GatewayStt, HttpVoiceGateway } from '@pickle/voice';
import { randomUUID } from 'node:crypto';
import { StubVoiceGateway } from '@pickle/voice/testing';
import type { SttSession } from '@pickle/voice';
import { messages, serverLimits, users } from '@pickle/db';
import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bearer, createHarness, newSession, type Harness, type Session } from './helpers.js';
import { TestWs } from './wsClient.js';
import { loadUsageSettings } from '@pickle/protocol';

/** 받은 소리를 그대로 세어 두는 인식기. `fail` 이면 게이트웨이가 거절한 것처럼 연다. */
const stt = {
  text: '내일 세 시에 치과',
  fail: false,
  opened: [] as Array<{ session: string; lang: string; samples: number[]; closed: boolean }>,
};
const gateway = new StubVoiceGateway();
const loads: Array<{ tts: boolean }> = [];
let down = false;

let h: Harness;
beforeAll(async () => {
  h = await createHarness(
    {},
    {
      dictation: {
        gateway: {
          health: async () => {
            if (down) throw new Error('down');
            return gateway.health();
          },
          load: async (opts) => void loads.push(opts),
        },
        stt: (session) => ({
          open: async (lang): Promise<SttSession> => {
            if (stt.fail) throw new Error('stt_busy');
            const seen = { session, lang, samples: [] as number[], closed: false };
            stt.opened.push(seen);
            let final: (text: string) => void = () => {};
            let partial: (text: string) => void = () => {};
            return {
              push: (pcm) => {
                for (const sample of pcm) seen.samples.push(sample);
                partial(`${seen.samples.length}`);
              },
              end: () => final(stt.text),
              onPartial: (listener) => void (partial = listener),
              onFinal: (listener) => void (final = listener),
              onError: () => {},
              close: () => void (seen.closed = true),
            };
          },
        }),
      },
    },
  );
});
afterAll(async () => {
  await h.close();
});
beforeEach(() => {
  down = false;
  stt.fail = false;
  stt.opened.length = 0;
  loads.length = 0;
  gateway.loaded = true;
  gateway.maxSessions = undefined;
  gateway.sessions = undefined;
  gateway.dictationStream = undefined;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const session = async (s: Session) =>
  (await h.app.inject({ method: 'POST', url: '/v1/dictation/session', headers: bearer(s), payload: { lang: 'ko' } })).json();

const pcm = Int16Array.from([1, -2, 300, -400]);
const transcribe = (s: Session, body: Buffer = Buffer.from(pcm.buffer), lang = 'ko') =>
  h.app.inject({
    method: 'POST',
    url: `/v1/dictation?lang=${lang}`,
    headers: { ...bearer(s), 'content-type': 'application/octet-stream' },
    payload: body,
  });

describe('받아쓰기 방식', () => {
  it('게이트웨이가 되면 서버 방식이고, 내려가 있거나 자리가 차면 기기 방식이다', async () => {
    const s = await newSession(h);
    expect(await session(s)).toEqual({ mode: 'server', maxSeconds: 60, loading: false });
    expect(loads).toEqual([{ tts: false }]);

    gateway.loaded = false;
    expect(await session(s)).toEqual({ mode: 'server', maxSeconds: 60, loading: true });

    gateway.maxSessions = 4;
    gateway.sessions = 4;
    expect(await session(s)).toEqual({ mode: 'device', maxSeconds: 600 });

    down = true;
    expect(await session(s)).toEqual({ mode: 'device', maxSeconds: 600 });

    // 하루 사용량이 소진이면 게이트웨이가 되어도 기기 방식이다.
    down = false;
    gateway.sessions = undefined;
    const userId = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    await chargeUsage(h.t.db, h.redis, userId, loadUsageSettings(process.env).dailyUnits, new Date(h.clock.now));
    expect(await session(s)).toEqual({ mode: 'device', maxSeconds: 600 });
  });

  it('게이트웨이 설정이 없으면 기기 방식이고 글로 바꾸지 않는다', async () => {
    const bare = await createHarness();
    try {
      const s = await newSession(bare);
      const r = await bare.app.inject({ method: 'POST', url: '/v1/dictation/session', headers: bearer(s), payload: {} });
      expect(r.json()).toEqual({ mode: 'device', maxSeconds: 600 });
      const t = await bare.app.inject({
        method: 'POST',
        url: '/v1/dictation',
        headers: { ...bearer(s), 'content-type': 'application/octet-stream' },
        payload: Buffer.from(pcm.buffer),
      });
      expect(t.statusCode).toBe(503);
    } finally {
      await bare.close();
    }
  });
});

describe('이어 올리는 받아쓰기', () => {
  const connect = async (s: Session) => {
    if (!h.app.server.listening) await h.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = h.app.server.address();
    return TestWs.connect(`ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/v1/dictation/stream?lang=ja`, s.accessToken);
  };

  it('새 게이트웨이면 길고 이어 올리는 방식을 알린다', async () => {
    const s = await newSession(h);
    gateway.dictationStream = true;
    expect(await session(s)).toEqual({ mode: 'server', maxSeconds: 600, loading: false, stream: true });
  });

  it('올리는 동안 중간 글을, 끝에 확정한 글을 주고 아무것도 남기지 않는다', async () => {
    const s = await newSession(h);
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const c = await connect(s);
    await c.waitForFrame('ready');
    c.ws.send(Buffer.from(pcm.buffer));
    expect(await c.waitForFrame('partial')).toMatchObject({ text: '4' });
    c.ws.send('{"type":"end"}');
    expect(await c.waitForFrame('final')).toMatchObject({ text: '내일 세 시에 치과' });
    expect((await c.waitClosed()).code).toBe(1000);
    expect(stt.opened).toEqual([{ session: expect.stringMatching(/^dict:/), lang: 'ja', samples: [...pcm], closed: true }]);
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toEqual([]);
    expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
  });

  it('인식기를 못 열거나 소진이면 error 로 닫는다', async () => {
    const s = await newSession(h);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    stt.fail = true;
    const refused = await connect(s);
    await refused.waitForFrame('error');
    expect((await refused.waitClosed()).code).toBe(1011);
    stt.fail = false;
    const userId = (await h.app.inject({ method: 'GET', url: '/v1/me', headers: bearer(s) })).json().user.id as string;
    await chargeUsage(h.t.db, h.redis, userId, loadUsageSettings(process.env).dailyUnits, new Date(h.clock.now));
    const spent = await connect(s);
    await spent.waitForFrame('error');
    expect(stt.opened).toEqual([]);
  });
});

describe('PCM → 글', () => {
  it('받아 적은 글만 돌려주고, 저절로 보내지 않으며 소리를 남기지 않는다', async () => {
    const s = await newSession(h);
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation(() => {}));
    const r = await transcribe(s, undefined, 'en');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ text: '내일 세 시에 치과' });
    expect(stt.opened).toEqual([{ session: expect.stringMatching(/^dict:[A-Za-z0-9-]+$/), lang: 'en', samples: [...pcm], closed: true }]);
    expect(await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id))).toEqual([]);
    expect(h.chatJobs.filter((j) => j.userId === s.user.id)).toEqual([]);
    expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
  });

  it('게이트웨이가 거절하면 503 이고, 로그에 소리와 글이 없다', async () => {
    const s = await newSession(h);
    const logged = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stt.fail = true;
    const r = await transcribe(s);
    expect(r.statusCode).toBe(503);
    expect(logged.mock.calls).toEqual([['dictation failed', 'Error']]);
  });

  it('빈 본문·홀수 바이트는 400, 600초를 넘으면 413', async () => {
    const s = await newSession(h);
    expect((await transcribe(s, Buffer.alloc(0))).statusCode).toBe(400);
    expect((await transcribe(s, Buffer.alloc(3))).statusCode).toBe(400);
    expect((await transcribe(s, Buffer.alloc(600 * 32_000 + 64 * 1024 + 2))).statusCode).toBe(413);
    expect(stt.opened).toEqual([]);
  });

  it('사용자마다 분당 6번이고, 넘으면 방식도 기기가 된다', async () => {
    const s = await newSession(h);
    for (let i = 0; i < 6; i++) expect((await transcribe(s)).statusCode).toBe(200);
    expect((await transcribe(s)).statusCode).toBe(429);
    expect(await session(s)).toEqual({ mode: 'device', maxSeconds: 600 });
    h.clock.now += 60_000;
    expect((await transcribe(s)).statusCode).toBe(200);
  });
});

describe('받아쓴 구간', () => {
  it('보낸 말에 남기고, 글 밖이거나 겹친 구간은 버린다', async () => {
    const s = await newSession(h);
    await h.t.db.update(users).set({ onboardingStep: 'done' }).where(eq(users.id, s.user.id));
    if (!h.app.server.listening) await h.app.listen({ host: '127.0.0.1', port: 0 });
    const addr = h.app.server.address();
    const c = await TestWs.connect(`ws://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/v1/ws`, s.accessToken);
    await c.waitForFrame('hello');
    c.send('message.send', {
      clientId: randomUUID(),
      text: '  내일 치과 가야 해 ',
      dictated: [{ start: 8, end: 12 }, { start: 2, end: 7 }, { start: 5, end: 9 }, { start: 8, end: 99 }, { start: 9, end: 9 }],
    });
    await h.waitJobs(s.user.id, 1);
    const [row] = await h.t.db.select().from(messages).where(eq(messages.userId, s.user.id));
    expect(row!.body).toEqual({ text: '내일 치과 가야 해', dictated: [{ start: 0, end: 5 }, { start: 6, end: 10 }] });
    c.ws.close();
  });
});

describe('저장한 길이 한도', () => {
  const seconds = (n: number) => Buffer.alloc(n * 32_000);
  let ahead = 0;
  /** 1분 뒤: 읽어 둔 한도는 이보다 오래 남지 않는다. */
  const passMinute = () => {
    ahead += 61_000;
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + ahead });
  };
  afterEach(async () => {
    await h.t.db.delete(serverLimits);
    passMinute();
    await session(await newSession(h));
    vi.useRealTimers();
  });

  it('저장하면 1분 안에 새 길이를 알리고 막으며, 시작한 받아쓰기는 그때 길이를 따른다', async () => {
    const started = await newSession(h);
    gateway.dictationStream = true;
    expect(await session(started)).toMatchObject({ maxSeconds: 600 });

    await storeLimits(h.t.db, { dictationMaxSeconds: 5 });
    passMinute();

    const s = await newSession(h);
    expect((await transcribe(s, seconds(8))).statusCode).toBe(413);
    expect((await transcribe(s, seconds(5))).statusCode).toBe(200);
    expect(await session(s)).toMatchObject({ maxSeconds: 5, stream: true });
    gateway.dictationStream = undefined;
    expect(await session(await newSession(h))).toMatchObject({ mode: 'server', maxSeconds: 5 });
    down = true;
    expect(await session(s)).toEqual({ mode: 'device', maxSeconds: 5 });

    expect((await transcribe(started, seconds(8))).statusCode).toBe(200);
  });

  it('이어 올리기도 저장한 길이까지만 인식기로 넘긴다', async () => {
    await storeLimits(h.t.db, { dictationMaxSeconds: 1 });
    passMinute();
    const s = await newSession(h);
    if (!h.app.server.listening) await h.app.listen({ host: '127.0.0.1', port: 0 });
    const c = await TestWs.connect(`ws://127.0.0.1:${(h.app.server.address() as AddressInfo).port}/v1/dictation/stream?lang=ko`, s.accessToken);
    await c.waitForFrame('ready');
    c.ws.send(seconds(2));
    c.ws.send('{"type":"end"}');
    await c.waitForFrame('final');
    expect(stt.opened[0]!.samples).toHaveLength(16_000);
  });
});

// 운영은 서버가 먼저 바뀌고 음성 게이트웨이는 나중에 다시 켠다.
describe('지난 음성 게이트웨이에 붙은 새 서버', () => {
  it('길게 받거나 이어 올리라고 하지 않고 지금 길로 받아 적는다', async () => {
    const asked: string[] = [];
    // 지난 게이트웨이: health 에 dictationStream 이 없고 partial 을 모른다.
    const server = createServer((req, res) => res.end(JSON.stringify(req.url === '/v1/health' ? { models: { stt: 'loaded' }, maxSessions: 4, sessions: 0 } : {})));
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws, req) => {
      asked.push(req.url!);
      ws.send(JSON.stringify({ type: 'ready' }));
      ws.on('message', (_data, binary) => {
        if (!binary) ws.send(JSON.stringify({ type: 'final', text: stt.text }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const config = { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, token: 't' };
    const old = await createHarness({}, { dictation: { gateway: new HttpVoiceGateway(config), stt: (session, partial) => new GatewayStt({ ...config, session, partial }) } });
    try {
      const s = await newSession(old);
      const way = await old.app.inject({ method: 'POST', url: '/v1/dictation/session', headers: bearer(s), payload: { lang: 'ko' } });
      expect(way.json()).toEqual({ mode: 'server', maxSeconds: 60, loading: false });
      const r = await old.app.inject({ method: 'POST', url: '/v1/dictation?lang=ko', headers: { ...bearer(s), 'content-type': 'application/octet-stream' }, payload: Buffer.from(pcm.buffer) });
      expect(r.json()).toEqual({ text: stt.text });
      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toContain('partial');
    } finally {
      wss.close();
      server.closeAllConnections();
      server.close();
      await old.close();
    }
  });
});
