import { notInArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authIdentities, SELF_PROVIDER, type Db } from '@pickle/db';
import { DEFAULT_SMS_COUNTRIES } from '@pickle/protocol';
import type { AuthMethodInfo, AuthMethodsResponse, LoginMethod } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import type { Config } from '../config.js';
import type { SmsSender } from '@pickle/events';
import { registerPasskeyRoutes } from '../mfa/passkeys.js';
import { registerMfaRoutes } from '../mfa/routes.js';
import { loginErrorHandler, PASSWORD_PROVIDER, registerPasswordRoutes } from '../password/routes.js';
import { registerPhoneLoginRoutes } from './phone.js';
import { PHONE_PROVIDER } from '../routes/verifiedPhone.js';
import { registerAuthRoutes } from '../routes/auth.js';

/** 로그인 방식 하나(명세 09 §3). 켠 방식만 만들어지므로 꺼진 방식의 라우트는 없다. */
export interface LoginAdapter {
  info: AuthMethodInfo;
  register(app: FastifyInstance, ctx: AppContext): void;
}

const ADAPTERS: Record<LoginMethod, (config: Config) => LoginAdapter> = {
  oidc: (config) => ({
    info: { type: 'oidc', buttons: config.oidc.flatMap((p) => p.buttons.map(({ id, label }) => ({ id, label }))) },
    register: registerAuthRoutes,
  }),
  password: (config) => ({
    info: { type: 'password', signup: true, inviteRequired: config.password!.inviteRequired },
    register: (app, ctx) =>
      void app.register(async (scope) => {
        loginErrorHandler(scope);
        registerPasswordRoutes(scope, ctx);
      }),
  }),
  phone: (config) => ({
    info: { type: 'phone', countries: config.sms!.countries ?? DEFAULT_SMS_COUNTRIES },
    register: () => undefined,
  }),
};

/** 켠 방식으로는 들어올 수 없는 계정 수(명세 09 §8). 방식을 끄기 전에 알 수 있게 시작 로그에 남긴다. */
export async function countLockedOutUsers(db: Db, enabled: LoginMethod[]): Promise<number> {
  const method = sql<string>`CASE ${authIdentities.provider} WHEN 'self' THEN 'self' WHEN 'password' THEN 'password' WHEN 'phone' THEN 'phone' ELSE 'oidc' END`;
  const rows = await db
    .select({ userId: authIdentities.userId })
    .from(authIdentities)
    .groupBy(authIdentities.userId)
    .having(sql`NOT bool_or(${method} IN (${sql.join(enabled.map((m) => sql`${m}`), sql`, `)}))`);
  return rows.length;
}

/**
 * 외부 신원이 있는데 설정한 `SUBJECT_KEY` 어느 것과도 맞지 않으면 시작하지 않는다(명세 09 §4). 그대로 뜨면 기존
 * 사용자가 모두 처음 온 사람이 된다.
 */
export async function assertSubjectKeys(db: Db, config: Config): Promise<void> {
  if (!config.loginMethods.includes('oidc')) return;
  const rows = await db
    .selectDistinct({ provider: authIdentities.provider })
    .from(authIdentities)
    .where(notInArray(authIdentities.provider, [SELF_PROVIDER, PASSWORD_PROVIDER, PHONE_PROVIDER]));
  const keys = config.oidc.map((p) => p.subjectKey);
  if (rows.length > 0 && !rows.some((r) => keys.includes(r.provider))) {
    throw new Error('저장된 외부 로그인 신원과 맞는 OIDC_<N>_SUBJECT_KEY 가 없다 — 쓰던 값을 적는다');
  }
}

export function registerLoginRoutes(app: FastifyInstance, ctx: AppContext, smsSender?: SmsSender): void {
  const adapters = ctx.config.loginMethods.map((method) => ADAPTERS[method](ctx.config));
  for (const adapter of adapters) adapter.register(app, ctx);
  const body: AuthMethodsResponse = { methods: adapters.map((a) => a.info), ...(ctx.config.passkey ? { passkey: true } : {}),
    ...(ctx.config.loginMethods.includes('phone') ? { waitlist: true, waitlistDays: ctx.config.waitlistKeepDays } : {}),
    ...(ctx.config.signupCountries.length ? { signupCountries: ctx.config.signupCountries } : {}),
  };
  void app.register(async (scope) => {
    loginErrorHandler(scope);
    registerMfaRoutes(scope, ctx, smsSender);
    registerPasskeyRoutes(scope, ctx);
    if (ctx.config.loginMethods.includes('phone')) registerPhoneLoginRoutes(scope, ctx, smsSender);
  });
  app.get('/v1/auth/methods', async () => body);
}
