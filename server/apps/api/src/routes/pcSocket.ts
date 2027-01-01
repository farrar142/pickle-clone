import { randomBytes } from 'node:crypto';
import { isSuspended } from '@pickle/events';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { pcs } from '@pickle/db';
import { CLOSE, connectMessage, isOlderVersion, isSignedCap, verifyByPc, WS_PATH, type AgentFrame, type ServerFrame } from '@pickle/pc-protocol';
import type { AppContext } from '../app.js';
import { screenSignal } from '../permission.js';
import { ApiError, sendError } from '../http.js';

/** 접속 증명을 기다리는 시간. */
const AUTH_TIMEOUT_MS = 10_000;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** PC 프로그램의 접속. 난수에 PC 열쇠로 서명해야 받는다(명세 08 §5). */
export function registerPcSocket(app: FastifyInstance, ctx: AppContext): void {
  const { db, config } = ctx;

  app.get(
    WS_PATH,
    {
      websocket: true,
      preValidation: async (req, reply) => {
        if (!ctx.pcHub) return sendError(reply, new ApiError(404, 'not_found', '찾을 수 없어요.'));
        const pc = (req.query as { pc?: unknown }).pc;
        if (typeof pc !== 'string' || !UUID.test(pc)) return sendError(reply, new ApiError(401, 'unauthorized', '등록한 PC 가 아니에요.'));
      },
    },
    (socket, req) => {
      const hub = ctx.pcHub!;
      const pcId = (req.query as { pc: string }).pc;
      const nonce = randomBytes(24).toString('base64url');
      let state: 'challenged' | 'checking' | 'ready' = 'challenged';
      let userId = '';
      const failed = (e: unknown) => req.log.error({ err: e, pcId }, 'PC 프레임 처리 실패');
      const send = (frame: ServerFrame) => socket.send(JSON.stringify(frame));
      const timeout = setTimeout(() => socket.close(CLOSE.authTimeout, 'auth timeout'), AUTH_TIMEOUT_MS);
      socket.on('close', () => clearTimeout(timeout));
      socket.on('error', () => socket.terminate());

      async function authenticate(frame: Extract<AgentFrame, { type: 'auth' }>): Promise<void> {
        const [pc] = await db.select().from(pcs).where(eq(pcs.id, pcId)).limit(1);
        if (!pc || frame.pcId !== pcId || !verifyByPc(pc.pcPublicKey, connectMessage(pcId, nonce), String(frame.signature))) return socket.close(CLOSE.unauthorized, 'unauthorized');
        if (pc.revokedAt) {
          send({ type: 'revoked' });
          return socket.close(CLOSE.revoked, 'revoked');
        }
        // 등록은 둔다. 정지를 풀면 다시 붙는다.
        if (await isSuspended(db, pc.userId)) return socket.close(CLOSE.unauthorized, 'suspended');
        if (!isSignedCap(pc.cap)) return socket.close(CLOSE.unauthorized, 'unauthorized');
        const version = String(frame.version).slice(0, 40);
        if (isOlderVersion(version, config.pcMinAgentVersion)) return socket.close(CLOSE.upgradeRequired, 'upgrade required');
        if (socket.readyState !== socket.OPEN) return;
        clearTimeout(timeout);
        state = 'ready';
        userId = pc.userId;
        await hub.connect({ id: pc.id, userId: pc.userId, version, cap: pc.cap }, socket);
      }

      socket.on('message', (data: Buffer) => {
        let frame: AgentFrame;
        try {
          frame = JSON.parse(data.toString('utf8')) as AgentFrame;
        } catch {
          return socket.close(1003, 'invalid json');
        }
        if (state === 'challenged' && frame?.type === 'auth') {
          state = 'checking';
          void authenticate(frame).catch((e) => {
            req.log.error({ err: e, pcId }, 'PC 접속 실패');
            socket.close(1011, 'server error');
          });
        } else if (state === 'ready' && frame?.type === 'response') {
          hub.response(pcId, String(frame.id), frame.result);
        } else if (state === 'ready' && frame?.type === 'screen_capability') {
          void hub.screenCapability(pcId, userId, frame.available === true).catch(failed);
        } else if (state === 'ready' && frame?.type === 'apps') {
          hub.appsAnswer(pcId, String(frame.id), frame.apps);
        } else if (state === 'ready' && frame?.type === 'app_revoked') {
          void hub.revokeAnswer(pcId, String(frame.id), String(frame.appId), String(frame.signature)).catch(failed);
        } else if (state === 'ready' && (frame?.type === 'screen_idle' || frame?.type === 'screen_locked' || frame?.type === 'screen_stopped')) {
          const taskId = String(frame.taskId);
          if (UUID.test(taskId)) void screenSignal(ctx, { userId, pcId, taskId, type: frame.type }).catch(failed);
        } else {
          socket.close(1008, 'invalid message');
        }
      });

      send({ type: 'challenge', nonce });
    },
  );
}
