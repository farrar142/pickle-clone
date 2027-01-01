import { localeOf, localizeDeep } from '@pickle/protocol';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** 오류 응답을 `{error:{code,message}}` 꼴로 만든다. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export function sendError(reply: FastifyReply, e: ApiError): FastifyReply {
  for (const [k, v] of Object.entries(e.headers)) void reply.header(k, v);
  const locale = localeOf(reply.request.headers['accept-language']);
  return reply.status(e.status).send({ error: { code: e.code, ...localizeDeep(locale, { message: e.message, ...e.extra }) } });
}

/** 처리하다 던진 [ApiError] 는 그 답으로 보낸다. */
export const handled =
  (handle: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
  async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
    try {
      return await handle(req, reply);
    } catch (e) {
      if (e instanceof ApiError) return sendError(reply, e);
      throw e;
    }
  };
