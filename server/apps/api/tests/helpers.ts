import { createHash, randomBytes } from 'node:crypto';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { startFakeIdp, type CodeSpec, type FakeIdp } from './fakeIdp.js';

export const TEST_ENV: NodeJS.ProcessEnv = {
  PUBLIC_BASE_URL: 'https://pickle.test',
  PICKLE_AUTH_ISSUER: 'https://auth.test',
  PICKLE_AUTH_CLIENT_ID: 'client-1',
  PICKLE_AUTH_CLIENT_SECRET: 'secret-1',
  PICKLE_AUTH_REDIRECT_URI: 'https://pickle.test/auth/callback',
  SESSION_JWT_SECRET: 'test-secret-test-secret-test-secret-32',
  INVITE_TOKEN_TTL_SECONDS: '600',
  INVITE_CHECK_MAX_ATTEMPTS: '3',
  INVITE_CHECK_WINDOW_SECONDS: '600',
};

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...loadConfig(TEST_ENV), ...over };
}

export interface Harness {
  t: TestDb;
  app: ReturnType<typeof buildApp>;
  idp: FakeIdp;
  config: Config;
  clock: { now: number };
  close(): Promise<void>;
}

/** 시험 파일마다 새 DB·가짜 인가 서버·앱을 만든다. 시각은 `clock.now` 로 당긴다. */
export async function createHarness(over: Partial<Config> = {}): Promise<Harness> {
  const t = await createTestDb();
  const idp = await startFakeIdp();
  const clock = { now: Date.parse('2026-12-21T00:00:00Z') };
  const config = testConfig({ authIssuer: idp.url, ...over });
  const app = buildApp({ db: t.db, config, now: () => clock.now });
  await app.ready();
  return {
    t,
    app,
    idp,
    config,
    clock,
    async close() {
      await app.close();
      await idp.close();
      await t.drop();
    },
  };
}

/** 앱이 만드는 app_verifier 와 그 SHA-256(app_challenge). */
export function appPair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export interface LoginResult {
  /** /auth/callback 이 보낸 Location */
  location: string;
  ticket: string | null;
  error: string | null;
  state: string;
}

/** /auth/start → (가짜 IdP 가 코드를 내줌) → /auth/callback 을 끝까지 돈다. */
export async function login(
  h: Harness,
  o: { challenge: string; sub: string; provider?: string; inviteToken?: string; tamper?: Partial<CodeSpec>; stateOverride?: string },
): Promise<LoginResult> {
  const q = new URLSearchParams({ provider: o.provider ?? 'google', app_challenge: o.challenge });
  if (o.inviteToken) q.set('invite_token', o.inviteToken);
  const start = await h.app.inject({ method: 'GET', url: `/auth/start?${q}` });
  const loc = new URL(start.headers.location as string);
  const authorize = new URL(decodeURIComponent(loc.searchParams.get('next')!), 'http://x');
  const state = authorize.searchParams.get('state')!;
  const code = h.idp.issueCode({
    sub: o.sub,
    nonce: authorize.searchParams.get('nonce')!,
    challenge: authorize.searchParams.get('code_challenge')!,
    ...o.tamper,
  });
  const cb = await h.app.inject({ method: 'GET', url: `/auth/callback?code=${code}&state=${o.stateOverride ?? state}` });
  const location = cb.headers.location as string;
  const u = new URL(location);
  return { location, ticket: u.searchParams.get('t'), error: u.searchParams.get('error'), state };
}
