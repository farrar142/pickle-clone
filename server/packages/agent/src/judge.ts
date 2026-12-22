import { generateText, tool } from 'ai';
import type { ModelRouter } from './router.js';
import { obj } from './tools.js';

export interface OpenPermission {
  requestId: string;
  title: string;
  options: Array<{ id: string; label: string }>;
}

export interface AnswerJudgement {
  requestId: string;
  /** 뜻이 같은 선택지. 없으면 null. */
  optionId: string | null;
}

const JUDGE_SYSTEM = [
  '사용자가 방금 한 말이 답을 기다리는 허락 요청 가운데 어느 것에 대한 답인지 판정해 judge 를 부른다.',
  '허락·거절·조건을 단 답(「5천 원 넘으면 하지 마」)은 답이다. requestId 에 그 요청의 id 를 넣고, 뜻이 같은 선택지가 있을 때만 optionId 에 그 id 를 넣는다(없으면 null).',
  '새 일을 맡기는 말·잡담·되묻는 말은 답이 아니다. 요청이 여럿인데 어느 것에 대한 답인지 모호해도 답이 아니다. 그때는 requestId 와 optionId 를 모두 null 로 한다.',
].join('\n');

/**
 * 채팅 말이 어느 허락 요청의 답인지 가벼운 모델에 묻는다(둘째 조각 명세 §6).
 * 답이 아니면 null. 목록 밖의 `requestId` 는 null, 그 요청의 선택지가 아닌 `optionId` 는 없는 것으로 본다.
 */
export async function judgeAnswer(router: ModelRouter, text: string, requests: OpenPermission[], abortSignal?: AbortSignal): Promise<AnswerJudgement | null> {
  const list = requests.map((r) => `- requestId=${r.requestId} 「${r.title}」 선택지: ${r.options.map((o) => `${o.id}=「${o.label}」`).join(', ')}`);
  const r = await generateText({
    model: router.model('light'),
    system: JUDGE_SYSTEM,
    messages: [{ role: 'user', content: `답을 기다리는 허락 요청:\n${list.join('\n')}\n\n<말>\n${text}\n</말>` }],
    tools: { judge: tool({ description: '판정 결과를 낸다.', inputSchema: obj({ requestId: { type: ['string', 'null'] }, optionId: { type: ['string', 'null'] } }, ['requestId', 'optionId']) }) },
    toolChoice: { type: 'tool', toolName: 'judge' },
    maxOutputTokens: 200,
    providerOptions: { anthropic: { thinking: { type: 'disabled' } } },
    abortSignal,
  });
  const out = (r.toolCalls[0]?.input ?? {}) as { requestId?: unknown; optionId?: unknown };
  const request = requests.find((x) => x.requestId === out.requestId);
  if (!request) return null;
  return { requestId: request.requestId, optionId: request.options.find((o) => o.id === out.optionId)?.id ?? null };
}
