import { readFile } from 'node:fs/promises';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { LanguageModel } from 'ai';
import { LlmNotConfiguredError, type LlmConfig } from './config.js';

export type ModelRole = 'main' | 'light';

/** 역할(주 에이전트·가벼운 일)로 모델을 고르는 자리. 공급자가 늘어도 부르는 쪽은 이것만 본다. */
export interface ModelRouter {
  model(role: ModelRole): LanguageModel;
}

export interface RouterDeps {
  /** 시험에서 네트워크 대신 끼운다. */
  fetch?: typeof globalThis.fetch;
  /** 토큰 파일 읽기(시험에서 바꿈). */
  readToken?: (file: string) => Promise<string>;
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
  const readToken = deps.readToken ?? ((file: string) => readFile(file, 'utf8'));
  const common = { ...(config.baseUrl ? { baseURL: config.baseUrl } : {}), ...(deps.fetch ? { fetch: deps.fetch } : {}) };
  const provider =
    auth.kind === 'api_key'
      ? createAnthropic({ ...common, apiKey: auth.apiKey })
      : // 짧은 수명 토큰은 요청마다 다시 읽는다(회전돼도 따라간다).
        createAnthropic({ ...common, authToken: async () => (await readToken(auth.tokenFile)).trim() });
  return { model: (role) => provider(config.models[role]) };
}
