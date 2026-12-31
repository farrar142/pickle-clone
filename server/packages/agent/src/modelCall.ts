import { AsyncLocalStorage } from 'node:async_hooks';
import { energyOf, loadUsageSettings } from '@pickle/protocol';
import type { LanguageModelMiddleware } from 'ai';
import { currentCharge } from './usage.js';

/**
 * 모델 호출 한 번의 한도·재시도·기록. 응답을 조각(스트림)으로 받아, 정한 시간 동안 아무 조각도 없으면 끊고 같은 호출을 다시 한다.
 * 부르는 쪽(`generateText`)은 다 받은 응답만 보므로 끊긴 응답의 도구 호출은 밖으로 나가지 않는다.
 */

export interface ModelCallLimits {
  /** 보낸 뒤 첫 조각까지(토큰 교환 시간 포함). */
  firstChunkMs: number;
  /** 조각과 조각 사이(ping 도 조각이다). */
  idleMs: number;
  attempts: number;
}

/** 작업 5분·대화 차례 60초·채팅 답 판정 10초 안에 다시 해 볼 수 있는 값. */
export const MODEL_CALL_LIMITS: Readonly<Record<'main' | 'light', ModelCallLimits>> = {
  main: { firstChunkMs: 15_000, idleMs: 30_000, attempts: 3 },
  light: { firstChunkMs: 5_000, idleMs: 10_000, attempts: 3 },
};

/** 다시 해도 응답을 끝까지 받지 못했다. */
export class ModelTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ModelTimeoutError';
  }
}

/** 시도 하나의 기록. 내용(말·도구 입력)은 담지 않는다. 시각은 시도를 시작한 때부터의 ms. */
export interface AttemptRecord {
  /** 요청이 나간 때. 늦으면 토큰 교환을 기다린 것이다. 없으면 나가지도 못했다. */
  sentMs?: number;
  /** 응답 머리를 받은 때. 없으면 서버가 아무것도 안 보냈다. */
  headersMs?: number;
  firstChunkMs?: number;
  requestId?: string;
  ms?: number;
  /** 공급자가 알려 준 토큰 수. 아무것도 못 받았으면 없다. */
  usage?: TokenUsage;
  /** 끝까지 받지 못한 까닭. */
  failure?: 'first_chunk_timeout' | 'idle_timeout' | 'interrupted' | 'aborted' | 'error';
}

/** 토큰 수. 공급자가 주지 않은 값은 0 이 아니라 null 이다. `inputTokens` 는 캐시에서 읽고 쓴 것까지 합친 입력이다. */
export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
}

const USAGE_KEYS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'] as const;
const count = (v: unknown): number | null => (typeof v === 'number' ? v : null);

/** 응답 조각에서 토큰 수를 읽어 시도 기록에 둔다. */
function noteUsage(record: AttemptRecord, part: unknown): void {
  const p = part as {
    type: string;
    kind?: string;
    finishReason?: { unified: string };
    usage?: { inputTokens?: { total?: number; cacheRead?: number; cacheWrite?: number }; outputTokens?: { total?: number }; raw?: Record<string, unknown> };
    providerMetadata?: { anthropic?: { usage?: Record<string, unknown> } };
  };
  if (p.type === 'custom' && p.kind === 'anthropic.message_start') {
    // 끝까지 받지 못해도 입력은 셈에 들어간다. 이때의 출력 수는 시작 값이라 적지 않는다.
    const raw = p.providerMetadata?.anthropic?.usage;
    if (!raw) return;
    const read = count(raw.cache_read_input_tokens);
    const write = count(raw.cache_creation_input_tokens);
    const input = count(raw.input_tokens);
    record.usage = { inputTokens: input === null ? null : input + (read ?? 0) + (write ?? 0), outputTokens: null, cacheReadTokens: read, cacheWriteTokens: write };
  }
  if (p.type !== 'finish' || !p.usage || p.finishReason?.unified === 'interrupted') return;
  const { inputTokens, outputTokens, raw } = p.usage;
  // AI SDK 는 원본에 없는 캐시 수를 0 으로 채운다. 원본이 있으면 원본을 본다.
  record.usage = {
    inputTokens: count(inputTokens?.total),
    outputTokens: count(outputTokens?.total),
    cacheReadTokens: count(raw ? (raw.cache_read_input_tokens ?? raw.cachedContentTokenCount) : inputTokens?.cacheRead),
    cacheWriteTokens: count(raw ? raw.cache_creation_input_tokens : inputTokens?.cacheWrite),
  };
}

/** 시도들의 합(다시 한 호출도 토큰이 든다). 어느 시도에도 없는 값은 null. */
function totalUsage(tries: AttemptRecord[]): TokenUsage {
  const total: TokenUsage = { inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null };
  for (const { usage } of tries) {
    for (const key of USAGE_KEYS) {
      const v = usage?.[key] ?? null;
      if (v !== null) total[key] = (total[key] ?? 0) + v;
    }
  }
  return total;
}

const purposeContext = new AsyncLocalStorage<string>();

/** [run] 안의 모델 호출 기록에 쓰임(채팅·작업 등)을 적는다. 안쪽에서 다시 정하면 안쪽 값이다. */
export function withModelPurpose<T>(purpose: string, run: () => T): T {
  return purposeContext.run(purpose, run);
}

interface AttemptContext {
  startedAt: number;
  record: AttemptRecord;
}

const attemptContext = new AsyncLocalStorage<AttemptContext>();

/** 모델 API 로 나가는 fetch 를 감싸 지금 시도의 보낸 때·응답 머리·요청 번호를 적는다. */
export function recordingFetch(base: typeof globalThis.fetch): typeof globalThis.fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const ctx = attemptContext.getStore();
    if (ctx) ctx.record.sentMs = Date.now() - ctx.startedAt;
    const res = await base(input, init);
    if (ctx) {
      ctx.record.headersMs = Date.now() - ctx.startedAt;
      const id = res.headers.get('request-id');
      if (id) ctx.record.requestId = id.slice(0, 100);
    }
    return res;
  }) as typeof globalThis.fetch;
}

/** 시간이 다 됐거나 부른 쪽이 끊으면 거절하는 약속 하나. `arm` 할 때마다 시계를 다시 잰다. */
function watchdog(outer: AbortSignal | undefined) {
  const abort = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  let fail: (e: unknown) => void = () => {};
  const tripped = new Promise<never>((_, reject) => {
    fail = (e) => {
      clearTimeout(timer);
      reject(e);
      abort.abort(e);
    };
  });
  tripped.catch(() => {});
  const onAbort = () => fail(outer!.reason);
  if (outer?.aborted) onAbort();
  else outer?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: abort.signal,
    arm(ms: number, reason: NonNullable<AttemptRecord['failure']>) {
      clearTimeout(timer);
      timer = setTimeout(() => fail(new Silence(reason)), ms);
    },
    race: <T>(p: PromiseLike<T>): Promise<T> => Promise.race([tripped, p]),
    stop() {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onAbort);
    },
  };
}

class Silence extends Error {
  constructor(readonly reason: NonNullable<AttemptRecord['failure']>) {
    super(reason);
  }
}

type Generate = NonNullable<LanguageModelMiddleware['wrapGenerate']>;
type Model = Parameters<Generate>[0]['model'];
type CallOptions = Parameters<Generate>[0]['params'];
type GenerateResult = Awaited<ReturnType<Generate>>;
type StreamPart = Awaited<ReturnType<Model['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;

/** 스트림 조각을 `doGenerate` 결과 꼴로 모은다. */
function collector() {
  const content: Array<Record<string, unknown>> = [];
  const open = new Map<string, Record<string, unknown>>();
  let warnings: unknown[] = [];
  let response: Record<string, unknown> = {};
  let finish: { finishReason: GenerateResult['finishReason']; usage: GenerateResult['usage']; providerMetadata?: unknown } | undefined;
  return {
    add(part: StreamPart) {
      const p = part as unknown as Record<string, unknown> & { type: string; id?: string; delta?: string; providerMetadata?: Record<string, object> };
      switch (p.type) {
        case 'stream-start':
          warnings = p.warnings as unknown[];
          return;
        case 'response-metadata':
          response = { id: p.id, modelId: p.modelId, timestamp: p.timestamp };
          return;
        case 'text-start':
        case 'reasoning-start': {
          const block: Record<string, unknown> = { type: p.type.slice(0, -'-start'.length), text: '', ...(p.providerMetadata ? { providerMetadata: p.providerMetadata } : {}) };
          open.set(p.id!, block);
          content.push(block);
          return;
        }
        case 'text-delta':
        case 'reasoning-delta':
        case 'text-end':
        case 'reasoning-end': {
          const block = open.get(p.id!);
          if (!block) return;
          block.text = `${block.text as string}${p.delta ?? ''}`;
          // 생각 블록의 서명은 뒤 조각의 메타데이터로 온다. 버리면 다음 호출에 그 블록을 돌려보낼 수 없다.
          for (const [provider, meta] of Object.entries(p.providerMetadata ?? {})) {
            const before = (block.providerMetadata ?? {}) as Record<string, object>;
            block.providerMetadata = { ...before, [provider]: { ...before[provider], ...meta } };
          }
          return;
        }
        case 'finish':
          finish = p as unknown as typeof finish;
          return;
        case 'custom':
          if (p.kind !== 'anthropic.message_start') content.push(p);
          return;
        case 'tool-call':
        case 'tool-result':
        case 'tool-approval-request':
        case 'file':
        case 'reasoning-file':
        case 'source':
          content.push(p);
          return;
        default:
          return; // ping·raw·tool-input-*: 살아 있다는 표시일 뿐이다.
      }
    },
    result(): GenerateResult | null {
      // 끝 표시 없이 닫힌 스트림은 덜 받은 것이다(`interrupted` 는 AI SDK 가 그런 스트림에 붙이는 값).
      if (!finish || (finish.finishReason.unified as string) === 'interrupted') return null;
      return {
        content,
        finishReason: finish.finishReason,
        usage: finish.usage,
        warnings,
        response,
        ...(finish.providerMetadata ? { providerMetadata: finish.providerMetadata } : {}),
      } as unknown as GenerateResult;
    },
  };
}

/** Anthropic 꼴이 아닌 공급자에게는 Anthropic 전용 옵션을 만들지 않는다. */
function callOptions(model: Model, params: CallOptions, abortSignal: AbortSignal): CallOptions {
  return {
    ...params,
    abortSignal,
    ...(model.provider.startsWith('anthropic') ? { providerOptions: { ...params.providerOptions, anthropic: { ...params.providerOptions?.anthropic, includePings: true } } } : {}),
  };
}

/** 내용이 실린 조각. 이것이 나가기 전까지는 같은 호출을 다시 할 수 있다. */
const CONTENT_PARTS = new Set(['text-delta', 'reasoning-delta', 'tool-input-start', 'tool-call', 'file', 'source', 'finish']);

/**
 * 흘려받는 시도 하나. 첫 내용 조각까지 모은 뒤 흐름을 돌려준다(그 전의 조용함은 던져서 다시 건다).
 * 그 뒤의 조용함·끊김은 흐름의 오류다. `done` 은 흐름이 끝날 때 한 번 부른다.
 */
async function openStream(model: Model, params: CallOptions, limits: ModelCallLimits, record: AttemptRecord, done: (error: unknown) => Promise<void>): Promise<Awaited<ReturnType<Model['doStream']>>> {
  const startedAt = Date.now();
  const dog = watchdog(params.abortSignal);
  let reader: ReadableStreamDefaultReader<StreamPart> | undefined;
  let finished = false;
  const fail = (e: unknown): void => {
    record.failure = params.abortSignal?.aborted ? 'aborted' : e instanceof Silence ? e.reason : 'error';
  };
  const stop = () => {
    record.ms = Date.now() - startedAt;
    dog.stop();
    void reader?.cancel().catch(() => {});
  };
  const read = async (): Promise<StreamPart | null> => {
    const next = await dog.race(reader!.read());
    if (next.done) {
      if (!finished) throw new Silence('interrupted');
      return null;
    }
    const { type } = next.value as { type: string };
    if (type !== 'stream-start') {
      record.firstChunkMs ??= Date.now() - startedAt;
      dog.arm(limits.idleMs, 'idle_timeout');
    }
    if (type === 'error') throw (next.value as { error: unknown }).error;
    noteUsage(record, next.value);
    if (type === 'finish') finished = true;
    return next.value;
  };
  const head: StreamPart[] = [];
  let streamed: Awaited<ReturnType<Model['doStream']>>;
  try {
    dog.arm(limits.firstChunkMs, 'first_chunk_timeout');
    streamed = await dog.race(attemptContext.run({ startedAt, record }, () => model.doStream(callOptions(model, params, dog.signal))));
    reader = streamed.stream.getReader() as ReadableStreamDefaultReader<StreamPart>;
    for (;;) {
      const part = await read();
      if (!part) break;
      head.push(part);
      if (CONTENT_PARTS.has((part as { type: string }).type)) break;
    }
  } catch (e) {
    fail(e);
    stop();
    throw e;
  }
  let closed = false;
  const close = async (error: unknown): Promise<void> => {
    if (closed) return;
    closed = true;
    stop();
    await done(error);
  };
  const stream = new ReadableStream<StreamPart>({
    async pull(c) {
      try {
        const part = head.shift() ?? (await read());
        if (part) return c.enqueue(part);
        await close(undefined);
        c.close();
      } catch (e) {
        fail(e);
        await close(e);
        c.error(e instanceof Silence ? new ModelTimeoutError(`모델 응답이 끝까지 오지 않았다(${e.reason})`) : e);
      }
    },
    cancel: () => {
      if (!finished) record.failure = 'aborted';
      return close(finished ? undefined : new Error('cancelled'));
    },
  });
  return { ...streamed, stream: stream as typeof streamed.stream };
}

/** 시도 하나. 다 받으면 결과, 아니면 던진다(`record` 에는 어느 쪽이든 적는다). */
async function attempt(model: Model, params: CallOptions, limits: ModelCallLimits, record: AttemptRecord): Promise<GenerateResult> {
  const startedAt = Date.now();
  const dog = watchdog(params.abortSignal);
  let reader: ReadableStreamDefaultReader<StreamPart> | undefined;
  try {
    dog.arm(limits.firstChunkMs, 'first_chunk_timeout');
    const opening = attemptContext.run({ startedAt, record }, () => model.doStream(callOptions(model, params, dog.signal)));
    const streamed = await dog.race(opening);
    reader = streamed.stream.getReader() as ReadableStreamDefaultReader<StreamPart>;
    const out = collector();
    for (;;) {
      const { done, value } = await dog.race(reader.read());
      if (done) break;
      if ((value as { type: string }).type !== 'stream-start') {
        record.firstChunkMs ??= Date.now() - startedAt;
        dog.arm(limits.idleMs, 'idle_timeout');
      }
      if ((value as { type: string }).type === 'error') throw (value as { error: unknown }).error;
      noteUsage(record, value);
      out.add(value);
    }
    const result = out.result();
    if (!result) throw new Silence('interrupted');
    return { ...result, response: { ...result.response, ...(streamed.response?.headers ? { headers: streamed.response.headers } : {}) } };
  } catch (e) {
    record.failure = params.abortSignal?.aborted ? 'aborted' : e instanceof Silence ? e.reason : 'error';
    throw e;
  } finally {
    record.ms = Date.now() - startedAt;
    dog.stop();
    void reader?.cancel().catch(() => {});
  }
}

export interface ModelCallOptions {
  role: 'main' | 'light';
  limits?: ModelCallLimits;
  /** 구조화 로그 한 줄. */
  log?: (line: string) => void;
}

/**
 * 다시 하는 것은 조용해졌거나 덜 받은 경우와 스트림 도중의 일시 오류다.
 * HTTP·연결 오류는 AI SDK 의 재시도에 맡긴다(겹쳐 세지 않는다).
 */
export function modelCallMiddleware({ role, limits = MODEL_CALL_LIMITS[role], log = console.log }: ModelCallOptions): LanguageModelMiddleware {
  /** 한 호출의 시도들. `once` 는 시도 하나이고, `write` 는 끝에 한 번 부른다. */
  const retrying = async <T>(modelId: string, once: (record: AttemptRecord, write: (error: unknown) => Promise<void>) => Promise<T>): Promise<T> => {
    const startedAt = Date.now();
    const tries: AttemptRecord[] = [];
    // 흘려받는 호출은 끝이 부른 쪽 밖에서 올 수 있어 시작할 때 읽어 둔다.
    const purpose = purposeContext.getStore() ?? null;
    const charge = currentCharge(purpose);
    const write = async (error: unknown): Promise<void> => {
      const last = tries.at(-1)!;
      const outcome = error === undefined ? 'ok' : last.failure === 'aborted' ? 'aborted' : last.failure === 'first_chunk_timeout' || last.failure === 'idle_timeout' || last.failure === 'interrupted' ? 'timeout' : 'error';
      log(JSON.stringify({ level: outcome === 'ok' ? 'info' : 'error', event: 'model_call', role, purpose, model: modelId, ...totalUsage(tries), outcome, attempts: tries.length, elapsedMs: Date.now() - startedAt, firstChunkMs: last.firstChunkMs ?? null, requestId: last.requestId ?? null, tries }));
      if (!charge) return;
      // 셈이 실패해도 호출의 결과는 그대로다.
      try {
        await charge(energyOf(totalUsage(tries), modelId, role, loadUsageSettings(process.env).weights));
      } catch (e) {
        log(JSON.stringify({ level: 'error', event: 'usage_charge_failed', error: e instanceof Error ? e.name : 'unknown' }));
      }
    };
    for (;;) {
      const record: AttemptRecord = {};
      tries.push(record);
      try {
        return await once(record, write);
      } catch (e) {
        const midStream = record.firstChunkMs !== undefined && (e as { isRetryable?: unknown } | null)?.isRetryable === true;
        const retry = record.failure !== 'aborted' && (e instanceof Silence || midStream);
        if (retry && tries.length < limits.attempts) continue;
        await write(e);
        if (e instanceof Silence) throw new ModelTimeoutError(`모델 응답을 ${tries.length}번 모두 받지 못했다(${e.reason})`);
        throw e;
      }
    }
  };
  return {
    specificationVersion: 'v4',
    wrapGenerate: ({ model, params }) =>
      retrying(model.modelId, async (record, write) => {
        const result = await attempt(model, params, limits, record);
        await write(undefined);
        return result;
      }),
    wrapStream: ({ model, params }) => retrying(model.modelId, (record, write) => openStream(model, params, limits, record, write)),
  };
}
