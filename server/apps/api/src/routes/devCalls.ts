// 시험: `POST /__dev/calls/{id}/say`(`ctx.calls.devVoice`, #511).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export function registerDevCallRoutes(app: FastifyInstance, ctx: AppContext): void {
  void app;
  void ctx;
}
