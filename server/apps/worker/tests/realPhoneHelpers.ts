// 실제 전화 시험이 함께 쓰는 목 모델.
import { simulateReadableStream } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import type { ModelRouter } from '@pickle/agent';
import { textReply, toolReply } from './computerHelpers.js';

export const OPENING = '1월 2일 오후 3시에 예약할 수 있을까요?';

type Reply = { content: Array<Record<string, unknown>>; finishReason: unknown; usage: unknown };

/** 상대에게 할 말은 `say` 도구로만 소리가 난다. 시험이 글로 적은 답은 그 도구로 옮긴다. */
const spoken = (r: Reply): Reply => ({
  ...r,
  content: r.content.flatMap((c) => (c.type !== 'text' ? [c] : c.text ? [{ type: 'tool-call', toolCallId: crypto.randomUUID(), toolName: 'say', input: JSON.stringify({ text: c.text }) }] : [])),
});

/** 도구 밖에 적은 글(모델의 속 판단). */
export const aside = (text: string) => ({ ...(textReply(text) as unknown as Reply), aside: true });

/** 마지막 지시·상대 말을 보고 답하는 모델. 가벼운 모델은 되읽기 답·거절·끝의 분류다. */
export function router(handler: (last: string) => unknown, opening = OPENING, o: { delay?: () => Promise<void> } = {}) {
  const seen: string[] = [];
  const main = new MockLanguageModelV4({
    doStream: async (call) => {
      await o.delay?.();
      const last = JSON.stringify((call.prompt as Array<{ content: unknown }>).map((m) => m.content).filter((c) => !JSON.stringify(c).includes('[지금]')).at(-1));
      // 도구가 `say` 뿐인 차례는 신호가 가는 동안의 첫 용건이다.
      const reply = (call.tools!.length > 1 ? (seen.push(last), handler(last)) : textReply(opening)) as Reply & { aside?: boolean };
      const r = reply.aside ? reply : spoken(reply);
      const parts = r.content.flatMap((c) => (c.type === 'text' ? [{ type: 'text-start', id: '0' }, { type: 'text-delta', id: '0', delta: c.text }, { type: 'text-end', id: '0' }] : [c]));
      return { stream: simulateReadableStream({ chunks: [...parts, { type: 'finish', finishReason: r.finishReason, usage: r.usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) };
    },
  });
  const light = new MockLanguageModelV4({
    doGenerate: async (o) => {
      const prompt = JSON.stringify(o.prompt);
      if (prompt.includes('통화가 어떻게 끝났는지')) {
        const { lines } = JSON.parse((o.prompt.at(-1)!.content as Array<{ text: string }>)[0]!.text) as { lines: Array<{ n: number; text: string }> };
        const no = lines.find((l) => l.text.includes('어렵습니다'));
        return textReply(JSON.stringify(no ? { result: 'declined', line: no.n, answer: 'no' } : { result: 'unknown', line: 0, answer: 'unclear' }));
      }
      if (prompt.includes('AI 전화는 받지 않겠다는')) return textReply(JSON.stringify({ refused: JSON.stringify(o.prompt.at(-1)).includes('하지 마세요') }));
      // 분류 기준 글에도 「잠시만」이 있어 상대의 말만 본다.
      return textReply(JSON.stringify({ reply: JSON.stringify(o.prompt.at(-1)).includes('잠시만') ? 'hold' : JSON.stringify(o.prompt.at(-1)).includes('아니') ? 'no' : 'yes' }));
    },
  });
  const model: ModelRouter = { model: (role) => (role === 'light' ? light : main) };
  return { router: model, seen };
}

export const tool = (name: string, input: object, lead?: string) => toolReply([{ id: crypto.randomUUID(), name, input }], lead);
