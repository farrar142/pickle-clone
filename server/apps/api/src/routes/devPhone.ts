// 개발용 받는 화면 `/__dev/phone`(`ctx.calls.phoneStubToken`, #520).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export function registerDevPhoneRoutes(app: FastifyInstance, ctx: AppContext): void {
  void app;
  void ctx;
}
