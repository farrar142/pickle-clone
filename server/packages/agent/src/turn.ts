import { generateText } from 'ai';
import { buildSystemPrompt, toModelMessages, type HistoryItem, type PromptContext } from './prompt.js';
import type { ModelRouter } from './router.js';

export interface TurnInput {
  router: ModelRouter;
  context: PromptContext;
  /** 최근 대화 이력(오래된 것부터). 마지막이 방금 사용자가 한 말이다. */
  history: HistoryItem[];
  /** 모델이 한 번에 쓸 수 있는 답 길이. */
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
}

/** 컴퓨터 도구 없이 한 차례 답한다. 말풍선에 들어갈 글을 돌려준다. */
export async function runChatTurn(input: TurnInput): Promise<string> {
  const messages = toModelMessages(input.history);
  if (messages.at(-1)?.role !== 'user') throw new Error('대화 이력의 마지막은 사용자의 말이어야 한다');
  const result = await generateText({
    model: input.router.model('main'),
    system: buildSystemPrompt(input.context),
    messages,
    maxOutputTokens: input.maxOutputTokens ?? 1024,
    abortSignal: input.abortSignal,
  });
  const text = result.text.trim();
  if (!text) throw new Error('모델이 빈 답을 돌려줬다');
  return text;
}
