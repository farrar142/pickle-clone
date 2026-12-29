import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { APICallError, wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { recordingFetch } from './modelCall.js';
import type { ProviderFactory } from './providers.js';
import { userList } from './userList.js';

/**
 * 무료 등급이 있는 안정판 가운데 작업 하나(호출 10~30번)를 하루 한도가 버티는 것. 한도는 모델별이라 두 역할을 나눠 쓴다.
 */
export const DEFAULT_GEMINI_MODEL_MAIN = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_MODEL_LIGHT = 'gemini-3.1-flash-lite';

/**
 * 생각 토큰은 출력 상한에 함께 센다. 대화(1,024)·제목(200) 상한을 그대로 주면 답이 비거나 잘린다.
 */
const MIN_OUTPUT_TOKENS = 4_096;
/** AI SDK 는 60초 이상의 대기 지시를 버리고 제 간격(몇 초)으로 다시 한다. */
const MAX_RETRY_DELAY_MS = 59_999;

type Params = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params'];
type Options = Params['providerOptions'];

const withoutAnthropic = <T extends { providerOptions?: Options }>(v: T): T => {
  if (!v.providerOptions?.anthropic) return v;
  return { ...v, providerOptions: Object.fromEntries(Object.entries(v.providerOptions).filter(([k]) => k !== 'anthropic')) };
};

/** Anthropic 전용 옵션과, Gemini 가 만들지 않은 생각 블록을 뺀다. thought signature(`google`)는 그대로 둔다. */
function forGemini(params: Params, role: 'main' | 'light'): Params {
  const prompt = params.prompt.map((m) => {
    if (typeof m.content === 'string') return withoutAnthropic(m);
    const content = (m.content as Array<{ type: string; providerOptions?: Options }>).filter((p) => p.type !== 'reasoning' || p.providerOptions?.google).map(withoutAnthropic);
    return { ...withoutAnthropic(m), content };
  }) as Params['prompt'];
  const noThinking = (params.providerOptions?.anthropic?.thinking as { type?: string } | undefined)?.type === 'disabled';
  return {
    ...withoutAnthropic(params),
    prompt,
    reasoning: noThinking || role === 'light' ? 'minimal' : 'low',
    ...(params.maxOutputTokens ? { maxOutputTokens: Math.max(params.maxOutputTokens, MIN_OUTPUT_TOKENS) } : {}),
  };
}

interface ErrorDetail {
  '@type'?: string;
  retryDelay?: string;
  violations?: Array<{ quotaId?: string }>;
}

/** 429 본문이 알려 준 대기 시간과 하루 한도 여부. */
function quotaOf(body: string | undefined): { daily: boolean; delayMs: number | null } {
  let details: ErrorDetail[] = [];
  try {
    details = (JSON.parse(body ?? '') as { error?: { details?: ErrorDetail[] } }).error?.details ?? [];
  } catch {
    // 본문이 JSON 이 아니면 SDK 의 기본 간격으로 다시 한다.
  }
  const delay = /^([\d.]+)s$/.exec(details.find((d) => d['@type']?.endsWith('RetryInfo'))?.retryDelay ?? '');
  return {
    daily: details.some((d) => d.violations?.some((v) => /PerDay/i.test(v.quotaId ?? ''))),
    delayMs: delay ? Math.ceil(Number(delay[1]) * 1000) : null,
  };
}

function respectQuota(e: unknown): unknown {
  if (!APICallError.isInstance(e) || e.statusCode !== 429) return e;
  const { daily, delayMs } = quotaOf(e.responseBody);
  return new APICallError({
    message: e.message,
    url: e.url,
    requestBodyValues: e.requestBodyValues,
    statusCode: 429,
    responseHeaders: { ...e.responseHeaders, ...(delayMs === null ? {} : { 'retry-after-ms': String(Math.min(delayMs, MAX_RETRY_DELAY_MS)) }) },
    ...(e.responseBody === undefined ? {} : { responseBody: e.responseBody }),
    data: e.data,
    isRetryable: !daily,
  });
}

/** 하루 한도는 태평양 시간 자정에 풀린다(서머타임이 바뀌는 날은 한 시간 어긋나도 다시 429 를 받고 고쳐진다). */
function nextPacificMidnight(now: number): number {
  const at = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hourCycle: 'h23', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(now).map((p) => [p.type, Number(p.value)]));
  return now + (86_400 - (at.hour! * 3_600 + at.minute! * 60 + at.second!)) * 1_000;
}

const exhaustedUntil = (e: unknown, now: number): number | null => (APICallError.isInstance(e) && e.statusCode === 429 && quotaOf(e.responseBody).daily ? nextPacificMidnight(now) : null);

const middleware = (role: 'main' | 'light'): LanguageModelMiddleware => ({
  specificationVersion: 'v4',
  transformParams: async ({ params }) => forGemini(params, role),
  wrapStream: async ({ doStream }) => {
    try {
      return await doStream();
    } catch (e) {
      throw respectQuota(e);
    }
  },
});

/** 오류 본문에 키가 되돌아와도 로그·오류에 남지 않게 지운다. */
function redactingFetch(base: typeof globalThis.fetch, secret: string): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await base(input, init);
    if (res.ok) return res;
    const body = (await res.text()).replaceAll(secret, '***');
    return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
  }) as typeof globalThis.fetch;
}

/** `GEMINI_API_KEY` 와 `GEMINI_USER_IDS` 가 모두 있어야 켜진다. */
export const geminiProvider: ProviderFactory = (env, deps) => {
  const apiKey = env.GEMINI_API_KEY?.trim();
  const serves = userList(env.GEMINI_USER_IDS);
  if (!apiKey || !serves) return null;
  const google = createGoogleGenerativeAI({ apiKey, fetch: recordingFetch(redactingFetch(deps.fetch ?? globalThis.fetch, apiKey)) });
  const models = { main: env.GEMINI_MODEL_MAIN?.trim() || DEFAULT_GEMINI_MODEL_MAIN, light: env.GEMINI_MODEL_LIGHT?.trim() || DEFAULT_GEMINI_MODEL_LIGHT };
  return { name: 'gemini', serves, exhaustedUntil, model: (role) => wrapLanguageModel({ model: google(models[role]), middleware: middleware(role) }) };
};
