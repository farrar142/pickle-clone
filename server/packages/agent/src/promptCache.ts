import type { LanguageModelMiddleware } from 'ai';
import { isNowLine } from './now.js';
import { STATIC_PROMPT_END } from './prompt.js';
import { PROGRESS_NUDGE } from './progress.js';

/**
 * Claude API 의 프롬프트 캐시 표시(https://platform.claude.com/docs/en/build-with-claude/prompt-caching).
 * 순서는 도구 → 안내문 → 메시지이고 표시는 요청 하나에 4개까지다. 모델이 읽는 글과 순서는 바꾸지 않는다.
 * 모델의 최소 길이보다 짧은 앞부분은 API 가 캐시하지 않고 넘어간다.
 */

type Params = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];
type Message = Params['prompt'][number];

function marked<T extends { providerOptions?: Params['providerOptions'] }>(item: T): T {
  return { ...item, providerOptions: { ...item.providerOptions, anthropic: { ...item.providerOptions?.anthropic, cacheControl: { type: 'ephemeral' } } } };
}

/** 안내문. 바뀌지 않는 앞부분과 그 뒤(대기·기록처럼 바뀌는 것)를 두 블록으로 나눠 따로 표시한다. */
function systemBlocks(m: Extract<Message, { role: 'system' }>): Message[] {
  const at = m.content.indexOf(`${STATIC_PROMPT_END}\n`);
  const cut = at < 0 ? -1 : at + STATIC_PROMPT_END.length + 1;
  if (cut < 0 || m.content.slice(cut).trim() === '') return [marked(m)];
  return [marked({ ...m, content: m.content.slice(0, cut) }), marked({ ...m, content: m.content.slice(cut) })];
}

/** 「[지금]」 줄과 단계 안내는 호출 하나에만 붙는다. */
const passing = (m: Message): boolean => m.role === 'user' && m.content[0]?.type === 'text' && (isNowLine(m.content[0].text) || m.content[0].text === PROGRESS_NUDGE);

function transform(params: Params): Params {
  const prompt = params.prompt.flatMap((m) => (m.role === 'system' ? systemBlocks(m) : [m]));
  if (!params.tools?.length) return { ...params, prompt };
  // 도구를 쓰는 호출은 같은 대화로 다시 부른다. 호출 하나에만 붙는 줄은 다음 호출에 없거나 달라지므로 표시하지 않는다.
  const last = prompt.findLastIndex((m) => m.role !== 'system' && !passing(m));
  return {
    ...params,
    prompt: prompt.map((m, i) => (i === last ? marked(m) : m)),
    tools: params.tools.map((t, i) => (i === params.tools!.length - 1 && t.type === 'function' ? marked(t) : t)),
  };
}

export const promptCacheMiddleware: LanguageModelMiddleware = {
  specificationVersion: 'v4',
  transformParams: async ({ params }) => transform(params),
};
