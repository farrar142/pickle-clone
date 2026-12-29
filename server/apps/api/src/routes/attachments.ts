// 첨부 올리기·작은 그림·정책과 `DELETE /v1/artifacts/{id}`(명세 15 §3, §9).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export const registerAttachmentRoutes: (app: FastifyInstance, ctx: AppContext) => void = () => {};
