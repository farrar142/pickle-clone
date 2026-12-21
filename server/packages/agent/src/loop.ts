import { generateText, type ModelMessage, type ToolSet } from 'ai';
import type { ModelRouter } from './router.js';

export interface AgentCall {
  id: string;
  name: string;
  input: unknown;
}

export interface AgentStep {
  /** 모델이 말한 글(도구를 부르기 전의 한마디일 수도 있다). */
  text: string;
  /** 부른 도구들. 없으면 이 차례의 최종 답이다. */
  calls: AgentCall[];
  /** 이 호출이 이력에 더하는 메시지(도구 호출 포함). 다음 호출에 이어 붙인다. */
  responseMessages: ModelMessage[];
}

export interface AgentStepInput {
  router: ModelRouter;
  system: string;
  messages: ModelMessage[];
  tools: ToolSet;
  maxOutputTokens?: number;
  abortSignal?: AbortSignal;
}

/** 모델을 한 번 부른다. 도구는 실행하지 않고 호출만 돌려준다(루프는 부르는 쪽이 돈다). */
export async function runAgentStep(i: AgentStepInput): Promise<AgentStep> {
  const r = await generateText({
    model: i.router.model('main'),
    system: i.system,
    messages: i.messages,
    tools: i.tools,
    maxOutputTokens: i.maxOutputTokens ?? 4096,
    abortSignal: i.abortSignal,
  });
  return {
    text: r.text.trim(),
    calls: r.toolCalls.map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input })),
    responseMessages: r.response.messages as ModelMessage[],
  };
}

/** 도구 결과를 모델 메시지로 만든다. 이미지는 그대로 붙인다. */
export function toolResultMessage(calls: Array<{ call: AgentCall; ok: boolean; text: string; image?: { data: Uint8Array; mime: string } }>): ModelMessage {
  return {
    role: 'tool',
    content: calls.map(({ call, ok, text, image }) => ({
      type: 'tool-result' as const,
      toolCallId: call.id,
      toolName: call.name,
      output: image
        ? { type: 'content' as const, value: [{ type: 'text' as const, text }, { type: 'file' as const, data: { type: 'data' as const, data: Buffer.from(image.data).toString('base64') }, mediaType: image.mime }] }
        : ok
          ? { type: 'text' as const, value: text }
          : { type: 'error-text' as const, value: text },
    })),
  } as ModelMessage;
}

/** 작업 카드 제목을 가벼운 모델로 뽑는다. 실패하면 부르는 쪽이 사용자 말을 잘라 쓴다. */
export async function suggestTaskTitle(router: ModelRouter, userText: string, abortSignal?: AbortSignal): Promise<string> {
  const r = await generateText({
    model: router.model('light'),
    system: '사용자의 부탁을 보고 작업 카드 제목을 한국어로 짓는다. 20자 이내 명사구 한 줄만 쓴다. 따옴표·마침표·설명은 쓰지 않는다.',
    messages: [{ role: 'user', content: userText }],
    maxOutputTokens: 60,
    abortSignal,
  });
  return cleanTitle(r.text);
}

/** 모델이 준 제목을 한 줄로 다듬는다. */
export function cleanTitle(raw: string): string {
  return raw.split('\n')[0]!.replace(/^["'“”‘’「」\s]+|["'“”‘’「」.\s]+$/g, '').slice(0, 40);
}

/** 모델 없이 쓰는 제목: 사용자 말의 앞부분. */
export function fallbackTitle(userText: string): string {
  const t = userText.replace(/\s+/g, ' ').trim();
  return t.length > 20 ? `${t.slice(0, 20)}…` : t || '작업';
}
