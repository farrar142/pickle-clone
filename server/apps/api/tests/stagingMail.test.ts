// `scripts/staging/mail.mjs` 를 실제 api 와 mailpit 흉내 앞에서 돌린다: 처음에는 가입, 다음부터는 새 기기 로그인. 코드는 메일함에서 읽는다.
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { issueInvites } from '@pickle/db';
// @ts-expect-error 타입 없는 스크립트
import { emailCheck } from '../../../../scripts/staging/mail.mjs';
import { loadConfig } from '../src/config.js';
import { MemoryMailSender } from '../src/mail/sender.js';
import { createHarness, TEST_ENV, type Harness } from './helpers.js';

const sender = new MemoryMailSender();
const config = loadConfig({ ...TEST_ENV, LOGIN_METHODS: 'oidc,password', MAIL_PRESET: 'custom', MAIL_HOST: 'mail.test', MAIL_PORT: '25', MAIL_TLS: 'none', MAIL_FROM: 'pickle@pickle.test', MAIL_DAILY_CAP: '100000' });
let h: Harness;
let box: Server;
let api: string;
let mail: string;

beforeAll(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  h = await createHarness({ loginMethods: config.loginMethods, password: config.password }, { mailSender: sender });
  api = await h.app.listen({ port: 0, host: '127.0.0.1' });
  box = createServer((req, res) => {
    const url = new URL(req.url!, 'http://box');
    const to = url.searchParams.get('query')?.replace(/^to:/, '');
    const body = url.pathname === '/api/v1/search'
      ? { messages: sender.sent.flatMap((m, i) => (m.to === to ? [{ ID: String(i) }] : [])).reverse() }
      : { Text: sender.sent[Number(url.pathname.split('/').at(-1))]!.text };
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => box.listen(0, '127.0.0.1', done));
  mail = `http://127.0.0.1:${(box.address() as AddressInfo).port}`;
});
afterAll(async () => {
  box.close();
  await h.close();
  vi.restoreAllMocks();
});

describe('staging/mail.mjs', () => {
  it('처음에는 메일의 코드로 가입하고, 다음에는 새 기기로 로그인한다', async () => {
    // Redis 의 메일 한도는 실행 사이에 남는다: 주소를 새로 만든다.
    const email = `check-${randomBytes(6).toString('hex')}@example.test`;
    const invites = await issueInvites(h.t.db, 1, 'test');
    const run = () => emailCheck({ api, mail, email, invites, signal: new AbortController().signal });

    expect(await run()).toEqual({ note: '가입: 메일 코드 확인 · 로그인' });
    expect(invites).toEqual([]);
    h.clock.now += 61_000;
    expect(await run()).toEqual({ note: '로그인: 메일 코드 확인' });
    // 1분 안에 다시 돌리면 확인 코드 메일이 오지 않는다.
    expect((await run()).note).toContain('메일 한도');
  });
});
