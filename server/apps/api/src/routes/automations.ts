// 자동화 `/v1/automations`(명세 11 §14)와 시험용 `/__dev/automations/{id}/due`. 만들기는 채팅에서만 한다.
import { and, eq, like } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { automationHistory, listAutomations, pullAutomation, removeAutomation, ScheduleError, toWireAutomation, updateAutomation } from '@pickle/events';
import { automationUsage, heldNotices, messages, users } from '@pickle/db';
import type { AutomationRunsResponse, AutomationsResponse } from '@pickle/protocol';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUS: Record<ScheduleError['code'], number> = { invalid: 400, past: 400, not_found: 404, version: 409, limit: 409, revived: 409, disconnected: 409 };
const notFound = () => new ApiError(404, 'not_found', '찾을 수 없어요.');
const invalid = () => new ApiError(400, 'invalid_request', '요청이 올바르지 않아요.');

export function registerAutomationRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis } = ctx;
  const auth = requireAuth(ctx);
  const now = () => new Date(ctx.now());

  type Handler = (req: FastifyRequest, reply: FastifyReply, userId: string) => Promise<unknown>;
  const route = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, handler: Handler) =>
    app.route({
      method,
      url,
      preHandler: auth,
      handler: async (req, reply) => {
        try {
          // 연결 기능이 꺼진 배포에는 자동화가 없다. 앱은 404 면 자동화 줄을 숨긴다.
          if (!ctx.connect.enabled) throw notFound();
          return await handler(req, reply, req.auth!.userId);
        } catch (e) {
          if (e instanceof ApiError) return sendError(reply, e);
          if (e instanceof ScheduleError) return sendError(reply, new ApiError(STATUS[e.code], e.code === 'invalid' ? 'invalid_request' : e.code, e.message));
          throw e;
        }
      },
    });

  const automationId = (req: FastifyRequest): string => {
    const { id } = req.params as { id: string };
    if (!UUID.test(id)) throw notFound();
    return id;
  };

  const timeZoneOf = async (userId: string): Promise<string> => (await db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)))[0]!.timezone;

  route('GET', '/v1/automations', async (_req, _reply, userId): Promise<AutomationsResponse> => {
    const timeZone = await timeZoneOf(userId);
    return { automations: (await listAutomations(db, userId)).map((a) => toWireAutomation(a, timeZone, now())) };
  });

  route('PATCH', '/v1/automations/:id', async (req, _reply, userId) => {
    const id = automationId(req);
    const body = (typeof req.body === 'object' && req.body ? req.body : {}) as Record<string, unknown>;
    const { version, state, instruction, ringAtNight, cycle, below, above } = body;
    if (typeof version !== 'number' || [state, instruction, ringAtNight, cycle, below, above].every((v) => v === undefined)) throw invalid();
    if (
      (state !== undefined && state !== 'on' && state !== 'paused') ||
      (instruction !== undefined && typeof instruction !== 'string') ||
      (ringAtNight !== undefined && typeof ringAtNight !== 'boolean') ||
      (cycle !== undefined && (typeof cycle !== 'object' || cycle === null)) ||
      (below !== undefined && typeof below !== 'number') ||
      (above !== undefined && typeof above !== 'number') ||
      (below !== undefined && above !== undefined)
    ) {
      throw invalid();
    }
    const patch = { state, instruction, ringAtNight, cycle, below, above } as Parameters<typeof updateAutomation>[2];
    return toWireAutomation(await updateAutomation(db, redis, { ...patch, userId, id, version }, now()), await timeZoneOf(userId), now());
  });

  // 로그인 카드의 「이어서 로그인」. 작업은 worker 가 만든다(이미 있으면 그대로다).
  route('POST', '/v1/automations/:id/login', async (req, reply, userId) => {
    const id = automationId(req);
    const found = (await listAutomations(db, userId)).find((a) => a.id === id);
    if (!found) throw notFound();
    if (found.state !== 'paused' || (found.pausedReason !== 'login' && found.pausedReason !== 'code')) throw new ApiError(409, 'conflict', '로그인을 기다리는 지켜보기가 아니에요.');
    await ctx.automationQueue.add('login', { kind: 'login', userId, automationId: id });
    return reply.status(204).send();
  });

  route('DELETE', '/v1/automations/:id', async (req, reply, userId) => {
    await removeAutomation(db, redis, { userId, id: automationId(req) }, now());
    return reply.status(204).send();
  });

  route('GET', '/v1/automations/:id/runs', async (req, _reply, userId): Promise<AutomationRunsResponse> => {
    const runs = await automationHistory(db, userId, automationId(req));
    if (!runs) throw notFound();
    return { runs };
  });

  // 시험·스테이징에서만 연다. 운영에는 이 env 가 없어 경로가 없다.
  if (process.env.DEV_CLOCK_ALLOW === '1') {
    route('POST', '/__dev/automations/:id/due', async (req, reply, userId) => {
      await pullAutomation(db, userId, automationId(req), now(), { end: (req.body as { end?: unknown } | undefined)?.end === true });
      return reply.status(204).send();
    });
    // 하루 한도의 셈과 밤에 모은 것을 비운다. 확인 스크립트가 같은 사용자로 하루에 여러 번 돈다.
    route('POST', '/__dev/automations/forget', async (_req, reply, userId) => {
      await db.delete(automationUsage).where(eq(automationUsage.userId, userId));
      await db.delete(heldNotices).where(eq(heldNotices.userId, userId));
      // 하루 한 번인 「묶기 시작」 말풍선도 다시 나오게 한다.
      await db.update(messages).set({ clientId: null }).where(and(eq(messages.userId, userId), like(messages.clientId, 'automation-bundling:%')));
      return reply.status(204).send();
    });
  }
}
