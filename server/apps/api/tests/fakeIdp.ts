import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

export interface CodeSpec {
  sub: string;
  email?: string;
  /** 인가 요청에 실린 nonce. 일부러 다르게 줄 수 있다. */
  nonce: string;
  /** 인가 요청의 code_challenge(S256). 토큰 교환 때 code_verifier 와 맞는지 본다. */
  challenge: string;
  aud?: string;
  iss?: string;
}

/** 외부 OIDC 대신 쓰는 가짜 인가 서버(JWKS·토큰 엔드포인트). 포트는 운영체제가 정한다. */
export async function startFakeIdp(clientId = 'client-1', clientSecret = 'secret-1') {
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { extractable: true });
  const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA', use: 'sig' };
  const codes = new Map<string, CodeSpec>();
  let tokenCalls = 0;
  let n = 0;
  let issuer = '';

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET' && url.pathname === '/.well-known/openid-configuration') {
      res.setHeader('content-type', 'application/json').end(
        JSON.stringify({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/.well-known/jwks.json`, token_endpoint_auth_methods_supported: ['client_secret_post'] }),
      );
      return;
    }
    if (req.method === 'GET' && url.pathname === '/.well-known/jwks.json') {
      res.setHeader('content-type', 'application/json').end(JSON.stringify({ keys: [jwk] }));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        tokenCalls += 1;
        const f = new URLSearchParams(raw);
        const spec = codes.get(f.get('code') ?? '');
        const verifierOk = spec && createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') === spec.challenge;
        if (!spec || f.get('client_id') !== clientId || f.get('client_secret') !== clientSecret || !verifierOk) {
          res.statusCode = 400;
          res.setHeader('content-type', 'application/json').end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        codes.delete(f.get('code')!); // 코드는 한 번만
        const idToken = await new SignJWT({ nonce: spec.nonce, email: spec.email ?? `${spec.sub}@example.com` })
          .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
          .setSubject(spec.sub)
          .setIssuer(spec.iss ?? issuer)
          .setAudience(spec.aud ?? clientId)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);
        res.setHeader('content-type', 'application/json').end(JSON.stringify({ id_token: idToken, access_token: 'x', token_type: 'Bearer' }));
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: issuer,
    get tokenCalls() {
      return tokenCalls;
    },
    issueCode(spec: CodeSpec): string {
      const code = `code-${++n}`;
      codes.set(code, spec);
      return code;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export type FakeIdp = Awaited<ReturnType<typeof startFakeIdp>>;
