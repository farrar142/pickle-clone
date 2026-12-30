import { Redis } from 'ioredis';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadMailConfig, type MailConfig } from '../src/mail/config.js';
import { runMailTest } from '../src/mail/mailTest.js';
import { MailError, MemoryMailSender, SmtpMailSender, toMailError } from '../src/mail/sender.js';
import { MailService } from '../src/mail/service.js';
import { startFakeSmtp, type FakeSmtp } from './fakeSmtp.js';
import { TEST_ENV } from './helpers.js';

const TO = 'student@example.test';
const SECRET = 'fake-smtp-password';
const BODY = '12345678';
const MAIL = { to: TO, subject: 'code', text: BODY };
const custom = (port: number) => ({ MAIL_PRESET: 'custom', MAIL_HOST: '127.0.0.1', MAIL_PORT: String(port), MAIL_TLS: 'none', MAIL_USER: 'sender@example.test', MAIL_PASSWORD: SECRET, MAIL_FROM: 'pickle@example.test' });

describe('loadMailConfig', () => {
  const account = { MAIL_USER: 'someone', MAIL_PASSWORD: SECRET };

  it.each([
    ['mailpit', {}, 'mailpit', 1025, 'none', null, 'pickle@localhost'],
    ['gmail', { MAIL_USER: 'a@gmail.example', MAIL_PASSWORD: SECRET }, 'smtp.gmail.com', 465, 'tls', 'a@gmail.example', 'a@gmail.example'],
    ['naver', account, 'smtp.naver.com', 465, 'tls', 'someone', 'someone@naver.com'],
    ['resend', { MAIL_PASSWORD: SECRET, MAIL_FROM: 'a@example.test' }, 'smtp.resend.com', 465, 'tls', 'resend', 'a@example.test'],
    ['sendgrid', { MAIL_USER: 'ignored', MAIL_PASSWORD: SECRET, MAIL_FROM: 'a@example.test' }, 'smtp.sendgrid.net', 587, 'starttls', 'apikey', 'a@example.test'],
    ['ses', { ...account, MAIL_REGION: 'ap-northeast-2', MAIL_FROM: 'a@example.test' }, 'email-smtp.ap-northeast-2.amazonaws.com', 587, 'starttls', 'someone', 'a@example.test'],
    // start.sh 의 시험용 메일함: 공개 주소가 있어도 알고 켠 것이다.
    ['mailpit', { PUBLIC_BASE_URL: 'https://pickle.test', MAIL_SANDBOX_ALLOW: '1' }, 'mailpit', 1025, 'none', null, 'pickle@localhost'],
  ])('%s 의 미리 정한 값', (preset, env, host, port, tls, user, from) => {
    const c = loadMailConfig({ MAIL_PRESET: preset, ...env });
    expect([c.host, c.port, c.tls, c.auth?.user ?? null, c.from, c.dailyCap]).toEqual([host, port, tls, user, from, 90]);
  });

  it.each([
    [{}, 'MAIL_PRESET'],
    [{ MAIL_PRESET: 'toString' }, 'MAIL_PRESET'],
    [{ MAIL_PRESET: 'gmail' }, 'MAIL_USER'],
    [{ MAIL_PRESET: 'gmail', MAIL_USER: 'a@example.test' }, 'MAIL_PASSWORD'],
    [{ MAIL_PRESET: 'resend', MAIL_PASSWORD: SECRET }, 'MAIL_FROM'],
    [{ MAIL_PRESET: 'ses', ...account }, 'MAIL_REGION'],
    [{ MAIL_PRESET: 'custom' }, 'MAIL_HOST'],
    [{ MAIL_PRESET: 'custom', MAIL_HOST: 'h', MAIL_PORT: '25' }, 'MAIL_TLS'],
    [{ MAIL_PRESET: 'custom', MAIL_HOST: 'h', MAIL_PORT: '25', MAIL_TLS: 'ssl' }, 'MAIL_TLS'],
    [{ MAIL_PRESET: 'gmail', ...account, MAIL_TLS: 'none' }, 'MAIL_TLS'],
    [{ MAIL_PRESET: 'mailpit', MAIL_FROM: 'a@example.test\r\nBcc: b@example.test' }, 'MAIL_FROM'],
    [{ MAIL_PRESET: 'mailpit', MAIL_DAILY_CAP: '0' }, 'MAIL_DAILY_CAP'],
    [{ MAIL_PRESET: 'mailpit', PUBLIC_BASE_URL: 'https://pickle.test' }, 'PUBLIC_BASE_URL'],
  ])('%j 는 %s 를 말하고 시작하지 않는다', (env, key) => {
    expect(() => loadMailConfig(env)).toThrow(key);
    expect(() => loadMailConfig(env)).not.toThrow(SECRET);
  });
});

describe('SMTP 보내기', () => {
  let smtp: FakeSmtp;
  let config: MailConfig;
  beforeAll(async () => {
    smtp = await startFakeSmtp();
    config = loadMailConfig(custom(smtp.port));
  });
  afterAll(() => smtp.close());
  beforeEach(() => {
    smtp.reject = {};
    smtp.mode = 'ok';
    smtp.messages.length = 0;
  });

  const failure = (work: Promise<unknown>) => work.then(() => null, (e: MailError) => [e.stage, e.responseCode]);

  it('글 메일 하나를 보낸다', async () => {
    await new SmtpMailSender(config).send(MAIL);
    expect(smtp.messages).toHaveLength(1);
    expect(smtp.messages[0]).toContain(`To: ${TO}`);
    expect(smtp.messages[0]).toContain(BODY);
  });

  it.each([
    ['auth', '535 5.7.8 bad credentials', 'auth', 535],
    ['from', '553 5.7.1 sender rejected', 'from', 553],
    ['rcpt', '550 5.1.1 no such user', 'recipient', 550],
    ['data', '550 5.2.1 mailbox disabled', 'recipient', 550],
    ['data', '550 5.4.5 daily limit exceeded', 'message', 550],
  ] as const)('%s 거절 %s → %s', async (at, line, stage, code) => {
    smtp.reject = { [at]: line };
    expect(await failure(new SmtpMailSender(config).send(MAIL))).toEqual([stage, code]);
  });

  it('starttls 는 암호화를 못 하면 비밀번호를 보내기 전에 끊는다', async () => {
    smtp.reject = { auth: '535 reached' };
    const [stage] = (await failure(new SmtpMailSender({ ...config, tls: 'starttls' }).send(MAIL)))!;
    expect(stage).toBe('tls');
  });

  it('tls 인데 평문 서버면 TLS 단계', async () => {
    expect((await failure(new SmtpMailSender({ ...config, tls: 'tls' }, { connectMs: 500, sendMs: 500 }).check()))![0]).toBe('tls');
  });

  it.each(['silent', 'drop'] as const)('%s 서버는 시간 안에 연결 단계로 끝난다', async (mode) => {
    smtp.mode = mode;
    expect((await failure(new SmtpMailSender(config, { connectMs: 100, sendMs: 200 }).send(MAIL)))![0]).toBe('connect');
  });

  it('줄바꿈·목록이 섞인 주소는 보내지 않는다', async () => {
    for (const to of [`${TO}\r\nRCPT TO:<x@example.test>`, `${TO},x@example.test`, '한글@example.test']) {
      expect((await failure(new SmtpMailSender(config).send({ ...MAIL, to })))![0]).toBe('recipient');
    }
    expect(smtp.messages).toHaveLength(0);
  });

  it('서버가 돌려준 글은 오류에 남지 않는다', () => {
    const e = toMailError({ command: 'RCPT TO', responseCode: 550, response: `550 <${TO}> unknown`, message: `rejected ${TO}` });
    expect(JSON.stringify([e.message, e.stack, { ...e }])).not.toContain(TO);
  });

  it('mail-test 는 접수 또는 멈춘 단계와 고칠 키를 말하고, 주소·비밀번호는 찍지 않는다', async () => {
    const out: string[] = [];
    const run = (env: NodeJS.ProcessEnv) => runMailTest([TO], env, (l) => out.push(l));
    expect(await run(custom(smtp.port))).toBe(0);
    expect(out.at(-1)).toContain('스팸함');
    smtp.reject = { auth: `535 5.7.8 ${TO} ${SECRET}` };
    expect(await run(custom(smtp.port))).toBe(1);
    expect(out.at(-1)).toContain('인증 단계');
    expect(out.at(-1)).toContain('MAIL_PASSWORD');
    expect(await run({})).toBe(1);
    expect(out.at(-1)).toContain('MAIL_PRESET');
    expect(out.join('\n')).not.toContain(TO);
    expect(out.join('\n')).not.toContain(SECRET);
    expect(await runMailTest([], {}, () => {})).toBe(2);
  });
});

describe('MailService', () => {
  let redis: Redis;
  let day = 0;
  const logs: Array<Record<string, unknown>> = [];
  const services: MailService[] = [];
  beforeAll(() => {
    redis = new Redis(TEST_ENV.REDIS_URL!);
  });
  afterAll(async () => {
    await redis.quit();
  });
  afterEach(() => {
    for (const s of services.splice(0)) s.stop();
    logs.length = 0;
  });

  async function service(dailyCap = 90) {
    const sender = new MemoryMailSender();
    const now = Date.UTC(2000, 0, ++day);
    const date = new Date(now).toISOString().slice(0, 10);
    await redis.del(`mail:day:${date}`, `mail:day:${date}:signup`);
    const mail = new MailService({ sender, redis, dailyCap, now: () => now, recheckMs: 5, log: (e) => logs.push(e) });
    services.push(mail);
    return { sender, mail };
  }

  it('가입 메일은 하루 상한의 절반까지만 써서 다른 몫이 남는다', async () => {
    const { mail } = await service(4);
    expect([await mail.reserve('signup'), await mail.reserve('add'), await mail.reserve('signup')]).toEqual([true, true, false]);
    expect([await mail.reserve('reset'), await mail.reserve('device'), await mail.reserve('reset')]).toEqual([true, true, false]);
    expect(logs).toContainEqual({ event: 'mail', purpose: 'reset', stage: 'daily_cap' });
    expect(mail.healthy).toBe(true);
  });

  it.each(['auth', 'connect', 'message', 'recipient'] as const)('%s 단계의 보내기 실패는 기록만 남기고 상태를 바꾸지 않는다', async (stage) => {
    const { sender, mail } = await service();
    sender.failure = new MailError(stage, 535);
    await mail.deliver(MAIL, { purpose: 'device', userId: 'u1', flowId: 'f1' });
    expect(mail.healthy).toBe(true);
    expect(logs).toEqual([expect.objectContaining({ event: 'mail', purpose: 'device', userId: 'u1', flowId: 'f1', stage, code: 535 })]);
    expect(JSON.stringify(logs)).not.toContain(TO);
  });

  it('시작할 때 연결이 안 되면 던지지 않고 고장, 연결 검사가 되면 정상', async () => {
    const { sender, mail } = await service();
    sender.failure = new MailError('auth', 535);
    await mail.start();
    expect(mail.healthy).toBe(false);
    expect(await mail.reserve('device')).toBe(false);
    expect(logs[0]).toEqual({ event: 'mail', stage: 'auth', code: 535, hint: 'MAIL_USER·MAIL_PASSWORD' });
    sender.failure = null;
    await vi.waitFor(() => expect(mail.healthy).toBe(true), { interval: 2 });
    expect(await mail.reserve('device')).toBe(true);
  });

  it('로그에 주소·제목·본문·비밀번호·서버 글이 없다', async () => {
    const smtp = await startFakeSmtp();
    const printed: string[] = [];
    const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void printed.push(a.map(String).join(' '))));
    try {
      const mail = new MailService({ sender: new SmtpMailSender(loadMailConfig(custom(smtp.port))), redis, dailyCap: 90 });
      services.push(mail);
      await mail.start();
      await mail.deliver(MAIL, { purpose: 'signup' });
      smtp.reject = { rcpt: `550 5.1.1 <${TO}> unknown` };
      await mail.deliver(MAIL, { purpose: 'signup' });
      smtp.reject = { data: `451 4.3.0 ${TO} ${BODY}` };
      await mail.deliver(MAIL, { purpose: 'signup' });
    } finally {
      for (const s of spies) s.mockRestore();
      await smtp.close();
    }
    expect(printed).toHaveLength(3);
    const all = printed.join('\n');
    for (const secret of [TO, BODY, SECRET, 'unknown']) expect(all).not.toContain(secret);
  });
});
