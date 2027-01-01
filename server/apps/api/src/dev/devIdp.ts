import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface DevIdpOptions {
  clientId: string;
  clientSecret: string;
  /** 인가 요청이 가져올 수 있는 redirect_uri(정확히 같아야 한다). */
  redirectUri: string;
  port: number;
  host?: string;
  /** 바깥에서 보이는 issuer. 없으면 `http://127.0.0.1:<port>`. */
  issuer?: string;
}

export type DevIdpEnvResult = { ok: true; options: DevIdpOptions } | { ok: false; reason: string };

/** devIdpMain 이 읽는 env 를 옵션으로 바꾼다. 운영(NODE_ENV=production)에서는 DEV_IDP_ALLOW=1 이 있을 때만 허용한다. */
export function devIdpOptionsFromEnv(env: NodeJS.ProcessEnv): DevIdpEnvResult {
  if (env.NODE_ENV === 'production' && env.DEV_IDP_ALLOW !== '1') {
    return { ok: false, reason: '개발용 가짜 IdP 는 운영에서 띄우지 않는다(스테이징은 DEV_IDP_ALLOW=1)' };
  }
  return {
    ok: true,
    options: {
      clientId: env.PICKLE_AUTH_CLIENT_ID || 'dev-client',
      clientSecret: env.PICKLE_AUTH_CLIENT_SECRET || 'dev-secret',
      redirectUri: env.PICKLE_AUTH_REDIRECT_URI || 'http://127.0.0.1:8080/auth/callback',
      port: Number(env.DEV_IDP_PORT || 8090),
      host: env.DEV_IDP_HOST || '127.0.0.1',
      issuer: env.DEV_IDP_ISSUER ? env.DEV_IDP_ISSUER.replace(/\/+$/, '') : undefined,
    },
  };
}

interface Grant {
  sub: string;
  nonce: string;
  challenge: string;
}

const PRESETS = ['dev-user-1', 'dev-user-2', 'dev-user-3'];
// 폰에서 누르는 화면이라 입력칸·버튼·링크를 48px 이상으로 둔다. 16px 미만 입력칸은 모바일 브라우저가 확대한다.
const STYLE =
  '<style>body{font:18px sans-serif;margin:24px}input,button,p a{box-sizing:border-box;font:inherit;min-height:48px;padding:0 16px}' +
  'input,button{width:100%;margin-bottom:12px}p a{display:flex;align-items:center}</style>';
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * 로컬 개발 전용 가짜 외부 OIDC. 로그인·인가·토큰·JWKS 만 흉내 낸다.
 * api 서버와 별개 프로세스(`pnpm dev:idp`)라서 운영에서는 아무도 띄우지 않는다.
 */
export async function startDevIdp(o: DevIdpOptions) {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'dev', alg: 'EdDSA', use: 'sig' };
  const grants = new Map<string, Grant>();
  let issuer = '';
  let n = 0;

  const json = (res: import('node:http').ServerResponse, status: number, body: unknown) => {
    res.statusCode = status;
    res.setHeader('content-type', 'application/json').end(JSON.stringify(body));
  };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');

    if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      return json(res, 200, {
        issuer,
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
        jwks_uri: `${issuer}/.well-known/jwks.json`,
        token_endpoint_auth_methods_supported: ['client_secret_post'],
        id_token_signing_alg_values_supported: ['EdDSA'],
      });
    }
    if (req.method === 'GET' && url.pathname === '/.well-known/jwks.json') return json(res, 200, { keys: [jwk] });

    // 공급자 선택 뒤 로그인. `sub`(또는 `dev_sub`)를 주면 바로 그 사용자로, 아니면 고르는 페이지를 보여 준다.
    const login = /^\/login\/(google|kakao|kakao_account|apple|line)$/.exec(url.pathname);
    if (req.method === 'GET' && login) {
      const next = url.searchParams.get('next') ?? '';
      if (!next.startsWith('/authorize?')) return json(res, 400, { error: 'invalid_next' });
      const withSub = (sub: string) => `${next}&dev_sub=${encodeURIComponent(sub)}`;
      const sub = url.searchParams.get('sub') || url.searchParams.get('dev_sub');
      if (sub) {
        res.statusCode = 302;
        res.setHeader('location', withSub(sub)).end();
        return;
      }
      const links = PRESETS.map((s) => `<p><a href="${esc(withSub(s))}">${esc(s)}</a></p>`).join('');
      const form =
        `<form method="get" action="/login/${login[1]}"><input type="hidden" name="next" value="${esc(next)}">` +
        '<input name="sub" aria-label="이름" placeholder="이름" required autocapitalize="off" autocomplete="off" spellcheck="false">' +
        '<button type="submit">로그인</button></form>';
      res.setHeader('content-type', 'text/html; charset=utf-8').end(
        `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>dev idp</title>${STYLE}<h1>${esc(login[1]!)}</h1>${form}${links}`,
      );
      return;
    }

    if (req.method === 'GET' && url.pathname === '/authorize') {
      const q = url.searchParams;
      const redirectUri = q.get('redirect_uri');
      if (q.get('client_id') !== o.clientId || redirectUri !== o.redirectUri) return json(res, 400, { error: 'invalid_client' });
      if (q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge') || !q.get('state')) {
        return json(res, 400, { error: 'invalid_request' });
      }
      const code = `dev-code-${++n}-${Math.random().toString(36).slice(2)}`;
      grants.set(code, { sub: q.get('dev_sub') || PRESETS[0]!, nonce: q.get('nonce') ?? '', challenge: q.get('code_challenge')! });
      const back = new URL(o.redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', q.get('state')!);
      res.statusCode = 302;
      res.setHeader('location', back.toString()).end();
      return;
    }

    if (req.method === 'POST' && url.pathname === '/token') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        const f = new URLSearchParams(raw);
        const grant = grants.get(f.get('code') ?? '');
        const verifierOk = grant && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === grant.challenge;
        if (!grant || f.get('client_id') !== o.clientId || f.get('client_secret') !== o.clientSecret || !verifierOk) {
          return json(res, 400, { error: 'invalid_grant' });
        }
        grants.delete(f.get('code')!);
        const idToken = await new SignJWT({ nonce: grant.nonce, email: `${grant.sub}@example.com` })
          .setProtectedHeader({ alg: 'EdDSA', kid: 'dev' })
          .setSubject(grant.sub)
          .setIssuer(issuer)
          .setAudience(o.clientId)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);
        json(res, 200, { id_token: idToken, access_token: 'dev', token_type: 'Bearer' });
      });
      return;
    }

    res.statusCode = 404;
    res.end();
  });

  await new Promise<void>((r) => server.listen(o.port, o.host ?? '127.0.0.1', r));
  issuer = o.issuer ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url: issuer, close: () => new Promise<void>((r) => server.close(() => r())) };
}
