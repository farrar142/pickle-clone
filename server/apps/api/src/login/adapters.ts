import { sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { authIdentities, type Db } from '@pickle/db';
import type { AuthMethodInfo, AuthMethodsResponse, LoginMethod } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import type { Config } from '../config.js';
import { PROVIDERS } from '../idp.js';
import { loginErrorHandler, registerPasswordRoutes } from '../password/routes.js';
import { registerAuthRoutes } from '../routes/auth.js';
import { registerSelfAuthRoutes } from '../routes/selfAuth.js';

/** 로그인 방식 하나(명세 09 §3). 켠 방식만 만들어지므로 꺼진 방식의 라우트는 없다. */
export interface LoginAdapter {
  info: AuthMethodInfo;
  register(app: FastifyInstance, ctx: AppContext): void;
}

const BUTTON_LABELS: Record<(typeof PROVIDERS)[number], string> = { google: 'Google로 계속하기', kakao: '카카오로 계속하기' };

const ADAPTERS: Record<LoginMethod, (config: Config) => LoginAdapter> = {
  oidc: () => ({
    info: { type: 'oidc', buttons: PROVIDERS.map((id) => ({ id, label: BUTTON_LABELS[id] })) },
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
  code: (config) => ({
    info: { type: 'code' },
    register: (app, ctx) => registerSelfAuthRoutes(app, ctx, config.selfLogin!.accessCode),
  }),
};

/** 켠 방식으로는 들어올 수 없는 계정 수(명세 09 §8). 방식을 끄기 전에 알 수 있게 시작 로그에 남긴다. */
export async function countLockedOutUsers(db: Db, enabled: LoginMethod[]): Promise<number> {
  const method = sql<string>`CASE ${authIdentities.provider} WHEN 'self' THEN 'code' WHEN 'password' THEN 'password' ELSE 'oidc' END`;
  const rows = await db
    .select({ userId: authIdentities.userId })
    .from(authIdentities)
    .groupBy(authIdentities.userId)
    .having(sql`NOT bool_or(${method} IN (${sql.join(enabled.map((m) => sql`${m}`), sql`, `)}))`);
  return rows.length;
}

export function registerLoginRoutes(app: FastifyInstance, ctx: AppContext): void {
  const adapters = ctx.config.loginMethods.map((method) => ADAPTERS[method](ctx.config));
  for (const adapter of adapters) adapter.register(app, ctx);
  const body: AuthMethodsResponse = { methods: adapters.map((a) => a.info) };
  app.get('/v1/auth/methods', async () => body);
}
