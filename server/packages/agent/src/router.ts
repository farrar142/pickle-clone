import { createAnthropic } from '@ai-sdk/anthropic';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { LlmNotConfiguredError, type LlmConfig } from './config.js';
import { createFederationSession, federatedFetch } from './federation.js';
import { modelCallMiddleware, recordingFetch, type ModelCallLimits } from './modelCall.js';

export type ModelRole = 'main' | 'light';

/** 역할(주 에이전트·가벼운 일)로 모델을 고르는 자리. 공급자가 늘어도 부르는 쪽은 이것만 본다. */
export interface ModelRouter {
  model(role: ModelRole): LanguageModel;
}

export interface RouterDeps {
  /** 시험에서 네트워크 대신 끼운다. */
  fetch?: typeof globalThis.fetch;
  /** 액세스 토큰 만료 계산 시각(시험에서 당긴다). */
  now?: () => number;
  /** 모델 호출의 무응답 한도·시도 횟수(시험에서 줄인다). */
  limits?: Partial<Record<ModelRole, ModelCallLimits>>;
  /** 모델 호출 기록 한 줄. */
  log?: (line: string) => void;
}

export function createModelRouter(config: LlmConfig, deps: RouterDeps = {}): ModelRouter {
  const { auth } = config;
  if (auth.kind === 'none') {
    return {
      model: () => {
        throw new LlmNotConfiguredError(auth.reason);
      },
    };
  }
  const baseFetch = deps.fetch ?? globalThis.fetch;
  const apiFetch = recordingFetch(baseFetch);
  const common = config.baseUrl ? { baseURL: config.baseUrl } : {};
  const provider =
    auth.kind === 'api_key'
      ? createAnthropic({ ...common, fetch: apiFetch, apiKey: auth.apiKey })
      : // 교환·캐시·401 재교환은 fetch 감싸개가 맡는다. 교환 요청에는 이 감싸개를 거치지 않는다.
        createAnthropic({
          ...common,
          authToken: 'federated',
          fetch: federatedFetch(createFederationSession(auth.federation, { fetch: baseFetch, ...(deps.now ? { now: deps.now } : {}) }), apiFetch),
        });
  return {
    model: (role) => {
      const limits = deps.limits?.[role];
      return wrapLanguageModel({ model: provider(config.models[role]), middleware: modelCallMiddleware({ role, ...(limits ? { limits } : {}), ...(deps.log ? { log: deps.log } : {}) }) });
    },
  };
}
