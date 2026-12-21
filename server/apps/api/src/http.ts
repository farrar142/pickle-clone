import type { FastifyReply } from 'fastify';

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
  return reply.status(e.status).send({ error: { code: e.code, message: e.message, ...e.extra } });
}
