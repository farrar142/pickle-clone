// 걸어 온 전화(명세 14 §9): LiveKit webhook 으로 울리는 전화를 받고, 주인의 기록 지우기를 맡는다.
import type { FastifyInstance } from 'fastify';
import { acceptInbound, eraseInbound, hangupInbound, phoneNumberHash } from '@pickle/events';
import { normalizePhoneNumber } from '@pickle/protocol';
import { createInboundReader } from '@pickle/voice';
import type { AppContext } from '../app.js';
import { requireAuth } from '../auth.js';
import { ApiError, sendError } from '../http.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function registerPhoneInboundRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { db, redis, now, rooms } = ctx;

  app.delete('/v1/phone-inbound/:id', { preHandler: requireAuth(ctx) }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const erased = UUID.test(id) ? await db.transaction((tx) => eraseInbound(tx, req.auth!.userId, { inboundId: id })) : [];
    if (!erased.length) return sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
    await hangupInbound({ db, redis, rooms }, erased, now());
    return reply.status(204).send();
  });

  const { livekit, phoneSip, phoneLine } = ctx.calls;
  if (phoneLine !== 'sip' || !phoneSip?.inboundTls || !livekit || !rooms) return;
  const read = createInboundReader(livekit);

  void app.register(async (scope) => {
    // 서명은 받은 글 그대로를 본다.
    scope.addContentTypeParser(['application/webhook+json', 'application/json'], { parseAs: 'string' }, (_req, body, done) => done(null, body));
    scope.post('/internal/livekit/webhook', async (req, reply) => {
      let join;
      try {
        join = await read(req.body as string, req.headers.authorization);
      } catch {
        return reply.status(401).send();
      }
      if (!join) return reply.status(204).send();
      // 트렁크는 번호를 가리지 않는다. 우리 번호로 걸려 온 것만 받는다.
      if (normalizePhoneNumber(join.called) !== phoneSip.number) {
        await rooms.deleteRoom(join.room);
        req.log.warn({ event: 'phone_inbound', decision: 'not_ours', header: join.called !== '' }, '걸어 온 전화');
        return reply.status(204).send();
      }
      const number = normalizePhoneNumber(join.caller);
      const at = new Date(now());
      // 게이트웨이가 답하지 않으면 자리를 모른 채 받는다.
      const voice = await ctx.voiceGateway?.health().catch(() => null);
      const decision = await acceptInbound(
        db,
        { sipCallId: join.sipCallId, room: join.room, number, numberHash: number ? phoneNumberHash(number, phoneSip.numberHashKey) : null, now: at },
        { plan: ctx.calls.phonePlan, voice },
      );
      // 받지 않는 방은 지워 끊는다.
      if (decision.kind === 'rejected' || (decision.kind === 'duplicate' && !decision.sameRoom)) await rooms.deleteRoom(join.room);
      // 넣기 전에 죽었으면 다시 온 webhook 이 넣는다. 같은 jobId 는 하나다.
      else if (decision.callId) await ctx.voiceQueue.add('inbound', { callId: decision.callId }, { jobId: `call-${decision.callId}` });
      req.log.info({ event: 'phone_inbound', decision: decision.kind }, '걸어 온 전화');
      return reply.status(204).send();
    });
  });
}
