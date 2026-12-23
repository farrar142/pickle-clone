import type { wrapLanguageModel } from 'ai';
import { bridgeProvider } from './bridge.js';
import { geminiProvider } from './gemini.js';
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
  model(role: ModelRole): Parameters<typeof wrapLanguageModel>[0]['model'];
  /** 첫 응답이 늦은 공급자만 둔다. 비우면 `MODEL_CALL_LIMITS`. */
  limits?: Partial<Record<ModelRole, ModelCallLimits>>;
}

/** 환경 변수에서 공급자를 만든다. 설정이 비면 null(꺼짐). */
export type ProviderFactory = (env: NodeJS.ProcessEnv, deps: { fetch?: typeof globalThis.fetch }) => ModelProvider | null;

/** 앞선 것이 먼저다: 한 사용자가 두 목록에 있으면 위의 공급자를 쓴다. */
const PROVIDERS: Readonly<Record<string, ProviderFactory>> = {
  bridge: bridgeProvider,
  gemini: (env, deps) => geminiProvider(env, deps),
};

export interface LoadedProviders {
  providers: ModelProvider[];
  /** 기동 로그 한 줄(이름과 켜짐·꺼짐만). */
  line: string;
}

export function loadModelProviders(env: NodeJS.ProcessEnv = process.env, deps: { fetch?: typeof globalThis.fetch } = {}): LoadedProviders {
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
