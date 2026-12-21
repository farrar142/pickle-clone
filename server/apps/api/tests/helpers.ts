import { createTestDb, type TestDb } from '@pickle/db/testing';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';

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
  clock: { now: number };
  close(): Promise<void>;
}

/** 시험 파일마다 새 DB 와 앱을 만든다. 시각은 `clock.now` 로 당긴다. */
export async function createHarness(over: Partial<Config> = {}): Promise<Harness> {
  const t = await createTestDb();
  const clock = { now: Date.parse('2026-12-21T00:00:00Z') };
  const app = buildApp({ db: t.db, config: testConfig(over), now: () => clock.now });
  await app.ready();
  return {
    t,
    app,
    clock,
    async close() {
      await app.close();
      await t.drop();
    },
  };
}
