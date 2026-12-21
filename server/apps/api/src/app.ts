import Fastify, { type FastifyInstance } from 'fastify';
import type { Db } from '@pickle/db';
import type { Config } from './config.js';
import { registerInviteRoutes } from './routes/invites.js';

export interface AppDeps {
  db: Db;
  config: Config;
  /** 시험에서 시각을 당기려고 바꿀 수 있다. */
  now?: () => number;
}

export interface AppContext {
  db: Db;
  config: Config;
  now: () => number;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  // api 는 NPMplus 뒤에서 127.0.0.1 로만 열려 있어 X-Forwarded-For 를 믿는다.
  const app = Fastify({ logger: false, trustProxy: true });
  const ctx: AppContext = { db: deps.db, config: deps.config, now: deps.now ?? Date.now };
  app.get('/healthz', async () => ({ status: 'ok' }));
  registerInviteRoutes(app, ctx);
  return app;
}
