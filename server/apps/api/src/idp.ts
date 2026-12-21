import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { Config } from './config.js';

export const PROVIDERS = ['google', 'kakao'] as const;
export type Provider = (typeof PROVIDERS)[number];

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

export interface FlowParams {
  state: string;
  nonce: string;
  codeChallenge: string;
}

/**
 * Sandcorp-Auth 에는 공급자를 지정하는 인자가 없어 로그인 경로(/login/{provider})로 고른다.
 * `next` 는 같은 출처의 경로(/authorize?…)만 담는다 — 절대 주소·`//` 는 만들지 않는다.
 */
export function buildLoginUrl(config: Config, provider: Provider, flow: FlowParams): string {
  const authorize = new URLSearchParams({
    response_type: 'code',
    client_id: config.authClientId,
    redirect_uri: config.authRedirectUri,
    scope: 'openid profile email',
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: flow.codeChallenge,
    code_challenge_method: 'S256',
  });
  const next = `/authorize?${authorize.toString()}`;
  return `${config.authIssuer}/login/${provider}?next=${encodeURIComponent(next)}`;
}

export interface Identity {
  subject: string;
  email: string | null;
}

export class IdpError extends Error {
  constructor(
    readonly code: 'server_error',
    message: string,
  ) {
    super(message);
  }
}

export interface IdpClient {
  /** 코드를 id_token 으로 바꾸고 서명·발급자·대상·만료·nonce 를 검증해 신원을 돌려준다. */
  exchange(code: string, codeVerifier: string, nonce: string): Promise<Identity>;
}

export function createIdpClient(config: Config): IdpClient {
  const jwks = createRemoteJWKSet(new URL(`${config.authIssuer}/.well-known/jwks.json`), { timeoutDuration: 5000, cooldownDuration: 10_000 });
  return {
    async exchange(code, codeVerifier, nonce) {
      let res: Response;
      try {
        res = await fetch(`${config.authIssuer}/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.authRedirectUri,
            client_id: config.authClientId,
            client_secret: config.authClientSecret,
            code_verifier: codeVerifier,
          }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (e) {
        throw new IdpError('server_error', `토큰 교환 요청 실패: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (!res.ok) throw new IdpError('server_error', `토큰 교환 거부: ${res.status}`);
      const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
      if (typeof body?.id_token !== 'string') throw new IdpError('server_error', '응답에 id_token 이 없다');
      try {
        const { payload } = await jwtVerify(body.id_token, jwks, {
          issuer: config.authIssuer,
          audience: config.authClientId,
          algorithms: ['EdDSA', 'RS256'],
        });
        if (payload.nonce !== nonce) throw new Error('nonce 불일치');
        if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('sub 없음');
        return { subject: payload.sub, email: typeof payload.email === 'string' ? payload.email : null };
      } catch (e) {
        throw new IdpError('server_error', `id_token 검증 실패: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  };
}
