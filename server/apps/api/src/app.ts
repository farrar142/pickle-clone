import Fastify, { type FastifyInstance } from 'fastify';
import type { Db } from '@pickle/db';
import type { Config } from './config.js';
import { createIdpClient, type IdpClient } from './idp.js';
import { registerAppTicketRoutes } from './routes/appTicket.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerOnboardingRoutes } from './routes/onboarding.js';
import { registerInviteRoutes } from './routes/invites.js';
import { registerSessionRoutes } from './routes/session.js';

/** 피클 세팅 작업을 큐에 넣는 자리. 실제 큐(BullMQ)는 worker 티켓에서 붙인다. */
export interface SetupQueue {
  enqueue(userId: string): Promise<void>;
}

export interface AppDeps {
  db: Db;
  config: Config;
  /** 시험에서 시각을 당기려고 바꿀 수 있다. */
  now?: () => number;
  /** 시험에서 가짜로 바꿀 수 있다. 기본은 Sandcorp-Auth 를 부른다. */
  idp?: IdpClient;
  setupQueue?: SetupQueue;
}

export interface AppContext {
  db: Db;
  config: Config;
  now: () => number;
  idp: IdpClient;
  setupQueue: SetupQueue;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  // api 는 NPMplus 뒤에서 127.0.0.1 로만 열려 있어 X-Forwarded-For 를 믿는다.
  const app = Fastify({ logger: false, trustProxy: true });
  const ctx: AppContext = { db: deps.db, config: deps.config, now: deps.now ?? Date.now, idp: deps.idp ?? createIdpClient(deps.config),
    setupQueue: deps.setupQueue ?? { enqueue: async () => {} },
  };
  app.get('/healthz', async () => ({ status: 'ok' }));
  registerInviteRoutes(app, ctx);
  registerAuthRoutes(app, ctx);
  registerAppTicketRoutes(app, ctx);
  registerSessionRoutes(app, ctx);
  registerOnboardingRoutes(app, ctx);
  return app;
}
