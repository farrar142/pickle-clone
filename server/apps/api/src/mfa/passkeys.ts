// 패스키 등록과 패스키 로그인(명세 21 §16.25). 앱 연결 도메인(`PASSKEY_ORIGINS`)을 정한 서버에만 있다.
import { randomUUID } from 'node:crypto';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { and, count, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { passkeys, type Db } from '@pickle/db';
import type { AppContext } from '../app.js';
import { requireAuth, type AuthInfo } from '../auth.js';
import { ApiError } from '../http.js';
import { lockLiveSession, lockUser } from '../password/cut.js';
import { AuthLimits, clientKey, MINUTE } from '../password/limits.js';
import { bodyOf, deviceIn, invalidRequest, isUniqueViolation, text, UUID_RE } from '../password/request.js';
import { issueSession } from '../routes/session.js';

const MAX_PASSKEYS = 10;
const TTL_SECONDS = 300;

const failed = () => new ApiError(400, 'passkey_failed', '패스키를 확인하지 못했어요. 다시 해 주세요.');

export function registerPasskeyRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { passkey } = ctx.config;
  if (!passkey) return;
  const { db, redis, now } = ctx;
  const limits = new AuthLimits(redis, now);
  const auth = requireAuth(ctx);
  const expected = { expectedOrigin: passkey.origins, expectedRPID: passkey.rpId, requireUserVerification: true };

  const fresh = async (info: AuthInfo) => {
    if (!(await ctx.reauth.isFresh(info))) throw new ApiError(403, 'reauth_required', '다시 로그인해 주세요.');
  };
  /** 한 번 낸 challenge 는 한 번만 쓴다. */
  const keep = (key: string, challenge: string) => redis.set(`pickle:passkey:${key}`, challenge, 'EX', TTL_SECONDS);
  const take = async (key: string) => {
    const challenge = await redis.getdel(`pickle:passkey:${key}`);
    if (!challenge) throw failed();
    return challenge;
  };

  app.post('/v1/passkeys/options', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    await fresh(req.auth!);
    const mine = await db.select({ id: passkeys.credentialId }).from(passkeys).where(eq(passkeys.userId, userId));
    if (mine.length >= MAX_PASSKEYS) throw new ApiError(409, 'passkey_limit', '패스키가 너무 많아요. 쓰지 않는 것을 지워 주세요.');
    const options = await generateRegistrationOptions({
      rpName: 'Pickle',
      rpID: passkey.rpId,
      userName: 'Pickle',
      userID: new TextEncoder().encode(userId),
      excludeCredentials: mine.map(({ id }) => ({ id })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
    await keep(sessionId, options.challenge);
    return options;
  });

  app.post('/v1/passkeys', { preHandler: auth }, async (req) => {
    const { userId, sessionId } = req.auth!;
    const b = bodyOf(req);
    const name = text(b, 'name', 100);
    const challenge = await take(sessionId);
    const done = await verifyRegistrationResponse({ response: b.response as never, expectedChallenge: challenge, ...expected }).catch(() => null);
    if (!done?.verified) throw failed();
    const { credential } = done.registrationInfo;
    try {
      return await db.transaction(async (tx) => {
        await lockLiveSession(tx, userId, sessionId);
        const [row] = await tx
          .insert(passkeys)
          .values({ userId, name, credentialId: credential.id, publicKey: Buffer.from(credential.publicKey).toString('base64url'), counter: credential.counter })
          .returning({ id: passkeys.id });
        return row;
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw failed();
      throw e;
    }
  });

  app.delete('/v1/passkeys/:id', { preHandler: auth }, async (req, reply) => {
    await fresh(req.auth!);
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) throw invalidRequest();
    await db.delete(passkeys).where(and(eq(passkeys.id, id), eq(passkeys.userId, req.auth!.userId)));
    return reply.status(204).send();
  });

  app.post('/v1/auth/passkey/options', async (req) => {
    await limits.check('passkey-ip', clientKey(req.ip), 60, 10 * MINUTE);
    const options = await generateAuthenticationOptions({ rpID: passkey.rpId, userVerification: 'required' });
    const flowId = randomUUID();
    await keep(flowId, options.challenge);
    return { flowId, options };
  });

  /** 기기 잠금 확인을 거친 패스키만 받는다. 2단계를 또 묻지 않는다. */
  app.post('/v1/auth/passkey/login', async (req) => {
    await limits.check('passkey-ip', clientKey(req.ip), 60, 10 * MINUTE);
    const b = bodyOf(req);
    const flowId = text(b, 'flowId', 64);
    const device = deviceIn(b);
    const response = b.response as { id?: unknown } | undefined;
    if (typeof response?.id !== 'string' || response.id.length > 1400) throw failed();
    const challenge = await take(flowId);
    const [mine] = await db.select().from(passkeys).where(eq(passkeys.credentialId, response.id)).limit(1);
    if (!mine) throw failed();
    const done = await verifyAuthenticationResponse({
      response: response as never,
      expectedChallenge: challenge,
      credential: { id: mine.credentialId, publicKey: new Uint8Array(Buffer.from(mine.publicKey, 'base64url')), counter: mine.counter },
      ...expected,
    }).catch(() => null);
    if (!done?.verified) throw failed();
    return db.transaction(async (tx) => {
      await lockUser(tx, mine.userId);
      // 확인하는 사이에 지워진 패스키는 들어오지 못한다.
      const [still] = await tx.select({ n: count() }).from(passkeys).where(eq(passkeys.id, mine.id));
      if (!still!.n) throw failed();
      await tx.update(passkeys).set({ counter: done.authenticationInfo.newCounter, lastUsedAt: new Date(now()) }).where(eq(passkeys.id, mine.id));
      return issueSession({ ...ctx, db: tx as unknown as Db }, mine.userId, device, 'passkey');
    });
  });
}
