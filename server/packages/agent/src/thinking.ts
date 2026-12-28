import type { LanguageModel } from 'ai';

/** 생각 없이 답하게 하는 `providerOptions` 값. Sonnet 5.5 는 끌 수 없어 가장 낮은 값(`between_tools`)을 준다. */
export function noThinking(model: LanguageModel) {
  const id = typeof model === 'string' ? model : model.modelId;
  return { anthropic: { thinking: { type: id.includes('claude-sonnet-5-5') ? 'between_tools' : 'disabled' } } };
}
