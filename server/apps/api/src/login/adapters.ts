import type { FastifyInstance } from 'fastify';
import type { AuthMethodInfo, AuthMethodsResponse, LoginMethod } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import type { Config } from '../config.js';
import { PROVIDERS } from '../idp.js';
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
  password: () => {
    throw new Error('LOGIN_METHODS 의 password 는 아직 지원하지 않는다');
  },
  code: (config) => ({
    info: { type: 'code' },
    register: (app, ctx) => registerSelfAuthRoutes(app, ctx, config.selfLogin!.accessCode),
  }),
};

export function registerLoginRoutes(app: FastifyInstance, ctx: AppContext): void {
  const adapters = ctx.config.loginMethods.map((method) => ADAPTERS[method](ctx.config));
  for (const adapter of adapters) adapter.register(app, ctx);
  const body: AuthMethodsResponse = { methods: adapters.map((a) => a.info) };
  app.get('/v1/auth/methods', async () => body);
}
