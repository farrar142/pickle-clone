// 로그인 때의 기기·설치 확인(명세 21 §16.27). 업체 확인은 `IntegrityVerifier` 를 구현해 더한다.
import type { FastifyInstance } from 'fastify';
import { ApiError, sendError } from '../http.js';

export const INTEGRITY_PROVIDERS = ['stub'] as const;
export type IntegrityProvider = (typeof INTEGRITY_PROVIDERS)[number];
export type IntegrityVerdict = 'ok' | 'untrusted' | 'not_store' | 'outdated' | 'unsupported';

export const INTEGRITY_HEADER = 'x-pickle-integrity';

export type IntegrityVerifier = (token: string | undefined) => Promise<IntegrityVerdict>;

/** 앱이 스스로 본 결과(`stub:<결과>`)를 그대로 믿는다. */
const stub: IntegrityVerifier = async (token) =>
  (['ok', 'untrusted', 'not_store', 'outdated'] as const).find((v) => token === `stub:${v}`) ?? 'unsupported';

const VERIFIERS: Record<IntegrityProvider, IntegrityVerifier> = { stub };

const REFUSED: Record<Exclude<IntegrityVerdict, 'ok'>, string> = {
  untrusted: '보안 확인을 통과하지 못한 기기에서는 로그인할 수 없어요.',
  not_store: '스토어에서 받은 앱으로만 로그인할 수 있어요.',
  outdated: '스토어와 Play 서비스를 업데이트한 뒤 다시 해 주세요.',
  unsupported: '보안 확인을 지원하지 않는 기기이거나 옛 앱이에요. 앱을 새 판으로 올려 주세요.',
};

/** 세션이 생기거나 코드를 보내는 길. */
export const GUARDED = new Set([
  '/v1/auth/ticket/redeem',
  '/v1/auth/password/login',
  '/v1/auth/password/login/verify',
  '/v1/auth/password/signup/complete',
  '/v1/auth/password/reset/complete',
  '/v1/auth/passkey/login',
  '/v1/auth/phone/codes',
  '/v1/auth/phone/login',
  '/v1/waitlist',
  '/v1/auth/mfa/verify',
  '/v1/auth/mfa/approval/result',
]);

export function registerIntegrityCheck(app: FastifyInstance, provider: IntegrityProvider): void {
  const verify = VERIFIERS[provider];
  app.addHook('preHandler', async (req, reply) => {
    if (!GUARDED.has(req.routeOptions.url ?? '')) return;
    const header = req.headers[INTEGRITY_HEADER];
    const verdict = await verify(typeof header === 'string' ? header : undefined);
    if (verdict !== 'ok') return sendError(reply, new ApiError(403, `integrity_${verdict}`, REFUSED[verdict]));
  });
}
