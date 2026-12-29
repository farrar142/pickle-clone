/**
 * 배포와 같은 LiveKit 키로 연습 전화가 울리는 데까지(명세 07 §9): `docker-compose.voice.yml` 이 서비스마다 덮는 값을 그대로 읽어
 * worker 의 전화 기능과 음성 에이전트를 올리고, 진짜 방 API 클라이언트를 키를 확인하는 가짜 LiveKit 에 붙인다.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { TokenVerifier } from 'livekit-server-sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { calls, phoneCalls } from '@pickle/db';
import { CALL_LIMITS, loadCallSettings } from '@pickle/protocol';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech, StubVoiceGateway } from '@pickle/voice/testing';
import type { FeatureDeps } from '../../src/base/feature.js';
import { PhraseCache, runCall, type AgentDeps } from '../../src/voice/agent.js';
import { createLiveKitTransport } from '../../src/voice/livekit.js';
import { phoneFeature } from '../../src/phone/phoneFeature.js';
import { createEnv, newSettingUser, type Env } from '../helpers.js';
import { loudness, ManualClock } from '../voiceHelpers.js';

const KEY = 'deploy-key';
const SECRET = 'deploy-secret-0123456789012345678901234567';
const compose = readFileSync(new URL('../../../../../docker-compose.voice.yml', import.meta.url), 'utf8');

/** 서비스가 받는 값: `.env` 위에 compose 의 `environment` 가 덮는다. */
function serviceEnv(service: 'worker' | 'voice', url: string): Record<string, string> {
  const block = new RegExp(`^  ${service}:\\n((?:    .*\\n|\\s*\\n)+)`, 'm').exec(compose)?.[1];
  if (!block) throw new Error(`compose 에 ${service} 가 없다`);
  const overrides = Object.fromEntries([...block.matchAll(/^ {6}(LIVEKIT_API_(?:KEY|SECRET)): (.*)$/gm)].map((m) => [m[1]!, m[2]!.trim()]));
  return {
    CALLS_ENABLED: '1', PHONE_LINE: 'practice', LIVEKIT_PUBLIC_URL: 'wss://rtc.pickle.test', LIVEKIT_URL: url, LIVEKIT_API_KEY: KEY, LIVEKIT_API_SECRET: SECRET,
    VOICE_API_URL: 'http://voice.test', VOICE_API_TOKEN: 't', ...overrides,
  };
}

const requests: Array<{ method: string; room: string; authorized: boolean }> = [];
let server: Server;
let url: string;
let e: Env;

beforeAll(async () => {
  e = await createEnv();
  const verifier = new TokenVerifier(KEY, SECRET);
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      void verifier
        .verify((req.headers.authorization ?? '').replace('Bearer ', ''))
        .then(() => true, () => false)
        .then((authorized) => {
          const sent = JSON.parse(body) as { name?: string; room?: string };
          requests.push({ method: req.url!.split('/').at(-1)!, room: sent.name ?? sent.room!, authorized });
          res.writeHead(authorized ? 200 : 401, { 'content-type': 'application/json' });
          res.end(authorized ? '{}' : '{"code":"unauthenticated","msg":"invalid API key"}');
        });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await e.close();
});

describe('배포의 LiveKit 키', () => {
  it('worker 가 걸면 울리고, 방은 키를 가진 음성 에이전트가 만들고 지운다', async () => {
    let at = new Date('2026-12-24T03:00:00Z');
    const now = () => at;
    const userId = await newSettingUser(e);
    const [phone] = await e.t.db.insert(phoneCalls).values({ userId, label: '치과', purpose: '진료 시간 묻기', status: 'queued', createdAt: at, queuedAt: at }).returning();
    const job = { phoneCallId: phone!.id, userId };
    const rung: Array<{ type: string }> = [];
    const added: string[] = [];
    const record = { add: async (_n: string, _d: unknown, o: { jobId: string }) => void added.push(o.jobId) as never };
    const queues = { phone: record, voice: record } as never as Env['queues'];
    const feature = phoneFeature({ settings: loadCallSettings(serviceEnv('worker', url)), queues, gateway: new StubVoiceGateway() });
    const deps = { db: e.t.db, redis: e.redis, now, queues, push: { sendNotice: async (_u: string, d: { type: string }) => void rung.push(d) } } as never as FeatureDeps;

    await feature.phoneJob!(deps, job);
    // 같은 job 이 다시 돌아도 한 번만 건다.
    await feature.phoneJob!(deps, job);
    const row = async () => (await e.t.db.select().from(phoneCalls).where(eq(phoneCalls.id, phone!.id)))[0]!;
    const { status, callId } = await row();
    expect(status).toBe('calling');
    expect(rung).toEqual([expect.objectContaining({ type: 'phone' })]);
    expect(added).toContain(`call-${callId}`);

    // 음성 에이전트: 소리는 되돌림, 방 API 는 배포의 voice 값으로 만든 진짜 클라이언트.
    const real = createLiveKitTransport(loadCallSettings(serviceEnv('voice', url)).livekit!);
    const loopback = new LoopbackTransport();
    let joined!: () => void;
    const inRoom = new Promise<void>((resolve) => (joined = resolve));
    const agent: AgentDeps = {
      db: e.t.db, redis: e.redis, now, queues, router: undefined as never,
      clock: new ManualClock(),
      transport: {
        createRoom: (room) => real.createRoom(room),
        deleteRoom: (room) => real.deleteRoom(room),
        join: async (room, identity) => {
          const session = await loopback.join(room, identity);
          joined();
          return session;
        },
      },
      speech: () => ({ stt: new StubSpeechToText(), tts: new StubTextToSpeech() }),
      detector: () => loudness,
      turn: async function* () {},
      subscriber: e.subscriber,
      phrases: new PhraseCache(),
    };
    const run = () => runCall(agent, { callId: callId!, userId }, new AbortController().signal);
    const running = run();
    await inRoom;
    expect(requests).toEqual([{ method: 'CreateRoom', room: callId, authorized: true }]);

    // 받지 않으면 worker 가 닫고, 방은 에이전트가 지운다.
    at = new Date(at.getTime() + CALL_LIMITS.phoneRingMs + 1000);
    await feature.phoneJob!(deps, job);
    await running;
    expect((await row()).status).toBe('no_answer');
    expect((await e.t.db.select().from(calls).where(eq(calls.id, callId!)))[0]!.status).toBe('ended');
    expect(requests.map((r) => [r.method, r.authorized])).toEqual([['CreateRoom', true], ['DeleteRoom', true]]);

    // 다시 뜬 에이전트가 같은 통화 job 을 받아도 방을 다시 만들지 않는다.
    await run();
    expect(requests).toHaveLength(2);
  });
});

describe('LiveKit SIP 로그의 번호 가림', () => {
  it('하이픈·공백·괄호가 낀 번호도 지운다', () => {
    const script = /sed -u -E '([^']+)'/.exec(compose)![1]!;
    const lines = ['from=010-1234-5678 to=02 345 6789', 'uri sip:+821012345678@sip.test', '(02) 345-6789 status 486'];
    const out = execFileSync('sed', ['-E', script], { input: lines.join('\n'), encoding: 'utf8' });
    expect(out).not.toMatch(/\d{4}/);
    expect(out).toContain('status 486');
  });

  it('거절한 까닭은 남기고, 짧은 번호와 sip: 주소의 사용자 부분은 지운다', () => {
    const script = /sed -u -E '([^']+)'/.exec(compose)![1]!;
    const fields = '{"fromUser": "1234567", "toUser": "frontdesk", "toHost": "sip.test"}';
    const reason = `\tINFO\tsip\tsip/inbound.go:1\tRejecting inbound call, doesn't match any Dispatch Rules\t${fields}`;
    const failed = '\tERROR\tsip\tsip/inbound.go:2\tcall failed\t{"error": "INVITE sip:+82212345678@sip.test;transport=tls", "to": "tel:112", "uri": "sips:frontdesk@sip.test", "other": "sip:112@sip.test"}';
    const lines = [reason, `\tINFO\tsip\tsip/inbound.go:3\tprocessing invite\t${fields}`, `\tWARN\tsip\tsip/x.go:4\tnoise\t${fields}`, failed];
    const out = execFileSync('sed', ['-E', script], { input: lines.join('\n'), encoding: 'utf8' });
    expect(out).toContain("doesn't match any Dispatch Rules");
    expect(out).toContain('call failed');
    expect(out).not.toMatch(/processing invite|noise|1234567|frontdesk|82212345678|112/);
    expect(out).toContain('@sip.test;transport=tls');
  });
});

describe('LiveKit 서버 로그의 번호 가림', () => {
  it('SIP 로그와 같은 것을 지운다', () => {
    const program = /awk '([^']+)'/.exec(compose)![1]!;
    const lines = ['from=010-1234-5678 to=02 345 6789', 'uri sip:+821012345678@sip.test', '(02) 345-6789 status 486'];
    const out = execFileSync('awk', [program], { input: lines.join('\n'), encoding: 'utf8' });
    expect(out).not.toMatch(/\d{4}/);
    expect(out).toContain('status 486');
  });
});
