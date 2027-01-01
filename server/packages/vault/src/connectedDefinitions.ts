// 노드에 주는 제공자 정의(업스트림 `docs/protocol.md` 「Provider definitions」). 우리 설정의 주소로 만든다.
// 노드는 포트 없는 https 주소만 받는다. 아니면 `null` 이고 그 제공자는 노드를 거치지 않는다.
import { createHash } from 'node:crypto';
import type { Definitions } from './vault.js';

export interface ProviderUrls {
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string | null;
  /** 토큰을 붙여 보낼 수 있는 곳. 주소의 경로 아래 `prefixes` 만, 없으면 그 경로 하나만. */
  api: Array<{ url: string; prefixes?: string[] }>;
}

const nodeUrl = (text: string): URL | null => {
  const url = URL.canParse(text) ? new URL(text) : null;
  return url && url.protocol === 'https:' && !url.port && !url.username && !url.search && !url.hash ? url : null;
};

export interface DefinitionOptions {
  /** 호출하는 쪽이 값을 정할 수 있는 동의 주소의 항목. */
  params?: string[];
  idClaims?: string[];
  /** 비밀이 없는(동적 등록한) 클라이언트. */
  secretless?: boolean;
  /** 동의 주소와 토큰 요청에 노드가 늘 붙이는 값. */
  fixed?: Array<[string, string]>;
}

export function oauthDefinitions(name: string, urls: ProviderUrls, o: DefinitionOptions): Definitions | null {
  const all = [urls.authUrl, urls.tokenUrl, ...(urls.revokeUrl ? [urls.revokeUrl] : []), ...urls.api.map((a) => a.url)];
  if (all.some((u) => !nodeUrl(u))) return null;
  const api = new Map<string, { prefixes: string[]; exact: string[] }>();
  for (const { url, prefixes } of urls.api) {
    const { hostname, pathname } = new URL(url);
    const base = pathname.replace(/\/+$/, '');
    const rule = api.get(hostname) ?? { prefixes: [], exact: [] };
    if (prefixes) rule.prefixes.push(...prefixes.map((p) => `${base}${p}`));
    else rule.exact.push(pathname);
    api.set(hostname, rule);
  }
  const bytes = Buffer.from(
    JSON.stringify({
      [name]: {
        client: o.secretless ? 'dynamic' : 'static',
        authorize: { url: urls.authUrl, fixed: o.fixed ?? [], allowed: o.params ?? [], key_param: '' },
        scope_param: o.params?.includes('scope') ? 'scope' : '',
        scope_delimiter: ' ',
        pkce: 'S256',
        token: { url: urls.tokenUrl, client_auth: o.secretless ? 'none' : 'body', body: 'form', headers: [], bearer: '', fixed: o.fixed ?? [], ok_field: '' },
        token_container: '',
        revoke: urls.revokeUrl ? { url: urls.revokeUrl, client_auth: 'none', bearer: '' } : null,
        inject: { header: 'Authorization', prefix: 'Bearer ', paths: ['access_token'] },
        public: [
          { path: 'scope', type: 'string', max: 8192 },
          { path: 'expires_in', type: 'integer' },
        ],
        id_token_claims: (o.idClaims ?? []).map((path) => ({ path, type: 'string', max: 320 })),
        api: [...api].map(([host, rule]) => ({ host, ...rule })),
      },
    }),
  );
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
