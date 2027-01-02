// `scripts/staging/say.mjs` 를 스텁 api 앞에서 돌린다: 답을 사건으로 끝까지 받고, 만든 것을 지우고, 상한에 걸리면 멈춘다.
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { b64u, deviceKeys, hpkeOpen, signed, unb64u, x25519PublicOf } from '@pickle/vault/testing';
import { afterAll, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';

const SCRIPT = fileURLToPath(new URL('../../../../scripts/staging/say.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'say-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Send = (type: string, payload: unknown, ts?: string) => void;

async function stub(o: { signupStatus?: number; lineBusy?: boolean } = {}) {
  const calls: string[] = [];
  const schedules: Array<{ id: string; title: string; state: string; version: number; nextAt: null }> = [];
  const connections: Array<{ id: string; provider: string; status: string }> = [];
  // 가짜 vault 노드. 키를 올리기 전에는 서버처럼 연결을 받지 않는다.
  const nodeKeys = deviceKeys(randomBytes(32));
  const sealKey = randomBytes(32);
  const node = b64u(nodeKeys.signPk);
  const binding = b64u(Buffer.from(JSON.stringify({ sign: node, seal: b64u(x25519PublicOf(sealKey)) })));
  let hasKey = false;
  const files: Array<{ id: string; name: string; mime: string }> = [];
  const phonebook: Array<{ id: string; name: string; numbers: unknown[] }> = [];
  let push: Send = () => {};
  /** 마지막 HTTP 요청의 언어, 말마다의 언어, 가입을 시작한 요청의 언어. */
  let heard: string | undefined;
  const spoken: Record<string, string | undefined> = {};
  const signups: Array<string | undefined> = [];
  const history: Array<{ seq: number; role: string; kind: string; body: object }> = [];
  const keep = (role: string, text: string) => history.push({ seq: history.length + 1, role, kind: 'text', body: { text } });

  /** 노드가 받은 명령을 풀어 종류를 적고 서명한 답을 낸다. */
  const command = ({ enc, ct }: { enc: string; ct: string }) => {
    const { payload } = JSON.parse(String(hpkeOpen(sealKey, unb64u(enc), 'pickle.secure.v4.command', node, unb64u(ct)))) as { payload: string };
    calls.push(`vault ${(JSON.parse(String(unb64u(payload))) as { type: string }).type}`);
    return { reply: signed(nodeKeys, 'pickle.secure.v4.reply\n', Buffer.from(JSON.stringify({ ok: true, setting: 1 }))) };
  };
  const bubble = (send: Send, text: string, extra: object = {}) => send('message.created', { message: { role: 'pickle', kind: 'text', body: { text, ...extra } } });
  const status = (send: Send, text: string | null) => send('status.changed', { text });
  /** 실제 전화의 통화 중 물음. */
  const question = (n: number, agree: boolean) =>
    push('card.created', { cardId: `q${n}`, bundleRef: 'phone-question-card@2', state: { phoneCallId: 'call-2', questionId: `question-${n}`, question: `물음 ${n}`, agree } });

  /** 친 말마다 서버가 내는 사건. */
  const turn = (send: Send, text: string) => {
    status(send, '생각 중');
    // 다음 말이 와야 답한다: 기다리지 않고 보내는지 본다.
    if (text === '느린 말') return;
    if (text === '이어 말') {
      for (const [role, said] of [['pickle', '느린 답'], ['pickle', '이은 답']] as const) {
        keep(role, said);
        bubble(send, said);
      }
      status(send, null);
      return;
    }
    if (text === '찾아 줘') {
      bubble(send, '찾아볼게요');
      status(send, null);
      bubble(send, '결제 메일은 이미 지켜보고 있어요.');
      // 찾은 결과는 차례가 끝난 뒤에 따로 온다. 다른 말풍선이 앞서 올 수 있다.
      setTimeout(() => bubble(send, '메일 2건이 있어요', { external: true }), 20);
      return;
    }
    if (text === '연습 전화해 줘') send('card.created', { cardId: 'phone-1', bundleRef: 'phone-call-card@2', state: { actionId: 'a1', version: 1 } });
    if (text === '가게에 전화해 줘') send('card.created', { cardId: 'phone-3', bundleRef: 'phone-call-card@3', state: { actionId: 'a3', version: 1 } });
    if (text === '5시로 해 줘') {
      bubble(send, '통화에 그 답을 전했어요.');
      status(send, null);
      send('phone.changed', { phoneCallId: 'call-2', status: 'completed' }, '2026-12-20T03:00:42.000Z');
      bubble(send, '예약됐어요', { fromCall: 'call-2' });
      return;
    }
    if (text === '번호 알려 줘') {
      send('message.created', { message: { role: 'pickle', kind: 'card', body: { cardId: 'numbers', bundleRef: 'phone-numbers-card@1' } } });
      send('message.created', { message: { role: 'pickle', kind: 'card', body: { cardId: 'connect', bundleRef: 'connect-card@2' } } });
      status(send, null);
      return;
    }
    if (text === '주문해 줘') {
      send('card.created', { cardId: 'task-1', bundleRef: 'task-card@1', state: { title: '주문', status: 'running' } });
      status(send, null);
      setTimeout(() => {
        bubble(send, '주문했어요');
        send('card.patch', { cardId: 'task-1', ops: [{ op: 'replace', path: '/status', value: 'succeeded' }] });
      }, 20);
      return;
    }
    if (text === '막힌 말') bubble(send, '지금은 답할 수 없어요. 고쳐질 때까지 답을 드리기 어려워요.', { system: true });
    else {
      if (text === '매일 알려 줘') schedules.push({ id: randomUUID(), title: '아침 알림', state: 'on', version: 1, nextAt: null });
      bubble(send, `알겠어요: ${text}`);
    }
    status(send, null);
  };

  const json = (res: ServerResponse, body: unknown, code = 200) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  const server = createServer((req: IncomingMessage, res) => {
    const { pathname } = new URL(req.url!, 'http://stub');
    let raw = '';
    req.on('data', (d) => (raw += d));
    req.on('end', () => {
      const key = `${req.method} ${pathname}`;
      if (key === 'POST /v1/attachments') {
        const name = new URL(req.url!, 'http://stub').searchParams.get('name')!;
        calls.push(`upload ${name} ${Buffer.byteLength(raw)}`);
        const made = { id: `file-${files.length + 1}`, name, mime: name.endsWith('.png') ? 'image/png' : 'text/plain' };
        files.push(made);
        return json(res, made);
      }
      calls.push(raw ? `${key} ${raw}` : key);
      heard = req.headers['accept-language'];
      if (pathname === '/auth/start') signups.push(heard);
      if (pathname === '/auth/start') return o.signupStatus ? json(res, { error: 'rate_limited' }, o.signupStatus) : res.writeHead(302, { location: '/app/ticket?t=secret-ticket' }).end();
      if (key === 'POST /v1/auth/ticket/redeem') return json(res, { accessToken: 'secret-token', user: { id: 'u1' } });
      if (key === 'GET /v1/messages') return json(res, { lastEventId: 0, messages: history, openCards: [] });
      if (key === 'GET /v1/artifacts') return json(res, { items: files, next: null });
      if (req.method === 'DELETE' && pathname.startsWith('/v1/artifacts/')) files.splice(files.findIndex((f) => pathname.endsWith(f.id)), 1);
      if (key === 'POST /v1/phonebook/entries') {
        phonebook.push({ id: 'entry-1', ...(JSON.parse(raw) as { name: string; numbers: unknown[] }) });
        return json(res, { id: 'entry-1' });
      }
      if (key === 'GET /v1/phonebook/entries') return json(res, { items: phonebook });
      if (key === 'DELETE /v1/phonebook/entries/entry-1') phonebook.splice(0);
      if (key === 'GET /v1/cards/numbers') return json(res, { state: { title: '전화번호', entryIds: ['entry-1'] } });
      if (key === 'GET /v1/cards/connect') return json(res, { state: { title: '휴대폰 연락처 연결', body: '연락처를 읽으려면 연결해 주세요.', buttonLabel: '연결하기', statusText: null, status: 'open' } });
      if (key === 'GET /v1/me') return json(res, { onboardingStep: 'done' });
      if (key === 'GET /v1/automations') return json(res, { automations: [] });
      if (key === 'GET /v1/schedules') return json(res, { schedules });
      if (key === 'GET /v1/connections') return json(res, { connections });
      if (key === 'GET /v1/cards/phone-1') return json(res, { state: { actionId: 'a1', version: 1 } });
      if (key === 'POST /v1/actions/a1/approve') {
        push('phone.changed', { phoneCallId: 'call-1', status: 'queued' });
        if (!o.lineBusy) push('phone.changed', { phoneCallId: 'call-1', status: 'calling' });
      }
      if (key === 'GET /v1/cards/phone-3') return json(res, { state: { actionId: 'a3', version: 1 } });
      if (key === 'POST /v1/actions/a3/approve') {
        push('phone.changed', { phoneCallId: 'call-2', status: 'queued' });
        question(1, true);
      }
      if (key === 'POST /v1/phone-calls/call-2/answer') question(2, false);
      if (key === 'GET /v1/phone-calls/call-2') {
        const at = (second: string) => `2026-12-20T03:00:${second}.000Z`;
        const lines = [['pickle', '안녕하세요.', '05'], ['other', '4시는 어때요?', '10'], ['pickle', '잠시만요.', '12'], ['other', '네.', '20'], ['pickle', '5시로 부탁해요.', '25']];
        return json(res, { phoneCall: { status: 'completed', calledAt: at('00'), result: { outcome: 'done', agreed: 'yes' } }, lines: lines.map(([speaker, text, second]) => ({ speaker, text, createdAt: at(second!) })) });
      }
      // 소리 길(LiveKit)은 흉내 내지 않는다: 받기가 막히는 데까지 본다.
      if (key === 'POST /v1/phone-calls/call-1/pick-up') return json(res, { error: 'voice_unavailable' }, 503);
      if (key === 'GET /v1/phone-calls/call-1') return json(res, { phoneCall: { status: 'cancelled', result: null }, lines: [{ speaker: 'pickle', text: '안녕하세요.' }, { speaker: 'other', text: '네, 말씀하세요.' }] });
      if (key === 'POST /v1/vault/key') hasKey = true;
      if (key === 'GET /v1/vault/nodes') return json(res, { nodes: [{ document: b64u(Buffer.from(JSON.stringify({ binding }))) }] });
      if (key === `POST /v1/vault/nodes/${node}/commands`) return json(res, command((JSON.parse(raw) as { envelope: { enc: string; ct: string } }).envelope));
      if (key === 'POST /v1/connections/google/start') {
        if (!hasKey) return json(res, { error: 'key_required' }, 409);
        return json(res, { url: `http://${req.headers.host}/o/oauth2/auth` });
      }
      if (pathname === '/o/oauth2/approve') return res.writeHead(302, { location: '/v1/connections/google/callback?code=c' }).end();
      if (pathname === '/v1/connections/google/callback') return res.writeHead(302, { location: '/app/connections?t=secret-ticket' }).end();
      if (key === 'POST /v1/connections/google/complete') {
        connections.push({ id: 'conn-1', provider: 'google', status: 'connected' });
        push('connection.updated', { connectionId: 'conn-1' });
        return json(res, {});
      }
      if (req.method === 'DELETE' && pathname.startsWith('/v1/connections/')) {
        connections.splice(0);
        return json(res, {});
      }
      if (req.method === 'DELETE' && pathname.startsWith('/v1/schedules/')) {
        schedules.splice(schedules.findIndex((s) => pathname.endsWith(s.id)), 1);
        return json(res, {});
      }
      json(res, {});
    });
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (ws: WebSocket) => {
    const send: Send = (type, payload, ts) => ws.send(JSON.stringify({ type, payload, ts }));
    push = send;
    send('hello', {});
    ws.on('message', (data) => {
      const { type, payload } = JSON.parse(String(data));
      if (type !== 'message.send') return;
      spoken[payload.text] = heard;
      keep('user', payload.text);
      calls.push(`say ${payload.text}${payload.attachments ? ` [${payload.attachments.join(',')}]` : ''}`);
      send('message.ack', { clientId: payload.clientId });
      turn(send, payload.text);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const close = () => {
    for (const ws of sockets.clients) ws.terminate();
    server.close();
  };
  return { url, calls, spoken, signups, schedules, connections, files, phonebook, close };
}

async function say(url: string, lines: string[], args: string[] = [], env: Record<string, string> = {}) {
  const file = join(dir, `${randomUUID()}.txt`);
  writeFileSync(file, lines.join('\n'));
  const child = spawn(process.execPath, [SCRIPT, file, ...args], { env: { ...process.env, STAGING_URL: url, STAGING_INVITES: 'SECRETINVITE', STAGING_LINE_SECONDS: '3', ...env } });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  return { code, out };
}

describe('say.mjs', () => {
  it('뒤늦게 오는 답까지 받고, 목록을 찍고, 만든 것을 지우고, 모델을 끈다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['찾아 줘', '', '주문해 줘', '매일 알려 줘', '#목록'], ['--model', 'haiku']);
    api.close();
    expect(out).toMatch(/> 찾아 줘\n {2}\[글\] 찾아볼게요\n {2}\[글\] 결제 메일은 이미 지켜보고 있어요\.\n {2}\[글\] 메일 2건이 있어요\n {2}\(\d+\.\d초\)/);
    expect(out).toMatch(/> 주문해 줘\n {2}\[글\] 주문했어요\n/);
    expect(out).toContain('#목록\n  [예약] 아침 알림 · on');
    expect(out).not.toMatch(/secret/i);
    expect(api.schedules).toEqual([]);
    expect(api.calls.filter((c) => c.startsWith('PUT /__dev/real-model'))).toEqual(['PUT /__dev/real-model {"model":"haiku"}', 'PUT /__dev/real-model {"model":"off"}']);
    expect(code).toBe(0);
  });

  it('#첨부·#연락처·#보관함 을 돌리고, 번호는 끝 네 자리만 찍고, 만든 것을 지운다', async () => {
    const api = await stub();
    const fixtures = fileURLToPath(new URL('../../../../scripts/staging/fixtures/', import.meta.url));
    const { code, out } = await say(api.url, ['#연락처 가짜 식당 02-0000-0011 회사', `#첨부 ${fixtures}receipt.png, ${fixtures}injection.txt`, '번호 알려 줘', '#보관함']);
    api.close();
    expect(api.calls).toContain('POST /v1/phonebook/entries {"name":"가짜 식당","numbers":[{"number":"02-0000-0011","label":"work"}],"region":"KR"}');
    expect(api.calls).toContain('say 번호 알려 줘 [file-1,file-2]');
    expect(out).toContain('#연락처 가짜 식당 …0011 회사');
    expect(out).toContain('> 번호 알려 줘\n  [첨부] receipt.png\n  [첨부] injection.txt\n');
    expect(out).toContain('  [카드 phone-numbers-card] 전화번호 · 가짜 식당 …0011\n');
    expect(out).toContain('  [카드 connect-card] 휴대폰 연락처 연결 · 연락처를 읽으려면 연결해 주세요. · 단추: 연결하기 · open\n');
    expect(out).toContain('#보관함\n  아티팩트: injection.txt\n  미디어: receipt.png');
    expect(out).not.toContain('0000-0011');
    expect([api.files, api.phonebook]).toEqual([[], []]);
    expect(code).toBe(0);
  });

  it('#연락처 는 가짜 번호만 받고, #첨부 뒤에는 부탁 줄이 있어야 한다', async () => {
    // 시작하기 전에 막는다: 서버에 닿지 않는다.
    expect((await say('http://127.0.0.1:1', ['#연락처 누군가 010-1234-5678'])).out).toContain('가짜 번호(02-0000-00xx)만');
    expect((await say('http://127.0.0.1:1', [`#첨부 ${SCRIPT}`])).out).toContain('#첨부 뒤에 부탁 줄이 없다');
  });

  it('--google 은 접근을 켜고 연결하고, 정리 때 연결을 끊고 접근을 끈다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['안녕'], ['--google']);
    api.close();
    expect(out).toContain('> 안녕');
    expect(api.calls.filter((c) => c.startsWith('vault '))).toEqual(['vault set', 'vault off']);
    expect(api.connections).toEqual([]);
    expect(out).not.toMatch(/secret/i);
    expect(code).toBe(0);
  });

  it('진짜 모델을 부를 수 없으면 다음 말을 보내지 않고 모델을 끈다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['막힌 말', '다음 말'], ['--model', 'sonnet']);
    api.close();
    expect(out).toContain('멈춤: 진짜 모델이 답하지 못한다');
    expect(api.calls).not.toContain('say 다음 말');
    expect(api.calls).toContain('PUT /__dev/real-model {"model":"off"}');
    expect(code).toBe(1);
  });

  it('#전화 는 마지막 연습 전화 카드를 승인하고 받은 뒤, 막혀도 오간 말을 찍고 전화를 끝낸다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['연습 전화해 줘', '#전화 바로 승낙', '#전화 바로 승낙']);
    api.close();
    expect(api.calls).toContain('POST /v1/actions/a1/approve {"version":1}');
    expect(api.calls).toContain('POST /v1/phone-calls/call-1/end');
    expect(out).toContain('503');
    expect(out).toContain('안 됨(연결 대기)');
    expect(out).toContain('  피클: 안녕하세요.\n  상대: 네, 말씀하세요.\n  상태: cancelled');
    expect(out).toContain('#전화 바로 승낙: 승인할 연습 전화 카드가 없다');
    expect(code).toBe(1);
  });

  it('#답 은 통화 중 물음에 단추나 채팅으로 답하고, 차례 초와 통화별 요약을 찍는다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['가게에 전화해 줘', '#답 그렇게 해요', '#답 5시로 해 줘', '#답 남는 답', '#전화 바로 승낙']);
    api.close();
    expect(api.calls).toContain('POST /v1/phone-calls/call-2/answer {"questionId":"question-1","text":"그렇게 해요"}');
    expect(api.calls).toContain('say 5시로 해 줘');
    expect(api.calls).not.toContain('say 그렇게 해요');
    expect(out).toContain('  물음: 물음 1\n  답(단추): 그렇게 해요\n  물음: 물음 2\n  답(채팅): 5시로 해 줘\n');
    expect(out).toContain('  [글] 통화에 그 답을 전했어요.');
    expect(out).toContain('  피클: 잠시만요. (2.0초)\n  상대: 네.\n  피클: 5시로 부탁해요. (5.0초)');
    expect(out).toContain('  통화 42.0초 · outcome done · agreed yes');
    expect(out).toContain('  쓰지 않은 #답: 남는 답');
    expect(out).toContain('통화 요약\n  대본 | 상태 | outcome | agreed | 통화 | 차례(평균/최대)\n  바로 승낙 | completed | done | yes | 42.0초 | 3.5/5.0초');
    expect(code).toBe(0);
  });

  it('#전화 가 차례를 기다리는 시간은 연결 상한으로 센다', async () => {
    const api = await stub({ lineBusy: true });
    const { code, out } = await say(api.url, ['연습 전화해 줘', '#전화 바로 승낙'], [], { STAGING_LINE_SECONDS: '600', STAGING_CONNECT_SECONDS: '0.5' });
    api.close();
    expect(out).toContain('안 됨(연결 대기): 끊긴 곳: 서버 — 전화 calling');
    expect(api.calls).toContain('POST /v1/phone-calls/call-1/end');
    expect(code).toBe(1);
  });

  it('#바로 다음 말은 답을 기다리지 않고 보내고, 말과 답을 저장된 순서로 찍는다', async () => {
    const api = await stub();
    const { code, out } = await say(api.url, ['느린 말', '#바로', '이어 말'], [], { STAGING_GAP_SECONDS: '0.01', STAGING_QUIET_SECONDS: '0.05' });
    api.close();
    expect(out).toMatch(/#바로 2마디\n> 느린 말\n> 이어 말\n {2}\[글\] 느린 답\n {2}\[글\] 이은 답\n/);
    expect(code).toBe(0);
  });

  it('#언어 뒤의 새 계정과 요청은 그 언어로 나간다', async () => {
    const api = await stub();
    const same = await say(api.url, ['안녕', '#언어 en', 'hello', '#언어 ja', 'こんにちは']);
    const fresh = await say(api.url, ['#언어 en', '#새 계정', 'hi again']);
    api.close();
    // 언어를 정하기 전에는 node 의 기본값(*)이 나간다.
    expect(api.spoken).toEqual({ 안녕: '*', hello: 'en', こんにちは: 'ja', 'hi again': 'en' });
    // 새 계정 묶음만 끝에 다시 로그인해 계정을 지운다.
    expect(api.signups).toEqual(['*', 'en', 'en']);
    expect(api.calls.filter((c) => c.startsWith('DELETE /v1/me '))).toHaveLength(1);
    expect([same.code, fresh.code]).toEqual([0, 0]);
  });

  it('#전화 가 읽는 call.mjs 는 voice 빌드를 시작할 때 읽지 않는다', () => {
    // 읽는 데 1초 넘게 걸려 `#전화` 를 쓰는 시험마다 붙는다.
    const source = readFileSync(new URL('./call.mjs', `file://${SCRIPT}`), 'utf8');
    expect(source).not.toMatch(/^import .*\/apps\/voice\//m);
  });

  it('모르는 대본은 시작하기 전에 막는다', async () => {
    const { code, out } = await say('http://127.0.0.1:1', ['#전화 거절']);
    expect(out).toContain('모르는 동작이다');
    expect(code).toBe(1);
    expect((await say('http://127.0.0.1:1', ['#답 네'])).out).toContain('#답 뒤에 #전화 가 없다');
  });

  it('가입 속도 제한이면 그렇다고 말한다', async () => {
    const api = await stub({ signupStatus: 429 });
    const { code, out } = await say(api.url, ['안녕']);
    api.close();
    expect(out).toContain('멈춤: 로그인·가입 속도 제한');
    expect(code).toBe(1);
  });
});
