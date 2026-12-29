import Fastify, { type FastifyInstance } from 'fastify';
import { LauncherError, liveAttachPath, TASK_ID_PATTERN, USER_ID_PATTERN, type ComputerHost, type Launcher } from '@pickle/computer';

const taskBody = {
  type: 'object',
  required: ['taskId', 'userId'],
  additionalProperties: false,
  properties: { taskId: { type: 'string', pattern: TASK_ID_PATTERN.source }, userId: { type: 'string', pattern: USER_ID_PATTERN.source } },
} as const;
const deleteBody = {
  type: 'object',
  required: ['taskId'],
  additionalProperties: false,
  properties: { taskId: { type: 'string', pattern: TASK_ID_PATTERN.source } },
} as const;
const volumeBody = {
  type: 'object',
  required: ['userId'],
  additionalProperties: false,
  properties: { userId: { type: 'string', pattern: USER_ID_PATTERN.source } },
} as const;

const taskParams = {
  type: 'object',
  required: ['taskId'],
  additionalProperties: false,
  properties: { taskId: { type: 'string', pattern: TASK_ID_PATTERN.source } },
} as const;

const STATUS: Record<LauncherError['code'], number> = { busy: 429, bad_request: 400, docker: 502, unreachable: 502 };

/** launcher HTTP. 입력은 id 뿐이고 그 밖의 필드는 거절한다. worker 와만 이어진 내부 네트워크에서 듣는다. */
export function buildLauncherApp(service: Launcher & ComputerHost): FastifyInstance {
  const app = Fastify({ logger: false, ajv: { customOptions: { removeAdditional: false } } }) // 모르는 필드는 지우지 않고 거절한다;
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof LauncherError) return reply.code(STATUS[err.code]).send({ error: { code: err.code, message: err.message } });
    const validation = (err as { validation?: unknown }).validation;
    if (validation) return reply.code(400).send({ error: { code: 'bad_request', message: '입력이 올바르지 않다(id 만 받는다)' } });
    // 깨진 JSON 같은 요청 쪽 오류는 서버 오류(500)가 아니라 그 4xx 로 돌려준다.
    const status = (err as { statusCode?: unknown }).statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) return reply.code(status).send({ error: { code: 'bad_request', message: '요청이 올바르지 않다' } });
    console.error('[launcher]', err);
    return reply.code(500).send({ error: { code: 'internal', message: '내부 오류' } });
  });

  app.get('/healthz', async () => ({ ok: true }));
  app.post('/v1/create', { schema: { body: taskBody } }, async (req) => {
    const b = req.body as { taskId: string; userId: string };
    return service.create(b.taskId, b.userId);
  });
  app.post('/v1/delete', { schema: { body: deleteBody } }, async (req, reply) => {
    await service.delete((req.body as { taskId: string }).taskId);
    return reply.code(204).send();
  });
  app.get('/v1/list', async () => service.list());
  app.post('/v1/volumes/ensure', { schema: { body: volumeBody } }, async (req, reply) => {
    await service.ensureVolume((req.body as { userId: string }).userId);
    return reply.code(204).send();
  });
  app.post('/v1/volumes/delete', { schema: { body: volumeBody } }, async (req, reply) => {
    await service.removeVolume((req.body as { userId: string }).userId);
    return reply.code(204).send();
  });
  app.post(liveAttachPath(':taskId'), { schema: { params: taskParams } }, async (req, reply) => {
    await service.attachLive((req.params as { taskId: string }).taskId);
    return reply.code(204).send();
  });
  app.delete(liveAttachPath(':taskId'), { schema: { params: taskParams } }, async (req, reply) => {
    await service.detachLive((req.params as { taskId: string }).taskId);
    return reply.code(204).send();
  });
  return app;
}
