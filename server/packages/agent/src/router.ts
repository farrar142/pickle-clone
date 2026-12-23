import { createAnthropic } from '@ai-sdk/anthropic';
import { wrapLanguageModel, type LanguageModel } from 'ai';
import { LlmNotConfiguredError, type LlmConfig } from './config.js';
import { createFederationSession, federatedFetch } from './federation.js';
import { modelCallMiddleware, recordingFetch, type ModelCallLimits } from './modelCall.js';
import { DEFAULT_PROVIDER, type ModelProvider } from './providers.js';

export type ModelRole = 'main' | 'light';

/** 역할(주 에이전트·가벼운 일)로 모델을 고르는 자리. 공급자가 늘어도 부르는 쪽은 이것만 본다. */
export interface ModelRouter {
  model(role: ModelRole): LanguageModel;
  /** 이 사용자를 맡는 공급자의 이름. */
  providerFor?(userId: string): string;
  /** 그 공급자만 쓰는 라우터. 꺼진 공급자면 모델을 쓸 때 `LlmNotConfiguredError`(다른 공급자로 새지 않는다). */
  use?(provider: string, userId?: string): ModelRouter;
}

/**
 * 부르는 쪽이 사용자를 넘기는 자리. 열려 있는 작업은 시작할 때의 공급자 이름을 [provider] 로 준다.
 * 돌려준 이름을 적어 두고, 돌려준 라우터만 쓴다.
 */
export function pickRouter(router: ModelRouter, userId: string, provider?: string): { provider: string; router: ModelRouter } {
  const name = provider ?? router.providerFor?.(userId) ?? DEFAULT_PROVIDER;
  return { provider: name, router: router.use?.(name, userId) ?? router };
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
  /** 사용자를 골라 맡는 공급자(`loadModelProviders`). 앞선 것이 먼저다. */
  providers?: ModelProvider[];
}

export function createModelRouter(config: LlmConfig, deps: RouterDeps = {}): ModelRouter {
  const providers = deps.providers ?? [];
  const wrap = (model: Parameters<typeof wrapLanguageModel>[0]['model'], role: ModelRole, own?: ModelCallLimits): LanguageModel => {
    const limits = deps.limits?.[role] ?? own;
    return wrapLanguageModel({ model, middleware: modelCallMiddleware({ role, ...(limits ? { limits } : {}), ...(deps.log ? { log: deps.log } : {}) }) });
  };
  const anthropic = anthropicModels(config, deps);
  const only = (name: string, userId?: string): ModelRouter => ({
    model: (role) => {
      if (name === DEFAULT_PROVIDER) return wrap(anthropic(role), role);
      const p = providers.find((x) => x.name === name);
      if (!p) throw new LlmNotConfiguredError(`공급자 ${name} 가 꺼져 있다`);
      if (p.onlyServed && (userId === undefined || !p.serves(userId))) throw new LlmNotConfiguredError(`공급자 ${name} 는 이 사용자를 맡지 않는다`);
      return wrap(p.model(role), role, p.limits?.[role]);
    },
  });
  return {
    ...only(DEFAULT_PROVIDER),
    providerFor: (userId) => providers.find((p) => p.serves(userId))?.name ?? DEFAULT_PROVIDER,
    use: only,
  };
}

function anthropicModels(config: LlmConfig, deps: RouterDeps): (role: ModelRole) => Parameters<typeof wrapLanguageModel>[0]['model'] {
  const { auth } = config;
  if (auth.kind === 'none') {
    return () => {
      throw new LlmNotConfiguredError(auth.reason);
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
  return (role) => provider(config.models[role]);
}
