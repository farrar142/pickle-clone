import { createAnthropic } from '@ai-sdk/anthropic';
import { DEFAULT_MODEL_LIGHT, DEFAULT_MODEL_MAIN } from './config.js';
import { recordingFetch } from './modelCall.js';
import type { ModelProvider, ProviderFactory } from './providers.js';

/** 다리는 프로세스를 띄우고 지난 대화를 다시 싣느라 첫 글자가 늦다. */
const LIMITS: NonNullable<ModelProvider['limits']> = {
  main: { firstChunkMs: 30_000, idleMs: 30_000, attempts: 2 },
  light: { firstChunkMs: 15_000, idleMs: 15_000, attempts: 2 },
};

/**
 * 정해 둔 계정의 호출만 `claude-bridge`(구독)로 보낸다(임시). 셋이 다 있어야 켜진다.
 * 구독으로는 그 주인의 요청만 처리할 수 있어 `*`(모두)를 읽지 않고, 적힌 id 만 맡는다.
 */
export const bridgeProvider: ProviderFactory = (env, deps) => {
  const url = (env.MODEL_BRIDGE_URL ?? '').trim().replace(/\/+$/, '');
  const token = (env.MODEL_BRIDGE_TOKEN ?? '').trim();
  const userIds = new Set((env.MODEL_BRIDGE_USER_IDS ?? '').split(',').map((s) => s.trim()).filter((s) => s && s !== '*'));
  if (!url || !token || userIds.size === 0) return null;
  const anthropic = createAnthropic({ baseURL: `${url}/v1`, apiKey: token, fetch: recordingFetch(deps.fetch ?? globalThis.fetch) });
  const models = { main: (env.MODEL_MAIN ?? '').trim() || DEFAULT_MODEL_MAIN, light: (env.MODEL_LIGHT ?? '').trim() || DEFAULT_MODEL_LIGHT };
  return { name: 'bridge', onlyServed: true, images: true, serves: (userId) => userIds.has(userId), model: (role) => anthropic(models[role]), limits: LIMITS };
};
