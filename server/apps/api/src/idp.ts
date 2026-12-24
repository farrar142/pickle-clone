import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { ENTRY_PLACEHOLDER, type OidcButton, type OidcProvider } from './oidcConfig.js';

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const s256 = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

export interface FlowParams {
  state: string;
  nonce: string;
  codeChallenge: string;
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

/** 발급자 하나. 주소들은 처음 쓸 때 discovery 로 읽는다. */
export interface IdpClient {
  /** 브라우저를 보낼 주소. */
  loginUrl(button: OidcButton, flow: FlowParams): Promise<string>;
  /** 코드를 id_token 으로 바꾸고 서명·발급자·대상·만료·nonce 를 검증해 신원을 돌려준다. */
  exchange(code: string, codeVerifier: string, nonce: string): Promise<Identity>;
}

interface Discovered {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwks: JWTVerifyGetKey;
  /** 비밀값을 본문에 싣는다(아니면 Basic 헤더). */
  secretInBody: boolean;
}

const ALGORITHMS = ['RS256', 'PS256', 'ES256', 'EdDSA'];
const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

async function discover(p: OidcProvider): Promise<Discovered> {
  const res = await fetch(`${p.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`discovery 거부: ${res.status}`);
  const doc = (await res.json()) as Record<string, unknown>;
  if (doc.issuer !== p.issuer) throw new Error('discovery 의 issuer 가 설정과 다르다');
  const endpoint = (key: string): string => {
    const value = doc[key];
    const url = typeof value === 'string' && URL.canParse(value) ? new URL(value) : null;
    if (!url || (url.protocol !== 'https:' && !(p.allowHttp && url.protocol === 'http:'))) throw new Error(`discovery 의 ${key} 가 https 주소가 아니다`);
    return value as string;
  };
  const methods = Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported : ['client_secret_basic'];
  return {
    authorizationEndpoint: endpoint('authorization_endpoint'),
    tokenEndpoint: endpoint('token_endpoint'),
    jwks: createRemoteJWKSet(new URL(endpoint('jwks_uri')), { timeoutDuration: 5000, cooldownDuration: 10_000 }),
    secretInBody: methods.includes('client_secret_post'),
  };
}

export function createIdpClient(p: OidcProvider): IdpClient {
  let cached: Promise<Discovered> | null = null;
  const discovered = (): Promise<Discovered> =>
    (cached ??= discover(p).catch((e) => {
      cached = null; // 실패는 붙들지 않는다. 다음 요청에서 다시 읽는다.
      throw new IdpError('server_error', `발급자 ${p.name}: ${reason(e)}`);
    }));
  return {
    async loginUrl(button, flow) {
      const url = new URL((await discovered()).authorizationEndpoint);
      const params: [string, string][] = [
        ...button.params,
        ['response_type', 'code'],
        ['client_id', p.clientId],
        ['redirect_uri', p.redirectUri],
        ['scope', p.scope],
        ['state', flow.state],
        ['nonce', flow.nonce],
        ['code_challenge', flow.codeChallenge],
        ['code_challenge_method', 'S256'],
      ];
      for (const [k, v] of params) url.searchParams.set(k, v);
      // 틀에는 같은 출처의 경로만 넣는다. 함수로 바꿔 `$` 가 해석되지 않게 한다.
      return button.entry ? button.entry.replace(ENTRY_PLACEHOLDER, () => encodeURIComponent(url.pathname + url.search)) : url.toString();
    },
    async exchange(code, codeVerifier, nonce) {
      const d = await discovered();
      const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: p.redirectUri, code_verifier: codeVerifier });
      const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
      if (d.secretInBody) {
        form.set('client_id', p.clientId);
        form.set('client_secret', p.clientSecret);
      } else {
        headers.authorization = `Basic ${Buffer.from(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(p.clientSecret)}`).toString('base64')}`;
      }
      let res: Response;
      try {
        res = await fetch(d.tokenEndpoint, { method: 'POST', headers, body: form, redirect: 'error', signal: AbortSignal.timeout(10_000) });
      } catch (e) {
        throw new IdpError('server_error', `토큰 교환 요청 실패: ${reason(e)}`);
      }
      if (!res.ok) throw new IdpError('server_error', `토큰 교환 거부: ${res.status}`);
      const body = (await res.json().catch(() => null)) as { id_token?: unknown } | null;
      if (typeof body?.id_token !== 'string') throw new IdpError('server_error', '응답에 id_token 이 없다');
      try {
        const { payload } = await jwtVerify(body.id_token, d.jwks, { issuer: p.issuer, audience: p.clientId, algorithms: ALGORITHMS, requiredClaims: ['exp', 'sub'] });
        if (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== p.clientId) throw new Error('azp 불일치');
        if (payload.nonce !== nonce) throw new Error('nonce 불일치');
        if (typeof payload.sub !== 'string' || !payload.sub) throw new Error('sub 없음');
        return { subject: payload.sub, email: typeof payload.email === 'string' ? payload.email : null };
      } catch (e) {
        throw new IdpError('server_error', `id_token 검증 실패: ${reason(e)}`);
      }
    },
  };
}
