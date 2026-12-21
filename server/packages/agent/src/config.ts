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
  } else if (present.length === FEDERATION_KEYS.length && !set('PICKLE_AUTH_ISSUER')) {
    auth = { kind: 'none', reason: '페더레이션에는 PICKLE_AUTH_ISSUER 도 필요하다' };
  } else if (present.length === FEDERATION_KEYS.length) {
    auth = {
      kind: 'federation',
      federation: {
        identityTokenUrl: `${set('PICKLE_AUTH_ISSUER').replace(/\/+$/, '')}/token`,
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

/** 자격이 없어 모델을 만들 수 없다. 앱에는 `NOT_CONFIGURED_TEXT` 를 보인다. */
export class LlmNotConfiguredError extends Error {}

/** 자격이 없을 때 채팅에 나가는 말풍선. */
export const NOT_CONFIGURED_TEXT = '지금은 피클의 두뇌가 아직 연결되지 않았어요. 관리자에게 알려 주세요.';
/** 이 말풍선들은 모델 이력에 넣지 않는다(`body.system`). */
export const SYSTEM_BODY_FLAG = 'system';
/** 모델 호출이 실패했을 때 채팅에 나가는 말풍선. */
export const TURN_FAILED_TEXT = '답을 만드는 중에 문제가 생겼어요. 잠시 뒤에 다시 말씀해 주세요.';
