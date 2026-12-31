import { type FederationConfig } from './federation.js';

/**
 * Anthropic 인증 방식. 같은 인터페이스(`ModelRouter`) 뒤에서 설정만 바꿔 고른다.
 * - `federation`: 발급자 JWT 를 Anthropic 액세스 토큰으로 교환해 `Authorization: Bearer`(워크로드 신원 연동).
 * - `api_key`: `x-api-key` 헤더.
 * - `none`: 자격이 없다. 모델을 쓰려 하면 `LlmNotConfiguredError`.
 */
export type AuthConfig =
  | { kind: 'federation'; federation: FederationConfig }
  | { kind: 'api_key'; apiKey: string }
  | { kind: 'none'; reason: string };

export interface LlmConfig {
  auth: AuthConfig;
  models: { main: string; light: string };
  /** 프록시·시험용 접두사. 비우면 공식 주소. */
  baseUrl?: string;
}

export const DEFAULT_MODEL_MAIN = 'claude-sonnet-5-5';
export const DEFAULT_MODEL_LIGHT = 'claude-haiku-5-5';

/** 페더레이션을 쓰겠다는 표시가 되는 칸. 로그인 때문에 늘 차 있는 `PICKLE_AUTH_ISSUER` 는 여기에 넣지 않는다(넣으면 API 키만 둔 배포가 늘 「덜 채워짐」이 된다). */
const FEDERATION_KEYS = ['AI_IDENTITY_CLIENT_ID', 'AI_IDENTITY_CLIENT_SECRET', 'AI_FEDERATION_RULE_ID', 'AI_ORGANIZATION_ID'] as const;

/**
 * 환경 변수에서 읽는다. 페더레이션 칸이 있으면 페더레이션, 없으면 `ANTHROPIC_API_KEY`.
 * 자격이 비어도 던지지 않는다(worker 는 키 없이도 떠야 한다) — 쓸 때 알린다.
 */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const set = (k: string) => (env[k] ?? '').trim();
  const present = FEDERATION_KEYS.filter((k) => set(k));
  let auth: AuthConfig;
  if (present.length > 0 && present.length < FEDERATION_KEYS.length) {
    const missing = FEDERATION_KEYS.filter((k) => !set(k)).join(', ');
    auth = { kind: 'none', reason: `페더레이션 설정이 덜 채워졌다: ${missing}` };
  } else if (present.length === FEDERATION_KEYS.length && !set('AI_IDENTITY_TOKEN_URL') && !set('PICKLE_AUTH_ISSUER')) {
    auth = { kind: 'none', reason: '페더레이션에는 AI_IDENTITY_TOKEN_URL 또는 PICKLE_AUTH_ISSUER 가 필요하다' };
  } else if (present.length === FEDERATION_KEYS.length) {
    auth = {
      kind: 'federation',
      federation: {
        identityTokenUrl: set('AI_IDENTITY_TOKEN_URL') || `${set('PICKLE_AUTH_ISSUER').replace(/\/+$/, '')}/token`,
        clientId: set('AI_IDENTITY_CLIENT_ID'),
        clientSecret: set('AI_IDENTITY_CLIENT_SECRET'),
        scope: set('AI_IDENTITY_SCOPE') || 'inference',
        ...(set('AI_IDENTITY_RESOURCE') ? { resource: set('AI_IDENTITY_RESOURCE') } : {}),
        ruleId: set('AI_FEDERATION_RULE_ID'),
        organizationId: set('AI_ORGANIZATION_ID'),
        ...(set('AI_SERVICE_ACCOUNT_ID') ? { serviceAccountId: set('AI_SERVICE_ACCOUNT_ID') } : {}),
        ...(set('AI_WORKSPACE_ID') ? { workspaceId: set('AI_WORKSPACE_ID') } : {}),
      },
    };
  } else {
    auth = set('ANTHROPIC_API_KEY') ? { kind: 'api_key', apiKey: set('ANTHROPIC_API_KEY') } : { kind: 'none', reason: 'ANTHROPIC_API_KEY 도 페더레이션 설정도 비어 있다' };
  }
  return {
    auth,
    models: { main: env.MODEL_MAIN || DEFAULT_MODEL_MAIN, light: env.MODEL_LIGHT || DEFAULT_MODEL_LIGHT },
    ...(env.ANTHROPIC_BASE_URL?.trim() ? { baseUrl: env.ANTHROPIC_BASE_URL.trim() } : {}),
  };
}

/** 유료 Anthropic API 를 쓰는 배포인가. 연습용 가짜 모델(`DEV_LLM_ALLOW=1`)은 아니다. */
export const hasPaidAnthropic = (env: NodeJS.ProcessEnv): boolean => env.DEV_LLM_ALLOW !== '1' && loadLlmConfig(env).auth.kind !== 'none';

export type LlmBaseUrlCheck = { ok: true; line: string | null } | { ok: false; reason: string };

/**
 * 기동 때 `ANTHROPIC_BASE_URL` 을 본다. 운영 꼴(`NODE_ENV=production`)에서 `https` 가 아닌 주소(가짜 모델 서버)는
 * `DEV_LLM_ALLOW=1` 이 있어야 쓴다. `line` 은 로그에 남길 한 줄(주소의 자격·쿼리는 뺀다).
 */
export function checkLlmBaseUrl(env: NodeJS.ProcessEnv = process.env): LlmBaseUrlCheck {
  const base = loadLlmConfig(env).baseUrl;
  if (!base) return { ok: true, line: null };
  const url = URL.canParse(base) ? new URL(base) : null;
  const fake = env.DEV_LLM_ALLOW === '1';
  if (env.NODE_ENV === 'production' && !fake && url?.protocol !== 'https:') {
    return { ok: false, reason: 'ANTHROPIC_BASE_URL 이 https 가 아니다. 가짜 모델 서버를 쓰는 개발·스테이징만 DEV_LLM_ALLOW=1 을 둔다' };
  }
  const shown = url ? `${url.origin}${url.pathname}` : '(주소 꼴이 아니다)';
  return { ok: true, line: fake ? `가짜 모델 서버를 쓴다: ${shown}` : `모델 주소: ${shown}` };
}

/** 자격이 없어 모델을 만들 수 없다. 앱에는 `NOT_CONFIGURED_TEXT` 를 보인다. */
export class LlmNotConfiguredError extends Error {}

/** 자격이 없을 때 채팅에 나가는 말풍선. */
export const NOT_CONFIGURED_TEXT = '지금은 피클의 두뇌가 아직 연결되지 않았어요. 관리자에게 알려 주세요.';
/** 이 말풍선들은 모델 이력에 넣지 않는다(`body.system`). */
export const SYSTEM_BODY_FLAG = 'system';
/** 다시 해도 안 되는 모델 API 오류. */
export const TURN_UNAVAILABLE_TEXT = '지금은 답할 수 없어요. 고쳐질 때까지 답을 드리기 어려워요.';

/** 모델 호출이 실패했을 때 채팅에 나가는 말풍선. */
export const TURN_FAILED_TEXT = '답을 만드는 중에 문제가 생겼어요. 잠시 뒤에 다시 말씀해 주세요.';
/** 모델 응답이 끝내 오지 않은 대화 차례. 작업을 넘기기 전이라 아무 동작도 하지 않았다. */
export const TURN_NO_RESPONSE_TEXT = 'AI 응답이 오지 않아 시작하지 못했어요. 주문이나 전송은 하지 않았어요. 잠시 뒤에 다시 말씀해 주세요.';

export interface LlmConfigCheck {
  /** 모델을 부를 수 있는 설정인가. */
  ok: boolean;
  mode: 'federation' | 'api_key' | 'none';
  /** 채워야 하는데 빈 키 이름(값은 담지 않는다). */
  missing: string[];
  /** 비어 있어 기본값으로 대신하는 키 → 기본값. */
  defaulted: Record<string, string>;
  /** 한 줄 설명(키 이름만, 값 없음). */
  reason?: string;
}

/** 기동 때·`/healthz?deep=1` 용 설정 검사. 비밀 값은 읽기만 하고 내보내지 않는다. */
export function checkLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfigCheck {
  const set = (k: string) => (env[k] ?? '').trim();
  const cfg = loadLlmConfig(env);
  const defaulted: Record<string, string> = {};
  if (cfg.auth.kind === 'federation') {
    if (!set('AI_IDENTITY_SCOPE')) defaulted.AI_IDENTITY_SCOPE = 'inference';
    // 비면 발급자 JWT 의 대상은 운영과 같은 https://api.anthropic.com (명세 §환경 변수 기본값).
    if (!set('AI_IDENTITY_RESOURCE')) defaulted.AI_IDENTITY_RESOURCE = 'https://api.anthropic.com';
    if (!set('ANTHROPIC_BASE_URL')) defaulted.ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
    return { ok: true, mode: 'federation', missing: [], defaulted };
  }
  if (cfg.auth.kind === 'api_key') return { ok: true, mode: 'api_key', missing: [], defaulted };
  const fedMissing = FEDERATION_KEYS.filter((k) => !set(k));
  const partial = fedMissing.length < FEDERATION_KEYS.length;
  const missing = partial ? [...fedMissing, ...(set('PICKLE_AUTH_ISSUER') || set('AI_IDENTITY_TOKEN_URL') ? [] : ['AI_IDENTITY_TOKEN_URL|PICKLE_AUTH_ISSUER'])] : ['ANTHROPIC_API_KEY', ...FEDERATION_KEYS];
  return { ok: false, mode: 'none', missing, defaulted, reason: cfg.auth.reason };
}
