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
  /** 출력 상한에 걸려 끊겼다. 이때 도구 입력(긴 `content` 등)은 잘려 있으니 실행하지 않는다. */
  truncated: boolean;
}

/**
 * 한 번의 모델 호출이 낼 수 있는 출력 토큰. 긴 문서는 `file_write` 의 입력으로 한 번에 나오므로
 * 문서 길이만큼 넉넉해야 한다(4,096 이면 긴 한국어 문서가 도구 입력 중간에서 잘렸다 — 리뷰 F1).
 */
export const AGENT_MAX_OUTPUT_TOKENS = 16_000;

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
    maxOutputTokens: i.maxOutputTokens ?? AGENT_MAX_OUTPUT_TOKENS,
    abortSignal: i.abortSignal,
  });
  return {
    text: r.text.trim(),
    calls: r.toolCalls.map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input })),
    responseMessages: r.response.messages as ModelMessage[],
    truncated: r.finishReason === 'length',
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

/** 출력 상한에 걸려 실행하지 않은 도구 호출에 모델이 받는 말. */
export const TRUNCATED_CALL_TEXT =
  '출력 길이 한도에 걸려 이 도구 입력이 잘렸다. 실행하지 않았다. 한 번의 응답에는 file_write 를 하나만 부르고, 한 번에 4,000자 안쪽으로 쓴다. 문서가 길면 처음 부분을 쓰고 같은 path 에 append: true 로 이어 쓴다.';

/** 제목 재료에는 도구 이름(`browser_open`)이 아니라 사람 말로 한 일을 준다 — 모델이 이름을 제목에 옮긴다(리뷰 F4′). */
const TOOL_DESCRIPTION: Readonly<Record<string, string>> = {
  browser_open: '웹 페이지 열기',
  browser_read: '웹 페이지 읽기',
  browser_click: '웹 페이지에서 누르기',
  browser_type: '웹 페이지에 입력하기',
  browser_screenshot: '웹 페이지 화면 보기',
  file_write: '문서 파일 쓰기',
};

/**
 * 제목을 지을 재료: 맡겨진 일의 최근 사용자 말과 모델이 하려는 도구 호출.
 * 사용자 마지막 말이 「hello」여도 모델이 문서를 다시 쓰려 하면 그 일이 제목이 되게 한다(리뷰 F4).
 */
export function titleSource(userTexts: string[], calls: Array<{ name: string; input: unknown }>): string {
  const lines = userTexts.slice(-3).map((t) => `사용자: ${t.replace(/\s+/g, ' ').trim().slice(0, 300)}`);
  for (const c of calls) {
    const i = (c.input && typeof c.input === 'object' ? c.input : {}) as Record<string, unknown>;
    const what = typeof i.path === 'string' ? i.path : typeof i.url === 'string' ? i.url : '';
    lines.push(`할 일: ${TOOL_DESCRIPTION[c.name] ?? '컴퓨터 작업'}${what ? ` ${what.slice(0, 200)}` : ''}`);
  }
  return lines.join('\n');
}

const TITLE_SYSTEM = [
  '아래 대화와 할 일을 보고, 지금 맡은 일을 한 줄 제목으로 짓는다.',
  '맨 앞에 일에 어울리는 이모지 하나, 띄우고 20자 이내 한국어 명사구.',
  '예: 📅 2027년 공휴일 정리 / 🌤️ 서울 오늘 날씨 / 🍽️ 강남 점심 맛집 조사',
  '도구·함수 이름(browser_open 같은 영문 식별자)은 쓰지 않고, 사용자가 쓴 낱말로 짓는다. 예: 🌐 링크 페이지 정리',
  '제목만 쓴다. 따옴표·마침표·설명·머리말은 쓰지 않는다.',
].join('\n');

/**
 * 작업 카드 제목(이모지+제목)을 가벼운 모델로 뽑는다. 다듬은 뒤 비면 한 번 더 묻는다.
 * 그래도 비면 빈 문자열 — 부르는 쪽이 `fallbackTitle`(정해 둔 제목)을 쓴다. 던지면 부르는 쪽이 기록하고 같은 대체값을 쓴다.
 */
export async function suggestTaskTitle(router: ModelRouter, source: string, abortSignal?: AbortSignal): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await generateText({
      model: router.model('light'),
      system: TITLE_SYSTEM,
      messages: [{ role: 'user', content: source }],
      maxOutputTokens: 60,
      abortSignal,
    });
    const title = cleanTitle(r.text);
    if (title) return title;
  }
  return '';
}

/**
 * 모델이 준 제목을 한 줄로 다듬는다. 첫 줄이 「제목:」·빈 줄·마크다운 머리뿐이어도 다음 줄에서 찾는다
 * (첫 줄만 보면 빈 값이 되어 사용자 말을 자른 대체값이 카드에 남았다 — 리뷰 F4″).
 */
export function cleanTitle(raw: string): string {
  for (const line of raw.split('\n')) {
    const t = line
      .replace(/^\s*#+\s*/, '')
      .replace(/\*\*/g, '')
      .replace(/^\s*(?:작업\s*)?(?:카드\s*)?제목\s*[:：]\s*/, '')
      .replace(/\b[a-z]+(?:_[a-z0-9]+)+\b\s*/g, '')
      .replace(/^["'“”‘’「」\s]+|["'“”‘’「」.\s]+$/g, '')
      .slice(0, 40);
    if (/[\p{L}\p{N}]/u.test(t)) return t;
  }
  return '';
}

/**
 * 모델 없이 쓰는 제목: 하려던 일로 정해 둔 「이모지 + 제목」. 사용자 말을 잘라 쓰지 않는다(리뷰 F4″).
 */
export function fallbackTitle(calls: Array<{ name: string; input: unknown }>): string {
  const first = calls[0];
  const url = first && first.input && typeof first.input === 'object' ? (first.input as { url?: unknown }).url : undefined;
  if (first?.name === 'file_write') return '📄 문서 정리';
  if (typeof url === 'string' && /^https?:\/\/search\.naver\.com\//.test(url)) return '🔎 웹 조사';
  if (first?.name.startsWith('browser_')) return '🌐 링크 페이지 정리';
  return '📄 문서 정리';
}
