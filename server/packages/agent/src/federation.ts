/**
 * Anthropic workload identity federation.
 * 발급자(Sandcorp-Auth)의 짧은 JWT 를 Anthropic 액세스 토큰으로 바꿔 `Authorization: Bearer` 로 쓴다.
 * 교환마다 새 JWT 를 받는다(`jti` 는 한 번만 쓸 수 있다). 액세스 토큰은 만료 전까지 프로세스 안에 둔다.
 * 비밀·JWT·액세스 토큰은 오류 메시지에 싣지 않는다.
 */

export const GRANT_TYPE_JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
/** 발급자 JWT 의 대상(`aud`)으로 요청하는 자원. */
export const FEDERATION_RESOURCE = 'https://api.anthropic.com';

const REFRESH_MARGIN_SEC = 120;
const SHORT_LIFETIME_SEC = 240;
const DEFAULT_LIFETIME_SEC = 60;

export interface FederationConfig {
  /** 발급자 token endpoint(`<PICKLE_AUTH_ISSUER>/token`). */
  identityTokenUrl: string;
  clientId: string;
  clientSecret: string;
  /** 발급자 JWT 의 scope. 기계 클라이언트의 scope 와 맞아야 한다. */
  scope?: string;
  /** 발급자 JWT 의 대상(`resource`). 비우면 `FEDERATION_RESOURCE`. */
  resource?: string;
  ruleId: string;
  organizationId: string;
  serviceAccountId?: string;
  workspaceId?: string;
  /** 교환 주소 접두사. 기본은 공식 주소. */
  baseUrl?: string;
}

/** 토큰을 얻지 못했다. 메시지에는 단계와 상태만 있다. */
export class FederationError extends Error {}

export interface FederationDeps {
  fetch?: typeof globalThis.fetch;
  /** 만료 계산 시각(시험에서 당긴다). 밀리초. */
  now?: () => number;
}

export interface FederationSession {
  /** 유효한 액세스 토큰. 없거나 곧 만료면 한 번 교환한다(동시 호출은 교환 하나를 기다린다). */
  token(): Promise<string>;
  /** 다음 `token()` 이 다시 교환하게 한다. */
  invalidate(): void;
}

function looksLikeJwt(t: unknown): t is string {
  return typeof t === 'string' && t.split('.').length === 3 && t.split('.').every((p) => p.length > 0);
}

/** 수명(초)에서 다시 교환할 때까지의 초: 만료 120초 앞, 수명이 240초 미만이면 절반. */
export function refreshAfterSec(expiresIn: unknown): number {
  const life = typeof expiresIn === 'number' && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_LIFETIME_SEC;
  return life < SHORT_LIFETIME_SEC ? life / 2 : life - REFRESH_MARGIN_SEC;
}

export function createFederationSession(config: FederationConfig, deps: FederationDeps = {}): FederationSession {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const now = deps.now ?? Date.now;
  const exchangeUrl = `${(config.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, '')}/v1/oauth/token`;

  let cached: { token: string; refreshAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function readJson(res: Response): Promise<Record<string, unknown> | null> {
    try {
      const v: unknown = await res.json();
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  async function post(stage: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { method: 'POST', ...init });
    } catch (e) {
      throw new FederationError(`${stage} 연결 실패(${e instanceof Error ? e.name : 'error'})`);
    }
  }

  async function fetchIdentityJwt(): Promise<string> {
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: config.clientId,
      client_secret: config.clientSecret,
      resource: config.resource || FEDERATION_RESOURCE,
    });
    if (config.scope) form.set('scope', config.scope);
    const res = await post('신원 발급자', config.identityTokenUrl, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (res.status !== 200) throw new FederationError(`신원 발급자 거부(HTTP ${res.status})`);
    const body = await readJson(res);
    if (!looksLikeJwt(body?.access_token)) throw new FederationError('신원 발급자 응답이 JWT 가 아니다');
    return body.access_token as string;
  }

  async function exchange(): Promise<string> {
    const assertion = await fetchIdentityJwt(); // 교환마다 새 JWT
    const payload: Record<string, string> = {
      grant_type: GRANT_TYPE_JWT_BEARER,
      assertion,
      federation_rule_id: config.ruleId,
      organization_id: config.organizationId,
    };
    if (config.serviceAccountId) payload.service_account_id = config.serviceAccountId;
    if (config.workspaceId) payload.workspace_id = config.workspaceId;
    const res = await post('토큰 교환', exchangeUrl, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await readJson(res);
    if (res.status !== 200) {
      const kind = (body?.error as { type?: unknown } | undefined)?.type;
      const shown = typeof kind === 'string' && /^[a-z_]{1,64}$/.test(kind) ? ` ${kind}` : '';
      throw new FederationError(`토큰 교환 거부(HTTP ${res.status}${shown})`);
    }
    const token = body?.access_token;
    if (typeof token !== 'string' || token.length === 0) throw new FederationError('토큰 교환 응답에 access_token 이 없다');
    const type = body?.token_type;
    if (typeof type === 'string' && type.toLowerCase() !== 'bearer') throw new FederationError('토큰 교환 응답의 token_type 이 Bearer 가 아니다');
    cached = { token, refreshAt: now() + refreshAfterSec(body?.expires_in) * 1000 };
    return token;
  }

  return {
    token() {
      if (cached && now() < cached.refreshAt) return Promise.resolve(cached.token);
      inflight ??= exchange().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate() {
      cached = null;
    },
  };
}

/**
 * Anthropic API 로 나가는 fetch 를 감싼다: 매 요청에 캐시된 액세스 토큰을 Bearer 로 싣고,
 * 401 이면 캐시를 버려 새로 교환한 토큰으로 한 번만 다시 보낸다(401 은 처리 전 거부라 재전송이 안전하다).
 */
export function federatedFetch(session: FederationSession, base: typeof globalThis.fetch = globalThis.fetch): typeof globalThis.fetch {
  const withToken = async (input: RequestInfo | URL, init: RequestInit | undefined, token: string) => {
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    headers.delete('x-api-key');
    headers.set('authorization', `Bearer ${token}`);
    return base(input, { ...init, headers });
  };
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const first = await withToken(input, init, await session.token());
    if (first.status !== 401) return first;
    await first.body?.cancel();
    session.invalidate();
    return withToken(input, init, await session.token());
  }) as typeof globalThis.fetch;
}
