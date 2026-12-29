import { createAnthropic } from '@ai-sdk/anthropic';
import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from 'ai';
import { LlmNotConfiguredError, type LlmConfig } from './config.js';
import { createFederationSession, federatedFetch } from './federation.js';
import { modelCallMiddleware, recordingFetch, type ModelCallLimits } from './modelCall.js';
import { promptCacheMiddleware } from './promptCache.js';
import { DEFAULT_PROVIDER, type ModelProvider, type Patience } from './providers.js';

export type ModelRole = 'main' | 'light';

export interface UseOptions {
  /** 하루 한도 넘침도 다른 공급자로 넘기지 않는다(개인 정보를 보는 호출은 부르는 쪽이 옮겨 갈 곳을 고른다). */
  noOverflow?: boolean;
}

/** 사용자의 공급자가 무엇이고 어떤 공급자가 켜져 있나(모델을 만들지 않고 알 수 있는 것). */
export function providerRouting(providers: readonly ModelProvider[]) {
  return {
    providerFor: (userId: string): string => providers.find((p) => p.serves(userId))?.name ?? DEFAULT_PROVIDER,
    has: (name: string): boolean => name === DEFAULT_PROVIDER || providers.some((p) => p.name === name),
    seesImages: (name: string): boolean => name === DEFAULT_PROVIDER || providers.find((p) => p.name === name)?.images === true,
    seesDocuments: (name: string): boolean => name === DEFAULT_PROVIDER || providers.find((p) => p.name === name)?.documents === true,
  };
}

/** 역할(주 에이전트·가벼운 일)로 모델을 고르는 자리. 공급자가 늘어도 부르는 쪽은 이것만 본다. */
export interface ModelRouter {
  model(role: ModelRole): LanguageModel;
  /** 이 사용자를 맡는 공급자의 이름. */
  providerFor?(userId: string): string;
  /** 그 공급자만 쓰는 라우터. 꺼진 공급자면 모델을 쓸 때 `LlmNotConfiguredError`(다른 공급자로 새지 않는다). */
  use?(provider: string, userId?: string, o?: UseOptions): ModelRouter;
  /** 그 이름의 공급자가 켜져 있다. */
  has?(provider: string): boolean;
  /** 그 공급자의 모델이 도구 결과의 그림을 본다. 없으면 본다. */
  seesImages?(provider: string): boolean;
  /** 그 공급자의 모델이 PDF 원본을 받는다. 없으면 받는다. */
  seesDocuments?(provider: string): boolean;
  /** 느린 공급자(또는 그리로 넘칠 수 있는 공급자)일 때만 있다. */
  patience?: Patience;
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
  /** 액세스 토큰 만료·한도 해제 계산 시각(시험에서 당긴다). */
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
  const wrap = (model: Parameters<typeof wrapLanguageModel>[0]['model'], role: ModelRole, own?: ModelCallLimits, around?: LanguageModelMiddleware) => {
    const limits = deps.limits?.[role] ?? own;
    const calls = modelCallMiddleware({ role, ...(limits ? { limits } : {}), ...(deps.log ? { log: deps.log } : {}) });
    return wrapLanguageModel({ model, middleware: around ? [around, calls] : calls });
  };
  const anthropic = anthropicModels(config, deps);
  const from = (p: ModelProvider, role: ModelRole, userId?: string) => wrap(p.model(role, userId), role, p.limits?.[role], p.around?.(role));
  const spare = providers.find((p) => p.takesOverflow);
  const now = deps.now ?? Date.now;
  /** 하루 한도를 넘은 모델과 풀리는 시각. */
  const exhausted = new Map<string, number>();
  /** [p] 의 하루 한도 429 만 [spare] 로 넘긴다. 다른 실패는 그대로 던진다. */
  const overflowing = (p: ModelProvider, to: ModelProvider, role: ModelRole, userId?: string): LanguageModel => {
    const own = from(p, role, userId);
    const other = from(to, role, userId);
    const key = `${p.name}:${own.modelId}`;
    const overflow = async <T>(first: () => PromiseLike<T>, spill: () => PromiseLike<T>): Promise<T> => {
      if ((exhausted.get(key) ?? 0) > now()) return spill();
      try {
        return await first();
      } catch (e) {
        const until = p.exhaustedUntil!(e, now());
        if (until === null) throw e;
        exhausted.set(key, until);
        (deps.log ?? console.log)(JSON.stringify({ level: 'info', event: 'model_overflow', role, from: p.name, to: to.name, until: new Date(until).toISOString() }));
        return spill();
      }
    };
    return wrapLanguageModel({
      model: own,
      middleware: {
        specificationVersion: 'v4',
        wrapGenerate: ({ doGenerate, params }) => overflow(doGenerate, () => other.doGenerate(params)),
        wrapStream: ({ doStream, params }) => overflow(doStream, () => other.doStream(params)),
      },
    });
  };
  const only = (name: string, userId?: string, o: UseOptions = {}): ModelRouter => {
    const p = providers.find((x) => x.name === name);
    const to = !o.noOverflow && p?.exhaustedUntil && spare !== p ? spare : undefined;
    const patience = p?.patience ?? to?.patience;
    return {
      model: (role) => {
        if (name === DEFAULT_PROVIDER) return wrap(anthropic(role), role, undefined, promptCacheMiddleware);
        if (!p) throw new LlmNotConfiguredError(`공급자 ${name} 가 꺼져 있다`);
        if (p.onlyServed && (userId === undefined || !p.serves(userId))) throw new LlmNotConfiguredError(`공급자 ${name} 는 이 사용자를 맡지 않는다`);
        return to ? overflowing(p, to, role, userId) : from(p, role, userId);
      },
      ...(patience ? { patience } : {}),
    };
  };
  return {
    ...only(DEFAULT_PROVIDER),
    ...providerRouting(providers),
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
