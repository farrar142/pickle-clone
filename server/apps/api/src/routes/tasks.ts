// 작업 목록·상세·취소 `/v1/tasks` 와 「한 일」 `/v1/history`(§5).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export const registerTaskRoutes: (app: FastifyInstance, ctx: AppContext) => void = () => {};
