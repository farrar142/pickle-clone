// 실제 전화 시험이 함께 쓰는 목 모델.
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ModelRouter } from '@pickle/agent';
import { textReply, toolReply } from './computerHelpers.js';

export const OPENING = '1월 2일 오후 3시에 예약할 수 있을까요?';

/** 마지막 지시·상대 말을 보고 답하는 모델. 가벼운 모델은 되읽기 답의 분류다. */
export function router(handler: (last: string) => unknown, opening = OPENING) {
  const seen: string[] = [];
  const main = new MockLanguageModelV4({
    doStream: async (o) => {
      const last = JSON.stringify((o.prompt as Array<{ content: unknown }>).map((m) => m.content).filter((c) => !JSON.stringify(c).includes('[지금]')).at(-1));
      // 도구 없는 차례는 신호가 가는 동안의 첫 용건이다.
      const r = (o.tools?.length ? (seen.push(last), handler(last)) : textReply(opening)) as { content: Array<Record<string, unknown>>; finishReason: unknown; usage: unknown };
      const parts = r.content.flatMap((c) => (c.type === 'text' ? [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: c.text }, { type: 'text-end', id: '0' }] : [c]));
      return { stream: simulateReadableStream({ chunks: [...parts, { type: 'finish', finishReason: r.finishReason, usage: r.usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  const light = new MockLanguageModelV4({
    doGenerate: async (o) => {
      const prompt = JSON.stringify(o.prompt);
      if (prompt.includes('AI 전화는 받지 않겠다는')) return textReply(JSON.stringify({ refused: JSON.stringify(o.prompt.at(-1)).includes('하지 마세요') }));
      // 분류 기준 글에도 「잠시만」이 있어 상대의 말만 본다.
      return textReply(JSON.stringify({ reply: JSON.stringify(o.prompt.at(-1)).includes('잠시만') ? 'hold' : 'yes' }));
    },
  });
  const model: ModelRouter = { model: (role) => (role === 'light' ? light : main) };
  return { router: model, seen };
}

export const tool = (name: string, input: object, lead?: string) => toolReply([{ id: crypto.randomUUID(), name, input }], lead);
