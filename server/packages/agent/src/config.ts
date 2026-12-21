/**
 * Anthropic 인증 방식. 같은 인터페이스(`ModelRouter`) 뒤에서 설정만 바꿔 고른다.
 * - `api_key`: `x-api-key` 헤더.
 * - `workload_identity`: 워크로드 신원 연동이 파일로 내려 주는 짧은 수명의 토큰을 요청마다 읽어 `Authorization: Bearer` 로 보낸다.
 * - `none`: 자격이 없다(키 미설정). 모델을 쓰려 하면 `LlmNotConfiguredError`.
 */
export type AuthConfig =
  | { kind: 'api_key'; apiKey: string }
  | { kind: 'workload_identity'; tokenFile: string }
  | { kind: 'none'; reason: string };

export interface LlmConfig {
  auth: AuthConfig;
  models: { main: string; light: string };
  /** 프록시·시험용 접두사. 비우면 공식 주소. */
  baseUrl?: string;
}

export const DEFAULT_MODEL_MAIN = 'claude-sonnet-5-5';
export const DEFAULT_MODEL_LIGHT = 'claude-haiku-5-5';

/** 환경 변수에서 읽는다. 자격이 비어도 던지지 않는다(worker 는 키 없이도 떠야 한다) — 쓸 때 알린다. */
export function loadLlmConfig(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const mode = (env.ANTHROPIC_AUTH || 'api_key').trim();
  let auth: AuthConfig;
  if (mode === 'api_key') {
    auth = env.ANTHROPIC_API_KEY ? { kind: 'api_key', apiKey: env.ANTHROPIC_API_KEY } : { kind: 'none', reason: 'ANTHROPIC_API_KEY 가 비어 있다' };
  } else if (mode === 'workload_identity') {
    auth = env.ANTHROPIC_AUTH_TOKEN_FILE
      ? { kind: 'workload_identity', tokenFile: env.ANTHROPIC_AUTH_TOKEN_FILE }
      : { kind: 'none', reason: 'ANTHROPIC_AUTH_TOKEN_FILE 이 비어 있다' };
  } else {
    throw new Error(`ANTHROPIC_AUTH 는 api_key 또는 workload_identity 여야 한다: ${mode}`);
  }
  return {
    auth,
    models: { main: env.MODEL_MAIN || DEFAULT_MODEL_MAIN, light: env.MODEL_LIGHT || DEFAULT_MODEL_LIGHT },
  };
}

/** 자격이 없어 모델을 만들 수 없다. 앱에는 `NOT_CONFIGURED_TEXT` 를 보인다. */
export class LlmNotConfiguredError extends Error {}

/** 자격이 없을 때 채팅에 나가는 말풍선. */
export const NOT_CONFIGURED_TEXT = '지금은 피클의 두뇌가 아직 연결되지 않았어요. 관리자에게 알려 주세요.';
/** 모델 호출이 실패했을 때 채팅에 나가는 말풍선. */
export const TURN_FAILED_TEXT = '답을 만드는 중에 문제가 생겼어요. 잠시 뒤에 다시 말씀해 주세요.';
