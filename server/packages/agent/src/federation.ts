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
  /** 신원 발급자 token endpoint. `AI_IDENTITY_TOKEN_URL`, 비면 `<PICKLE_AUTH_ISSUER>/token`. */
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
export class FederationError extends Error {
  constructor(
    message: string,
    /** 실패한 단계: 신원 발급자 JWT 받기·Anthropic 교환 모두 `token_exchange`. 어느 쪽인지는 `host`·`summary` 로 가린다. */
    readonly stage: string = 'token_exchange',
    /** 상대가 돌려준 HTTP 상태(연결 실패면 없음). */
    readonly status?: number,
    /** Anthropic/발급자 오류 type·message·요청 id. 비밀은 담지 않는다. */
    readonly detail: { errorType?: string; errorMessage?: string; requestId?: string; host?: string } = {},
  ) {
    super(message);
    this.name = 'FederationError';
  }
}

/** 요청한 주소의 호스트만(경로·쿼리는 로그에 안 남긴다). */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'invalid-url';
  }
}

/** 오류 응답 본문에서 로그에 남길 type·message·요청 id 만 뽑는다(길이·문자 제한). */
export function errorDetail(body: Record<string, unknown> | null, res: Response, url?: string): { errorType?: string; errorMessage?: string; requestId?: string; host?: string } {
  const err = body?.error;
  const o = err && typeof err === 'object' ? (err as Record<string, unknown>) : null;
  const type = typeof o?.type === 'string' ? o.type : typeof err === 'string' ? err : undefined;
  const msg = typeof o?.message === 'string' ? o.message : typeof body?.error_description === 'string' ? body.error_description : undefined;
  const rid = res.headers.get('request-id') ?? res.headers.get('x-request-id') ?? (typeof body?.request_id === 'string' ? body.request_id : undefined);
  return {
    ...(url ? { host: hostOf(url) } : {}),
    ...(type && /^[\w.-]{1,64}$/.test(type) ? { errorType: type } : {}),
    ...(msg ? { errorMessage: msg.slice(0, 300) } : {}),
    ...(rid ? { requestId: rid.slice(0, 100) } : {}),
  };
}

export interface FederationDeps {
  fetch?: typeof globalThis.fetch;
  /** 발급자·교환 요청 하나의 시간 한도(ms). 없으면 연결이 늦게 실패할 때 대화 차례가 몇 분씩 붙잡혔다(리뷰 F12). */
  requestTimeoutMs?: number;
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

/** 요청 하나의 기본 시간 한도. */
export const FEDERATION_REQUEST_TIMEOUT_MS = 15_000;

/** 연결 단계 실패(응답을 못 받음)를 한 줄로: `fetch failed (ECONNRESET)` 꼴. 원인 코드가 있어야 망·DNS·시간 초과를 가린다. */
export function networkErrorText(e: unknown): string {
  if (!(e instanceof Error)) return 'error';
  const codes: string[] = [];
  let cur: unknown = e.cause;
  for (let depth = 0; cur && typeof cur === 'object' && depth < 4; depth++) {
    const c = cur as { code?: unknown; name?: unknown; cause?: unknown };
    const label = typeof c.code === 'string' ? c.code : typeof c.name === 'string' && c.name !== 'Error' ? c.name : null;
    if (label && !codes.includes(label)) codes.push(label);
    cur = c.cause;
  }
  const head = e.name === 'TimeoutError' || e.name === 'AbortError' ? `${e.name}` : e.message;
  return `${head}${codes.length > 0 ? ` (${codes.join(' ← ')})` : ''}`.slice(0, 300);
}

export function createFederationSession(config: FederationConfig, deps: FederationDeps = {}): FederationSession {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const requestTimeoutMs = deps.requestTimeoutMs ?? FEDERATION_REQUEST_TIMEOUT_MS;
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

  async function post(stage: string, stageKey: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(url, { method: 'POST', ...init, signal: AbortSignal.timeout(requestTimeoutMs) });
    } catch (e) {
      throw new FederationError(`${stage} 연결 실패(${e instanceof Error ? e.name : 'error'})`, stageKey, undefined, { host: hostOf(url), errorMessage: networkErrorText(e) });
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
    const res = await post('신원 발급자', 'token_exchange', config.identityTokenUrl, {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    const body = await readJson(res);
    if (res.status !== 200) throw new FederationError(`신원 발급자 거부(HTTP ${res.status})`, 'token_exchange', res.status, errorDetail(body, res, config.identityTokenUrl));
    if (!looksLikeJwt(body?.access_token)) throw new FederationError('신원 발급자 응답이 JWT 가 아니다', 'token_exchange', res.status, { host: hostOf(config.identityTokenUrl) });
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
    const res = await post('토큰 교환', 'token_exchange', exchangeUrl, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await readJson(res);
    if (res.status !== 200) {
      const kind = (body?.error as { type?: unknown } | undefined)?.type;
      const shown = typeof kind === 'string' && /^[a-z_]{1,64}$/.test(kind) ? ` ${kind}` : '';
      throw new FederationError(`토큰 교환 거부(HTTP ${res.status}${shown})`, 'token_exchange', res.status, errorDetail(body, res, exchangeUrl));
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
      // 연결 단계 실패(HTTP 응답 없음)는 새 JWT 로 한 번 더 교환한다. 같은 JWT 를 다시 보내지 않는다(jti 는 한 번만 쓴다).
      inflight ??= exchange()
        .catch((e: unknown) => {
          if (e instanceof FederationError && e.status === undefined && e.message.includes('연결 실패')) return exchange();
          throw e;
        })
        .finally(() => {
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
