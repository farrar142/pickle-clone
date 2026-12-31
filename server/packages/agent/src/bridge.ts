import { createAnthropic } from '@ai-sdk/anthropic';
import { DEFAULT_MODEL_LIGHT, DEFAULT_MODEL_MAIN, LlmNotConfiguredError } from './config.js';
import { recordingFetch } from './modelCall.js';
import type { ModelProvider, ProviderFactory } from './providers.js';

/** 다리는 프로세스를 띄우고 지난 대화를 다시 싣느라 첫 글자가 늦다. */
const LIMITS: NonNullable<ModelProvider['limits']> = {
  main: { firstChunkMs: 30_000, idleMs: 30_000, attempts: 2 },
  light: { firstChunkMs: 15_000, idleMs: 15_000, attempts: 2 },
};

/**
 * 서버의 모든 호출을 `claude-bridge`(구독)로 보낸다(임시). 주소와 토큰이 있으면 켜진다.
 * 구독 주인만 쓰는 서버에서 켠다(docs/model-bridge.md).
 */
export const bridgeProvider: ProviderFactory = (env, deps) => {
  const url = (env.MODEL_BRIDGE_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.MODEL_BRIDGE_TOKEN ?? '').trim();
  if (!url || !token) return null;
  const anthropic = createAnthropic({ baseURL: `${url}/v1`, apiKey: token, fetch: recordingFetch(deps.fetch ?? globalThis.fetch) });
  const models = { main: (env.MODEL_MAIN ?? '').trim() || DEFAULT_MODEL_MAIN, light: (env.MODEL_LIGHT ?? '').trim() || DEFAULT_MODEL_LIGHT };
  return { name: 'bridge', onlyServed: true, images: true, documents: true, serves: () => true, model: (role) => anthropic(models[role]), limits: LIMITS };
};

export interface StagingModelChoices {
  /** 이 계정이 지금 켜 둔 진짜 모델. 껐거나 시간이 지났으면 undefined. */
  choice(userId: string): 'haiku' | 'sonnet' | undefined;
  /** 다리를 한 번 부르기 전에 센다. 하루 한도를 넘었으면 false. */
  countCall(): Promise<boolean>;
}

const STAGING_MODELS = { haiku: DEFAULT_MODEL_LIGHT, sonnet: DEFAULT_MODEL_MAIN } as const;

/**
 * 스테이징의 리뷰용: 진짜 모델을 켠 계정만 다리로 보낸다. 이름이 `bridge` 라서 대화·작업·읽는 호출이 운영의 다리와 같은 길이다.
 * 다리 설정이 비어도 켠 계정은 계속 맡는다 — 가짜 모델로 넘어가지 않고 실패한다.
 */
export function stagingBridgeProvider(env: NodeJS.ProcessEnv, choices: StagingModelChoices, deps: { fetch?: typeof globalThis.fetch } = {}): ModelProvider {
  const url = (env.MODEL_BRIDGE_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.MODEL_BRIDGE_TOKEN ?? '').trim();
  const send = deps.fetch ?? globalThis.fetch;
  const capped: typeof globalThis.fetch = async (input, init) =>
    (await choices.countCall())
      ? send(input, init)
      : Response.json({ type: 'error', error: { type: 'permission_error', message: '스테이징 진짜 모델의 하루 부름 한도를 넘었다' } }, { status: 403 });
  const anthropic = createAnthropic({ baseURL: `${url}/v1`, apiKey: token, fetch: recordingFetch(capped) });
  return {
    name: 'bridge',
    onlyServed: true,
    images: true,
    documents: true,
    serves: (userId) => choices.choice(userId) !== undefined,
    model: (_role, userId) => {
      const choice = userId === undefined ? undefined : choices.choice(userId);
      if (!url || !token || !choice) throw new LlmNotConfiguredError('스테이징의 모델 다리를 쓸 수 없다');
      return anthropic(STAGING_MODELS[choice]);
    },
    limits: LIMITS,
  };
}
