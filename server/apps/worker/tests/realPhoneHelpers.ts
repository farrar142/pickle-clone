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

/** `say` 의 값을 조각으로 흘리는 답. 첫 조각 뒤의 것은 [gate] 가 풀린 뒤에 온다. */
export function streamedSay([head, ...tail]: string[], gate: Promise<void>) {
  const delta = (d: string) => ({ type: 'tool-input-delta', id: 's', delta: d });
  const stream = new ReadableStream({
    async start(out) {
      out.enqueue({ type: 'tool-input-start', id: 's', toolName: 'say' });
      out.enqueue(delta(head!));
      await gate;
      for (const d of tail) out.enqueue(delta(d));
      out.enqueue({ type: 'tool-input-end', id: 's' });
      out.enqueue({ type: 'tool-call', toolCallId: 's', toolName: 'say', input: [head, ...tail].join('') });
      out.enqueue({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_use' }, usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } });
      out.close();
    },
  });
  return { stream };
}

/** 마지막 지시·상대 말을 보고 답하는 모델. 가벼운 모델은 되읽기 답·거절·끝의 분류다. */
export function router(handler: (last: string) => unknown, opening = OPENING, o: { delay?: () => Promise<void> } = {}) {
  const seen: string[] = [];
  const main = new MockLanguageModelV4({
    doStream: async (call) => {
      await o.delay?.();
      const last = JSON.stringify((call.prompt as Array<{ content: unknown }>).map((m) => m.content).filter((c) => !JSON.stringify(c).includes('[지금]')).at(-1));
      // 도구가 `say` 뿐인 차례는 신호가 가는 동안의 첫 용건이다.
      const reply = (call.tools!.length > 1 ? (seen.push(last), handler(last)) : textReply(opening)) as Reply & { aside?: boolean; stream?: ReadableStream };
      if (reply.stream) return { stream: reply.stream as never };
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
      // 옮긴 글은 「[옮길 말] 원문」이다.
      const into = /소리 내어 말할 문장을 (.+?)로 옮깁니다/.exec(prompt)?.[1];
      if (into) {
        const { line } = JSON.parse((o.prompt.at(-1)!.content as Array<{ text: string }>)[0]!.text) as { line: string };
        return textReply(JSON.stringify({ said: `[${into}] ${line}` }));
      }
      if (prompt.includes('AI 전화는 받지 않겠다는')) return textReply(JSON.stringify({ refused: JSON.stringify(o.prompt.at(-1)).includes('하지 마세요') }));
      if (prompt.includes('연락할 곳을 달라고')) {
        const { lines } = JSON.parse((o.prompt.at(-1)!.content as Array<{ text: string }>)[0]!.text) as { lines: Array<{ n: number; speaker: string; text: string }> };
        const other = lines.filter((l) => l.speaker === 'other');
        // 「아기 의자」는 분류가 틀리게 답하는 경우다.
        return textReply(JSON.stringify({ numberAsked: other.some((l) => /어디로 연락|연락처|아기 의자/.test(l.text)), callbackLines: other.filter((l) => l.text.includes('전화하라고')).map((l) => l.n) }));
      }
      if (prompt.includes('이미 답한 물음')) {
        const { answered, question } = JSON.parse((o.prompt.at(-1)!.content as Array<{ text: string }>)[0]!.text) as { answered: string[]; question: string };
        return textReply(JSON.stringify({ same: question.includes('의자') ? answered.findIndex((q) => q.includes('의자')) + 1 : 0 }));
      }
      // 분류 기준 글에도 「잠시만」이 있어 상대의 말만 본다.
      return textReply(JSON.stringify({ reply: JSON.stringify(o.prompt.at(-1)).includes('잠시만') ? 'hold' : JSON.stringify(o.prompt.at(-1)).includes('아니') ? 'no' : 'yes' }));
    },
  });
  const model: ModelRouter = { model: (role) => (role === 'light' ? light : main) };
  return { router: model, seen };
}

export const tool = (name: string, input: object, lead?: string) => toolReply([{ id: crypto.randomUUID(), name, input }], lead);
