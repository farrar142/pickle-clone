import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { APICallError, type wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { recordingFetch, type ModelCallLimits } from './modelCall.js';
import type { ProviderFactory } from './providers.js';
import type { ModelRole } from './router.js';
import { isNowLine } from './now.js';
import { hasPaidAnthropic } from './config.js';

/**
 * 우리 기계의 Ollama. 자체 API(`/api/chat`)를 쓴다: OpenAI·Anthropic 호환 주소는 문맥 길이(`num_ctx`)를 정할 수 없고
 * 넘친 입력을 앞에서부터 조용히 자르는 동작(`truncate`·`shift`)을 끌 수 없다.
 */
export const DEFAULT_LOCAL_MODEL = 'qwen3.5:9b-32k';
/** 역할마다 같은 값을 쓴다(다르면 모델을 다시 올린다). */
const DEFAULT_NUM_CTX = 32_768;
const DEFAULT_CONCURRENCY = 1;
const KEEP_ALIVE = '30m';
/** 꺼진 기계는 긴 무응답 한도를 다 기다리지 않고 여기서 걸러진다. */
const PROBE_MS = 3_000;

/**
 * 첫 조각까지의 한도에는 앞 호출 하나가 끝나는 시간이 든다: 운영·스테이징이 Ollama 하나를 함께 쓰고 서로의 줄을 모른다.
 * 1만 8천 토큰을 처음 읽는 데 53초가 걸렸고, 도구 호출은 입력이 다 만들어질 때까지 조각이 오지 않는다(4,000자 파일이 2분쯤).
 * 다시 하면 줄만 길어지므로 한 번만 한다. 꺼진 기계는 `PROBE_MS` 가 따로 거른다.
 */
const LIMITS: Record<ModelRole, ModelCallLimits> = {
  main: { firstChunkMs: 8 * 60_000, idleMs: 240_000, attempts: 1 },
  light: { firstChunkMs: 5 * 60_000, idleMs: 60_000, attempts: 1 },
};
/** 줄 서는 시간까지 본 대화 차례·작업 한 단계의 한도. */
const PATIENCE = { turnMs: 10 * 60_000, stallMs: 15 * 60_000 };

/**
 * `fetch` 는 응답 머리를 300초까지만 기다리는데, Ollama 는 첫 조각 때 머리를 보낸다. 시간 한도는 부른 쪽의 신호만 쓴다.
 */
const patientFetch = ((input: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((resolve, reject) => {
    const url = new URL(String(input));
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      agent: false,
      ...(init?.signal ? { signal: init.signal } : {}),
    });
    req.on('error', reject);
    req.on('response', (res) => resolve(new Response(Readable.toWeb(res) as ReadableStream<Uint8Array>, { status: res.statusCode! })));
    req.end(init?.body as string | undefined);
  })) as typeof globalThis.fetch;

type Model = Exclude<Parameters<typeof wrapLanguageModel>[0]['model'], string> & { specificationVersion: 'v4' };
type Options = Parameters<Model['doStream']>[0];
type StreamResult = Awaited<ReturnType<Model['doStream']>>;
type Part = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;

interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: string[];
  tool_calls?: Array<{ id: string; function: { name: string; arguments: unknown } }>;
  tool_name?: string;
  tool_call_id?: string;
}

interface LoosePart {
  type: string;
  text?: string;
  data?: { type: string; data?: Uint8Array | string };
  mediaType?: string;
  toolCallId?: string;
  toolName?: string;
  input?: unknown;
  output?: { type: string; value?: unknown; reason?: string };
}

function imageOf(part: LoosePart): string | null {
  if (part.type !== 'file' || !part.mediaType?.startsWith('image') || part.data?.type !== 'data' || !part.data.data) return null;
  return typeof part.data.data === 'string' ? part.data.data : Buffer.from(part.data.data).toString('base64');
}

const textOf = (parts: LoosePart[]): string => parts.filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n');
const imagesOf = (parts: LoosePart[]): string[] => parts.flatMap((p) => imageOf(p) ?? []);

function toolText(output: NonNullable<LoosePart['output']>): string {
  if (output.type === 'content') return textOf(output.value as LoosePart[]);
  if (output.type === 'execution-denied') return output.reason ?? '실행이 거절됐다';
  return typeof output.value === 'string' ? output.value : JSON.stringify(output.value);
}

/** 앞선 메시지의 모양은 뒤에 무엇이 붙어도 같아야 Ollama 가 앞부분 캐시를 살린다. */
/**
 * 「[지금]」 줄이 따로 된 사용자 메시지로 가면 작은 모델의 채팅 틀은 그것을 마지막 말로 읽고 거기에 답한다.
 * 앞의 사용자 말 머리에 붙여, 말의 끝에는 사용자가 맡긴 것이 오게 한다.
 */
function nowWithSaid(messages: OllamaMessage[]): OllamaMessage[] {
  const kept: OllamaMessage[] = [];
  for (const m of messages) {
    const at = m.role === 'user' && isNowLine(m.content) ? kept.findLastIndex((k) => k.role === 'user' && !k.images) : -1;
    if (at < 0) kept.push(m);
    else kept[at] = { ...kept[at]!, content: `${m.content}\n${kept[at]!.content}` };
  }
  return kept;
}

function toMessages(prompt: Options['prompt']): OllamaMessage[] {
  return nowWithSaid(prompt.flatMap((m): OllamaMessage[] => {
    if (m.role === 'system') return [{ role: 'system', content: m.content }];
    const parts = m.content as unknown as LoosePart[];
    if (m.role === 'user') {
      const images = imagesOf(parts);
      return [{ role: 'user', content: textOf(parts), ...(images.length > 0 ? { images } : {}) }];
    }
    if (m.role === 'assistant') {
      const calls = parts
        .filter((p) => p.type === 'tool-call')
        .map((p) => ({ id: p.toolCallId!, function: { name: p.toolName!, arguments: p.input && typeof p.input === 'object' ? p.input : {} } }));
      return [{ role: 'assistant', content: textOf(parts), ...(calls.length > 0 ? { tool_calls: calls } : {}) }];
    }
    const results = parts.filter((p) => p.type === 'tool-result');
    const images = results.flatMap((p) => (p.output?.type === 'content' ? imagesOf(p.output.value as LoosePart[]) : []));
    return [
      ...results.map((p): OllamaMessage => ({ role: 'tool', content: toolText(p.output!), tool_name: p.toolName!, tool_call_id: p.toolCallId! })),
      // 도구 메시지의 그림을 읽지 않는 채팅 틀이 있어 사용자 메시지로 붙인다.
      ...(images.length > 0 ? [{ role: 'user' as const, content: '(위 도구 결과에 붙은 화면 사진)', images }] : []),
    ];
  }));
}

function requestBody(model: string, numCtx: number, o: Options) {
  const format = o.responseFormat?.type === 'json' ? (o.responseFormat.schema ?? 'json') : undefined;
  const tools = o.toolChoice?.type === 'none' ? [] : (o.tools ?? []).flatMap((t) => (t.type === 'function' ? [{ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }] : []));
  return {
    model,
    messages: toMessages(o.prompt),
    stream: true,
    think: false,
    // 넘치면 잘라 내지 말고 실패한다(시스템 지시·도구 정의가 조용히 빠지지 않게).
    truncate: false,
    shift: false,
    keep_alive: KEEP_ALIVE,
    ...(tools.length > 0 ? { tools } : {}),
    ...(format === undefined ? {} : { format }),
    options: {
      num_ctx: numCtx,
      ...(o.maxOutputTokens ? { num_predict: o.maxOutputTokens } : {}),
      ...(o.temperature === undefined ? {} : { temperature: o.temperature }),
    },
  };
}

/**
 * 주소(경로의 토큰 포함)는 비밀이다: 오류의 말·`url`·원인 어디에도 담지 않는다. 상태 코드가 없으면 다시 하지 않는다.
 */
const callError = (message: string, statusCode?: number, responseBody?: string) =>
  new APICallError({
    message,
    url: 'ollama:/api/chat',
    requestBodyValues: {},
    ...(statusCode === undefined ? { isRetryable: false } : { statusCode }),
    ...(responseBody === undefined ? {} : { responseBody }),
  });

interface Line {
  error?: string;
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  message?: { content?: string; tool_calls?: Array<{ id?: string; function: { name: string; arguments?: unknown } }> };
}

async function* lines(body: ReadableStream<Uint8Array>): AsyncGenerator<Line> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of body) {
    const all = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = all.pop()!;
    for (const l of all) if (l.trim()) yield JSON.parse(l) as Line;
  }
  if (rest.trim()) yield JSON.parse(rest) as Line;
}

async function* parts(body: ReadableStream<Uint8Array>, model: string): AsyncGenerator<Part> {
  yield { type: 'stream-start', warnings: [] };
  yield { type: 'response-metadata', modelId: model, timestamp: new Date() };
  let text = false;
  let called = false;
  for await (const line of lines(body)) {
    if (line.error) throw callError(`Ollama 응답 오류: ${line.error.slice(0, 200)}`);
    const delta = line.message?.content;
    if (delta) {
      if (!text) yield { type: 'text-start', id: 'text' };
      text = true;
      yield { type: 'text-delta', id: 'text', delta };
    }
    for (const c of line.message?.tool_calls ?? []) {
      called = true;
      yield { type: 'tool-call', toolCallId: c.id || `call_${randomUUID()}`, toolName: c.function.name, input: JSON.stringify(c.function.arguments ?? {}) };
    }
    if (!line.done) {
      // 생각 조각처럼 글도 도구도 없는 줄도 살아 있다는 표시다.
      yield { type: 'raw', rawValue: null };
      continue;
    }
    if (text) yield { type: 'text-end', id: 'text' };
    const unified = line.done_reason === 'length' ? 'length' : called ? 'tool-calls' : 'stop';
    yield {
      type: 'finish',
      finishReason: { unified, raw: line.done_reason },
      usage: {
        inputTokens: { total: line.prompt_eval_count, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: line.eval_count, text: undefined, reasoning: undefined },
      },
    };
  }
}

/** 꺼진 Ollama 앞의 프록시가 주는 상태(토큰이 틀린 404 는 `/api/version` 에서 걸린다). 503(Ollama 의 줄이 참)은 다시 해 본다. */
const PROXY_DOWN = new Set([502, 504]);

function ollamaModel(o: { base: string; model: string; numCtx: number; fetch: typeof globalThis.fetch; probe: typeof globalThis.fetch }): Model {
  // 주소에는 경로가 붙어 있다. `new URL('/api/chat', base)` 는 그 경로를 지우므로 이어 붙인다.
  const chat = `${o.base}/api/chat`;
  const down = (why: string) => callError(`Ollama 에 닿지 않는다(${why})`);
  return {
    specificationVersion: 'v4',
    provider: 'ollama.chat',
    modelId: o.model,
    supportedUrls: {},
    doGenerate: () => {
      throw new Error('Ollama 모델은 스트림으로만 부른다(라우터의 감싸개를 거친다)');
    },
    doStream: async (options) => {
      const signal = options.abortSignal;
      /** fetch 오류에는 주소가 섞일 수 있어 이름만 남긴다. */
      const failed = (e: unknown) => (signal?.aborted ? signal.reason : down((e as Error).name));
      let res: Response;
      try {
        const deadline = AbortSignal.timeout(PROBE_MS);
        const probe = await o.probe(`${o.base}/api/version`, { signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
        await probe.arrayBuffer();
        if (!probe.ok) throw down(`HTTP ${probe.status}`);
        res = await o.fetch(chat, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(requestBody(o.model, o.numCtx, options)), ...(signal ? { signal } : {}) });
      } catch (e) {
        throw APICallError.isInstance(e) ? e : failed(e);
      }
      if (PROXY_DOWN.has(res.status)) throw down(`HTTP ${res.status}`);
      if (!res.ok || !res.body) {
        const body = (await res.text()).replaceAll(o.base, '').slice(0, 500);
        throw callError(`Ollama HTTP ${res.status}: ${body}`, res.status, body);
      }
      const it = parts(res.body, o.model);
      const stream = new ReadableStream<Part>({
        pull: async (c) => {
          const next = await it.next().catch((e: unknown) => {
            throw APICallError.isInstance(e) ? e : failed(e);
          });
          if (next.done) c.close();
          else c.enqueue(next.value);
        },
        // 읽는 중인 생성기는 신호로 끊긴다. 끝나기를 기다리지 않는다.
        cancel: () => void it.return(undefined).catch(() => {}),
      });
      return { stream };
    },
  };
}

/** 줄의 세 단(명세 06 §9): 급함(대화·가벼운 일) > 보통(작업) > 뒤(읽기·정리). */
export type CallPriority = 'urgent' | 'normal' | 'back';

/** 「뒤」가 이만큼 기다리면 「보통」의 끝으로 올린다. */
export const BACK_PROMOTE_MS = 30 * 60_000;

/** 동시 처리 수 상한. 넘는 호출은 줄을 서고, 앞 단이 먼저 나간다. */
export function createGate(limit: number, now: () => number = Date.now) {
  let running = 0;
  type Entry = { enter: () => void; since: number };
  const queues: Record<CallPriority, Entry[]> = { urgent: [], normal: [], back: [] };
  const promote = () => {
    while (queues.back.length > 0 && now() - queues.back[0]!.since >= BACK_PROMOTE_MS) queues.normal.push(queues.back.shift()!);
  };
  const release = () => {
    promote();
    const next = (queues.urgent.shift() ?? queues.normal.shift() ?? queues.back.shift())?.enter;
    // 다음 사람이 있으면 칸을 그대로 넘긴다.
    if (next) next();
    else running -= 1;
  };
  return (priority: CallPriority, signal: AbortSignal | undefined): Promise<() => void> => {
    signal?.throwIfAborted();
    if (running < limit) {
      running += 1;
      return Promise.resolve(release);
    }
    // 이미 오래 기다린 「뒤」는 지금 서는 「보통」보다 앞이다.
    promote();
    return new Promise((resolve, reject) => {
      const enter = () => {
        signal?.removeEventListener('abort', leave);
        resolve(release);
      };
      const entry: Entry = { enter, since: now() };
      const leave = () => {
        // 올려진 뒤일 수 있다.
        const queue = Object.values(queues).find((q) => q.includes(entry))!;
        queue.splice(queue.indexOf(entry), 1);
        reject(signal!.reason);
      };
      signal?.addEventListener('abort', leave, { once: true });
      queues[priority].push(entry);
    });
  };
}

const positive = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

function priorityOf(role: ModelRole, params: Options): CallPriority {
  const asked = params.providerOptions?.pickle;
  return (asked?.priority as CallPriority | undefined) ?? (role === 'light' || asked?.urgent === true ? 'urgent' : 'normal');
}

/** 흐름이 끝나거나 끊기면 줄의 칸을 한 번만 놓는다. */
function released<T>(stream: ReadableStream<T>, release: () => void, signal: AbortSignal | undefined): ReadableStream<T> {
  let held = true;
  const done = () => {
    if (!held) return;
    held = false;
    signal?.removeEventListener('abort', done);
    release();
  };
  signal?.addEventListener('abort', done, { once: true });
  const reader = stream.getReader();
  return new ReadableStream<T>({
    async pull(c) {
      try {
        const next = await reader.read();
        if (!next.done) return c.enqueue(next.value);
        done();
        c.close();
      } catch (e) {
        done();
        c.error(e);
      }
    },
    cancel: (reason) => {
      done();
      return reader.cancel(reason);
    },
  });
}

/** `LOCAL_MODEL_URL` 이 있으면 켜진다. Anthropic API 자격이 있으면 계정을 맡지 않고, 넘침과 개인 정보 읽기만 받는다. */
export const localProvider: ProviderFactory = (env, deps) => {
  const base = env.LOCAL_MODEL_URL?.trim().replace(/\/+$/, '');
  const paidAnthropic = hasPaidAnthropic(env);
  if (!base) return null;
  const probe = deps.fetch ?? patientFetch;
  const fetch = recordingFetch(probe);
  const numCtx = positive(env.LOCAL_MODEL_NUM_CTX, DEFAULT_NUM_CTX);
  const models = { main: env.LOCAL_MODEL_MAIN?.trim() || DEFAULT_LOCAL_MODEL, light: env.LOCAL_MODEL_LIGHT?.trim() || DEFAULT_LOCAL_MODEL };
  const acquire = createGate(positive(env.LOCAL_MODEL_CONCURRENCY, DEFAULT_CONCURRENCY));
  // 줄은 무응답 한도·재시도 감싸개의 바깥이라, 서 있는 동안 한도가 흐르지 않는다.
  const queued = (role: ModelRole): LanguageModelMiddleware => ({
    specificationVersion: 'v4',
    wrapGenerate: async ({ doGenerate, params }) => {
      const release = await acquire(priorityOf(role, params), params.abortSignal);
      try {
        return await doGenerate();
      } finally {
        release();
      }
    },
    wrapStream: async ({ doStream, params }) => {
      const release = await acquire(priorityOf(role, params), params.abortSignal);
      try {
        const streamed = await doStream();
        return { ...streamed, stream: released(streamed.stream, release, params.abortSignal) };
      } catch (e) {
        release();
        throw e;
      }
    },
  });
  return {
    name: 'local',
    serves: () => !paidAnthropic,
    model: (role) => ollamaModel({ base, model: models[role], numCtx, fetch, probe }),
    limits: LIMITS,
    around: queued,
    patience: PATIENCE,
    takesOverflow: true,
  };
};
