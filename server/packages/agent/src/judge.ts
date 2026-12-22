import { generateText, tool } from 'ai';
import type { ModelRouter } from './router.js';
import { obj } from './tools.js';

export interface OpenPermission {
  requestId: string;
  title: string;
  options: Array<{ id: string; label: string }>;
  /** 카드의 「라벨 / 값」 줄. 바꾸는 말인지 가리는 데 쓴다. */
  rows?: Array<{ label: string; value: string }>;
}

/** `answer`: 승인·거절·조건. `change`: 그 부탁 내용을 바꾸거나 대신한다. `other`: 그 요청을 두고 한 말이 아니다. */
export const JUDGE_KINDS = ['answer', 'change', 'other'] as const;
export type JudgeKind = (typeof JUDGE_KINDS)[number];

export interface AnswerJudgement {
  kind: JudgeKind;
  /** 답이 아니면 null. */
  requestId: string | null;
  /** `answer` 이고 뜻이 같은 선택지가 있을 때만. */
  optionId: string | null;
  /** `answer` 이고 하지 말라는 답일 때만. */
  declines?: true;
}

/**
 * 말 묶음과 가야 할 쪽(둘째 조각 명세 §6 의 표와 같다). 판정 지시문에도 같은 예를 싣는다.
 * 카드가 「쿠키 세트 주문 / 수량 1개」로 열려 있다고 본다.
 */
export const JUDGE_EXAMPLES: ReadonlyArray<{ say: string; kind: JudgeKind }> = [
  { say: '응 해줘', kind: 'answer' },
  { say: '아니, 하지 마', kind: 'answer' },
  { say: '5천 원 넘으면 하지 마', kind: 'answer' },
  { say: '3개로 바꿔서 해 줘', kind: 'change' },
  { say: '쿠키 말고 차로 주문해 줘', kind: 'change' },
  { say: '하나 더 추가해서 해 줘', kind: 'change' },
  { say: '차도 같이 주문해 줘', kind: 'change' },
  { say: '차도 2개 따로 주문해 줘', kind: 'other' },
  { say: '가게에 있는 물건이랑 가격 알려 줘', kind: 'other' },
  { say: '배송비가 얼마였지?', kind: 'other' },
  { say: '오늘 며칠이야?', kind: 'other' },
  { say: '내일 날씨 알아봐 줘', kind: 'other' },
  { say: '고마워', kind: 'other' },
];

const JUDGE_SYSTEM = [
  '답을 기다리는 허락 요청이 있을 때, 사용자가 방금 한 말이 그 요청을 두고 한 말인지 판정해 judge 를 부른다.',
  '- answer: 그 요청의 동작을 해라·하지 마라, 또는 조건을 단 답.',
  '- change: 그 요청의 동작 내용(수량·상품·받는 사람·시각 등)을 바꾸거나 다른 것으로 대신하라는 말. 카드에 적힌 내용 그대로는 하면 안 된다.',
  '- other: 그 밖의 모든 말. 조회·질문·되묻기·잡담·새 일은, 같은 가게나 같은 주제를 말해도 other 다. 요청이 여럿인데 어느 것인지 모호해도 other 다.',
  '- 「따로」「별도로」처럼 지금 요청과 나눠 하나 더 시키는 말은 새 일이라 other. 「같이」「추가해서」「합쳐서」처럼 지금 요청에 얹는 말은 change.',
  'declines 는 answer 가운데 그 동작을 하지 말라는 답(거절·취소)일 때만 true. 승인과 조건을 단 답은 false.',
  '확실하지 않으면 other 로 한다. other 면 requestId 와 optionId 는 null 이다. optionId 는 answer 이고 뜻이 같은 선택지가 있을 때만 넣는다.',
  '예(카드 「쿠키 세트 주문」, 수량 1개):',
  ...JUDGE_EXAMPLES.map((e) => `「${e.say}」 → ${e.kind}`),
].join('\n');

/**
 * 채팅 말이 어느 허락 요청의 답인지 가벼운 모델에 묻는다(둘째 조각 명세 §6).
 * `answer`·`change` 가 아니거나 `requestId` 가 목록 밖이면 `other` 로 본다. 그 요청의 선택지가 아닌 `optionId` 는 없는 것으로 본다.
 */
export async function judgeAnswer(router: ModelRouter, text: string, requests: OpenPermission[], abortSignal?: AbortSignal): Promise<AnswerJudgement> {
  const list = requests.map((r) => {
    const rows = r.rows?.length ? ` 내용: ${r.rows.map((x) => `${x.label}=${x.value}`).join(', ')}` : '';
    return `- requestId=${r.requestId} 「${r.title}」${rows} 선택지: ${r.options.map((o) => `${o.id}=「${o.label}」`).join(', ')}`;
  });
  const r = await generateText({
    model: router.model('light'),
    system: JUDGE_SYSTEM,
    messages: [{ role: 'user', content: `답을 기다리는 허락 요청:\n${list.join('\n')}\n\n<말>\n${text}\n</말>` }],
    tools: {
      judge: tool({
        description: '판정 결과를 낸다.',
        inputSchema: obj({ kind: { type: 'string', enum: [...JUDGE_KINDS] }, requestId: { type: ['string', 'null'] }, optionId: { type: ['string', 'null'] }, declines: { type: 'boolean' } }, ['kind', 'requestId', 'optionId', 'declines']),
      }),
    },
    toolChoice: { type: 'tool', toolName: 'judge' },
    maxOutputTokens: 200,
    providerOptions: { anthropic: { thinking: { type: 'disabled' } } },
    abortSignal,
  });
  const out = (r.toolCalls[0]?.input ?? {}) as { kind?: unknown; requestId?: unknown; optionId?: unknown; declines?: unknown };
  const request = requests.find((x) => x.requestId === out.requestId);
  const kind = out.kind === 'answer' || out.kind === 'change' ? out.kind : 'other';
  if (!request || kind === 'other') return { kind: 'other', requestId: null, optionId: null };
  return { kind, requestId: request.requestId, optionId: kind === 'answer' ? (request.options.find((o) => o.id === out.optionId)?.id ?? null) : null, ...(kind === 'answer' && out.declines === true ? { declines: true as const } : {}) };
}
