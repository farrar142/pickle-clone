import type { wrapLanguageModel, LanguageModelMiddleware } from 'ai';
import { bridgeProvider, stagingBridgeProvider, type StagingModelChoices } from './bridge.js';
import { geminiProvider } from './gemini.js';
import { localProvider } from './ollama.js';
import type { ModelCallLimits } from './modelCall.js';
import type { ModelRole } from './router.js';

/** 지금 길. 목록에 없는 사용자와, 공급자를 적어 두지 않은 작업이 쓴다. */
export const DEFAULT_PROVIDER = 'anthropic';

/** 사용자를 골라 맡는 공급자 하나(어댑터). 기본 공급자(Anthropic)는 `ModelRouter` 가 직접 만든다. */
export interface ModelProvider {
  name: string;
  /** 이 사용자를 맡는가. */
  serves(userId: string): boolean;
  /** 이름을 적어 둔 작업이라도 `serves` 인 사용자만 쓴다(다른 계정의 요청을 보내면 안 되는 공급자). */
  onlyServed?: boolean;
  /** 감싸지 않은 모델. 무응답 한도·재시도·기록은 라우터가 붙인다. 응답 기록은 `recordingFetch` 를 쓴다. */
  model(role: ModelRole, userId?: string): Parameters<typeof wrapLanguageModel>[0]['model'];
  /** 첫 응답이 늦은 공급자만 둔다. 비우면 `MODEL_CALL_LIMITS`. */
  limits?: Partial<Record<ModelRole, ModelCallLimits>>;
  /** 무응답 한도·재시도 바깥에 두는 감싸개(동시 처리 줄). */
  around?(role: ModelRole): LanguageModelMiddleware;
  /** 응답이 느린 공급자만 둔다. */
  patience?: Patience;
  /** 이 오류가 하루 한도라면 풀리는 시각(ms). 아니면 null. */
  exhaustedUntil?(error: unknown, now: number): number | null;
  /** 도구 결과의 그림을 본다(명세 10 §10). 비우면 안 보는 것으로 친다. */
  images?: boolean;
  /** 다른 공급자의 하루 한도 넘침을 받는다. */
  takesOverflow?: boolean;
}

/** 부르는 쪽이 기다려 주는 시간: 대화 차례 전체와 작업의 모델 한 단계. */
export interface Patience {
  turnMs: number;
  stallMs: number;
}

/** 환경 변수에서 공급자를 만든다. 설정이 비면 null(꺼짐). */
export type ProviderFactory = (env: NodeJS.ProcessEnv, deps: ProviderDeps) => ModelProvider | null;

export interface ProviderDeps {
  /** 시험에서 네트워크 대신 끼운다. */
  fetch?: typeof globalThis.fetch;
  /** 스테이징에서만 준다: 계정이 스스로 고른 「진짜 모델」. 있으면 다리는 이 선택만 따른다. */
  staging?: StagingModelChoices | null;
}

/** 앞선 것이 먼저다: 한 사용자가 두 목록에 있으면 위의 공급자를 쓴다. */
const PROVIDERS: Readonly<Record<string, ProviderFactory>> = {
  bridge: (env, deps) => (deps.staging ? stagingBridgeProvider(env, deps.staging, deps) : bridgeProvider(env, deps)),
  gemini: (env, deps) => geminiProvider(env, deps),
  local: (env, deps) => localProvider(env, deps),
};

export interface LoadedProviders {
  providers: ModelProvider[];
  /** 기동 로그 한 줄(이름과 켜짐·꺼짐만). */
  line: string;
}

export function loadModelProviders(env: NodeJS.ProcessEnv = process.env, deps: ProviderDeps = {}): LoadedProviders {
  const made = Object.entries(PROVIDERS).map(([name, make]) => [name, make(env, deps)] as const);
  return {
    providers: made.flatMap(([, p]) => (p ? [p] : [])),
    line: ['모델 공급자:', ...made.map(([name, p]) => `${name}=${p ? '켜짐' : '꺼짐'}`)].join(' '),
  };
}

/** 쉼표로 나눈 사용자 id 목록(`*` 는 모두). 비면 null. */
export function userList(raw: string | undefined): ((userId: string) => boolean) | null {
  const ids = new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  if (ids.size === 0) return null;
  return (userId) => ids.has('*') || ids.has(userId);
}
