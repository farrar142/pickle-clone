// 공개 범위 `/v1/contacts/levels`·`/v1/contacts/defaults`(§8).
import type { FastifyInstance } from 'fastify';
import type { AppContext } from '../app.js';

export const registerSharingRoutes: (app: FastifyInstance, ctx: AppContext) => void = () => {};
