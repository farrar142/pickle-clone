import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { eq } from 'drizzle-orm';
import { hashInviteCode, invites, issueInvites } from '@pickle/db';
import { signInviteToken } from '../src/tokens.js';
import { createTestDb, type TestDb } from '@pickle/db/testing';
import { MemoryStore } from '@pickle/storage';
import { buildApp, type AppDeps } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { startFakeIdp, type CodeSpec, type FakeIdp } from './fakeIdp.js';

export const TEST_ENV: NodeJS.ProcessEnv = {
  PUBLIC_BASE_URL: 'https://pickle.test',
  ANDROID_PACKAGE: 'app.pickleclone.test',
  OIDC_PROVIDERS: 'main',
  OIDC_MAIN_ISSUER: 'https://auth.test',
  OIDC_MAIN_CLIENT_ID: 'client-1',
  OIDC_MAIN_CLIENT_SECRET: 'secret-1',
  OIDC_MAIN_REDIRECT_URI: 'https://pickle.test/auth/callback',
  OIDC_MAIN_SUBJECT_KEY: 'oidc',
  OIDC_MAIN_BUTTONS: 'google:Google로 계속하기,kakao:카카오로 계속하기',
  OIDC_MAIN_BUTTON_GOOGLE_ENTRY: 'https://auth.test/login/google?next={authorize_path}',
  OIDC_MAIN_BUTTON_KAKAO_ENTRY: 'https://auth.test/login/kakao?next={authorize_path}',
  SESSION_JWT_SECRET: 'test-secret-test-secret-test-secret-32',
  PHONEBOOK_KEY: 'test-phonebook-key-test-phonebook-32',
  INVITE_TOKEN_TTL_SECONDS: '600',
  INVITE_CHECK_MAX_ATTEMPTS: '3',
  INVITE_CHECK_WINDOW_SECONDS: '600',
  REDIS_URL: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:46379',
};

/** `TEST_ENV` 의 발급자를 그 자리에 띄운 가짜 발급자로 바꾼 설정값. */
export const oidcAt = (issuer: string): Config['oidc'] =>
  loadConfig(Object.fromEntries(Object.entries(TEST_ENV).map(([k, v]) => [k, k.startsWith('OIDC_') ? v!.replace('https://auth.test', issuer) : v]).concat([['OIDC_MAIN_ALLOW_HTTP', '1']])) as NodeJS.ProcessEnv).oidc;

export function testConfig(over: Partial<Config> = {}): Config {
  return { ...loadConfig(TEST_ENV), ...over };
}

export interface Harness {
  t: TestDb;
  app: ReturnType<typeof buildApp>;
  idp: FakeIdp;
  config: Config;
  clock: { now: number };
  /** 세팅 큐에 들어간 사용자 id 들 */
  setups: string[];
  /** `computer` 큐에 넣은 새 작업 id. */
  runs: string[];
  /** `computer` 큐에 넣은 재개 job. */
  resumes: Array<{ taskId: string; requestId: string }>;
  redis: Redis;
  /** 보관함 객체 저장소(시험은 메모리). */
  store: MemoryStore;
  /** 사용자의 chat 작업이 n 개 쌓일 때까지 사건으로 기다린다. */
  waitJobs(userId: string, n: number): Promise<Harness['chatJobs']>;
  chatJobs: Array<{ kind: 'turn' | 'choice'; userId: string; messageId: string; choiceId?: string }>;
  close(): Promise<void>;
}

/**
 * 시험 파일마다 새 DB·가짜 인가 서버·앱을 만든다. 시각은 `clock.now` 로 당긴다.
 * PC 요청 채널은 Redis 전체에 하나라 PC 를 보는 시험만 `pcEnabled: true` 로 듣는다.
 */
export async function createHarness(over: Partial<Config> = {}, deps: Partial<AppDeps> = {}): Promise<Harness> {
  const setups: string[] = [];
  const runs: string[] = [];
  const resumes: Harness['resumes'] = [];
  const t = await createTestDb();
  const redis = new Redis(testConfig().redisUrl, { maxRetriesPerRequest: null });
  const chatJobs: Harness['chatJobs'] = [];
  let jobWaiters: Array<() => void> = [];
  const pushJob = (j: Harness['chatJobs'][number]) => {
    chatJobs.push(j);
    const w = jobWaiters;
    jobWaiters = [];
    for (const f of w) f();
  };
  const store = new MemoryStore();
  const idp = await startFakeIdp();
  const clock = { now: Date.parse('2026-12-21T00:00:00Z') };
  const config = testConfig({ oidc: oidcAt(idp.url), pcEnabled: false, ...over });
  const app = buildApp({ ...deps, db: t.db, config, now: () => clock.now, redis, store, setupQueue: { enqueue: async (id) => void setups.push(id) },
    computerQueue: { enqueue: async (taskId) => void runs.push(taskId), enqueueResume: async (taskId, _userId, requestId) => void resumes.push({ taskId, requestId }) },
    chatQueue: {
      enqueueTurn: async (userId, messageId) => pushJob({ kind: 'turn', userId, messageId }),
      enqueueChoiceConfirm: async (userId, messageId, choiceId) => pushJob({ kind: 'choice', userId, messageId, choiceId }),
    },
  });
  await app.ready();
  return {
    t,
    app,
    idp,
    config,
    clock,
    setups,
    runs,
    resumes,
    redis,
    store,
    chatJobs,
    async waitJobs(userId, n) {
      for (;;) {
        const mine = chatJobs.filter((j) => j.userId === userId);
        if (mine.length >= n) return mine;
        await new Promise<void>((r) => jobWaiters.push(r));
      }
    },
    async close() {
      await app.close();
      redis.disconnect();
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
  o: { challenge: string; sub: string; provider?: string; inviteToken?: string; tamper?: Partial<CodeSpec>; stateOverride?: string; platform?: string; language?: string },
): Promise<LoginResult> {
  const q = new URLSearchParams({ provider: o.provider ?? 'google', app_challenge: o.challenge });
  if (o.inviteToken) q.set('invite_token', o.inviteToken);
  if (o.platform) q.set('platform', o.platform);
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
  const headers = o.language ? { 'accept-language': o.language } : {};
  const cb = await h.app.inject({ method: 'GET', url: `/auth/callback?code=${code}&state=${o.stateOverride ?? state}`, headers });
  const location = cb.headers.location as string;
  const u = new URL(location);
  return { location, ticket: u.searchParams.get('t'), error: u.searchParams.get('error'), state };
}

/** 초대 코드를 새로 발급해 inviteToken 과 초대 id 를 돌려준다. */
export async function newInvite(h: Harness): Promise<{ id: string; token: string }> {
  const [code] = await issueInvites(h.t.db, 1, 'test');
  const [inv] = await h.t.db.select().from(invites).where(eq(invites.codeHash, hashInviteCode(code!)));
  return { id: inv!.id, token: await signInviteToken(h.config.sessionJwtSecret, inv!.id, 600, h.clock.now) };
}

let subSeq = 0;

/** 새 사용자로 가입·로그인을 끝내고 티켓과 앱 쪽 verifier 를 돌려준다. */
export async function loginNewUser(h: Harness): Promise<{ ticket: string; verifier: string; challenge: string }> {
  const { verifier, challenge } = appPair();
  const inv = await newInvite(h);
  const r = await login(h, { challenge, sub: `u-${Date.now()}-${++subSeq}`, inviteToken: inv.token });
  if (!r.ticket) throw new Error(`로그인 실패: ${r.location}`);
  return { ticket: r.ticket, verifier, challenge };
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  user: { id: string; name: string | null; onboardingStep: string };
}

/** 가입 → 티켓 교환까지 해서 세션을 돌려준다. */
export async function newSession(h: Harness, deviceId: string = randomUUID()): Promise<Session & { deviceId: string }> {
  const { ticket, verifier } = await loginNewUser(h);
  const res = await h.app.inject({
    method: 'POST',
    url: '/v1/auth/ticket/redeem',
    payload: { ticket, appVerifier: verifier, device: { id: deviceId, model: 'Pixel', appVersion: '1.0' } },
  });
  if (res.statusCode !== 200) throw new Error(`redeem 실패: ${res.body}`);
  return { ...(res.json() as Session), deviceId };
}

export const bearer = (s: { accessToken: string }) => ({ authorization: `Bearer ${s.accessToken}` });
