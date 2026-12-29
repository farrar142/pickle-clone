import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { authIdentities, users } from '@pickle/db';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { startDevIdp } from '../src/dev/devIdp.js';
import { appPair, createHarness, TEST_ENV, type Harness } from './helpers.js';

const CHECK = fileURLToPath(new URL('../../../../deploy/check-login.sh', import.meta.url));
const REDIRECT = 'https://pickle.test/auth/callback';

/** 배포 `.env` 와 같은 꼴: 값을 큰따옴표로 감싸고, 발급자 하나에 버튼 둘, 저장 키는 `oidc`. */
const dotenv = (issuer: string): string =>
  Object.entries({
    PICKLE_AUTH_ISSUER: issuer,
    PICKLE_AUTH_CLIENT_ID: 'client-1',
    PICKLE_AUTH_CLIENT_SECRET: 'secret-1',
    PICKLE_AUTH_REDIRECT_URI: REDIRECT,
    OIDC_PROVIDERS: 'main',
    OIDC_MAIN_ISSUER: issuer,
    OIDC_MAIN_CLIENT_ID: 'client-1',
    OIDC_MAIN_CLIENT_SECRET: 'secret-1',
    OIDC_MAIN_REDIRECT_URI: REDIRECT,
    OIDC_MAIN_SUBJECT_KEY: 'oidc',
    OIDC_MAIN_ALLOW_HTTP: '1',
    OIDC_MAIN_BUTTONS: 'google:Google로 계속하기,kakao:카카오로 계속하기',
    OIDC_MAIN_BUTTON_GOOGLE_ENTRY: `${issuer}/login/google?next={authorize_path}`,
    OIDC_MAIN_BUTTON_KAKAO_ENTRY: `${issuer}/login/kakao?next={authorize_path}`,
  })
    .map(([k, v]) => `${k}="${v}"\n`)
    .join('');

describe('지금 배포의 값으로 올린 뒤 기존 사용자 로그인', () => {
  let h: Harness;
  let dev: Awaited<ReturnType<typeof startDevIdp>>;
  let app: ReturnType<typeof buildApp>;
  let base: string;
  let dir: string;

  beforeAll(async () => {
    h = await createHarness();
    dev = await startDevIdp({ clientId: 'client-1', clientSecret: 'secret-1', redirectUri: REDIRECT, port: 0 });
    dir = mkdtempSync(join(tmpdir(), 'oidc-env-'));
    writeFileSync(join(dir, '.env'), dotenv(dev.url));
    const rest = Object.fromEntries(Object.entries(TEST_ENV).filter(([k]) => !k.startsWith('OIDC_')));
    const config = loadConfig({ ...rest, ...parseEnv(dotenv(dev.url)) });
    app = buildApp({ db: h.t.db, config, redis: h.redis, now: () => h.clock.now, setupQueue: { enqueue: async () => {} } });
    base = await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => {
    await app?.close();
    await dev?.close();
    await h?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it('check-login.sh 가 가짜 발급자와 떠 있는 api 에 대해 통과한다', async () => {
    const { stdout } = await promisify(execFile)('bash', [CHECK, join(dir, '.env'), base]);
    expect(stdout).toContain('통과');
  });

  it.each(['google', 'kakao'])('%s 버튼: discovery → authorize → token → 같은 사용자, 새 계정은 생기지 않는다', async (provider) => {
    // 지금 서버가 남긴 행: `oidc` 로 적힌 신원.
    const sub = `existing-${provider}`;
    const [old] = await h.t.db.insert(users).values({}).returning({ id: users.id });
    await h.t.db.insert(authIdentities).values({ userId: old!.id, provider: 'oidc', subject: sub });
    const before = (await h.t.db.select().from(users)).length;

    const { verifier, challenge } = appPair();
    const start = await fetch(`${base}/auth/start?provider=${provider}&app_challenge=${challenge}`, { redirect: 'manual' });
    const entry = new URL(start.headers.get('location')!);
    expect(entry.origin + entry.pathname).toBe(`${dev.url}/login/${provider}`);
    entry.searchParams.set('sub', sub);
    const chosen = await fetch(entry, { redirect: 'manual' });
    const authorize = await fetch(new URL(chosen.headers.get('location')!, dev.url), { redirect: 'manual' });
    const back = new URL(authorize.headers.get('location')!);
    const callback = await fetch(`${base}/auth/callback${back.search}`, { redirect: 'manual' });
    const ticket = new URL(callback.headers.get('location')!).searchParams.get('t');
    expect(ticket).not.toBeNull();
    const redeemed = await app.inject({ method: 'POST', url: '/v1/auth/ticket/redeem', payload: { ticket, appVerifier: verifier, device: { id: randomUUID(), model: 'Pixel', appVersion: '1.0' } } });

    expect(redeemed.statusCode, redeemed.body).toBe(200);
    expect(redeemed.json().user.id).toBe(old!.id);
    expect((await h.t.db.select().from(users)).length).toBe(before);
    expect((await h.t.db.select().from(authIdentities).where(eq(authIdentities.subject, sub))).map((r) => r.userId)).toEqual([old!.id]);
  });
});
