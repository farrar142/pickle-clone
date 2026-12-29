// 기기 요청의 결과 `/v1/device-requests`(명세 15 §7).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export const registerDeviceRequestRoutes: (app: FastifyInstance, ctx: AppContext) => void = () => {};
