// 예약 `/v1/schedules` 와 `X-Time-Zone`, 시험용 `/__dev/schedules/{id}/due`(명세 06 §11·§15, #477).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export function registerScheduleRoutes(app: FastifyInstance, ctx: AppContext): void {
  void app;
  void ctx;
}
