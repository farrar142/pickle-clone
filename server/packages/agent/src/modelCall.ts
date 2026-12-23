import { AsyncLocalStorage } from 'node:async_hooks';
import type { LanguageModelMiddleware } from 'ai';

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
  /** 끝까지 받지 못한 까닭. */
  failure?: 'first_chunk_timeout' | 'idle_timeout' | 'interrupted' | 'aborted' | 'error';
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

/** 시도 하나. 다 받으면 결과, 아니면 던진다(`record` 에는 어느 쪽이든 적는다). */
async function attempt(model: Model, params: CallOptions, limits: ModelCallLimits, record: AttemptRecord): Promise<GenerateResult> {
  const startedAt = Date.now();
  const dog = watchdog(params.abortSignal);
  let reader: ReadableStreamDefaultReader<StreamPart> | undefined;
  try {
    dog.arm(limits.firstChunkMs, 'first_chunk_timeout');
    const opening = attemptContext.run({ startedAt, record }, () =>
      model.doStream({
        ...params,
        abortSignal: dog.signal,
        // Anthropic 꼴이 아닌 공급자에게는 Anthropic 전용 옵션을 만들지 않는다.
        ...(model.provider.startsWith('anthropic') ? { providerOptions: { ...params.providerOptions, anthropic: { ...params.providerOptions?.anthropic, includePings: true } } } : {}),
      }),
    );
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
  return {
    specificationVersion: 'v4',
    wrapGenerate: async ({ model, params }) => {
      const startedAt = Date.now();
      const tries: AttemptRecord[] = [];
      const write = (outcome: 'ok' | 'timeout' | 'aborted' | 'error') => {
        const last = tries.at(-1)!;
        log(JSON.stringify({ level: outcome === 'ok' ? 'info' : 'error', event: 'model_call', role, model: model.modelId, outcome, attempts: tries.length, elapsedMs: Date.now() - startedAt, firstChunkMs: last.firstChunkMs ?? null, requestId: last.requestId ?? null, tries }));
      };
      for (;;) {
        const record: AttemptRecord = {};
        tries.push(record);
        try {
          const result = await attempt(model, params, limits, record);
          write('ok');
          return result;
        } catch (e) {
          const midStream = record.firstChunkMs !== undefined && (e as { isRetryable?: unknown } | null)?.isRetryable === true;
          const retry = record.failure !== 'aborted' && (e instanceof Silence || midStream);
          if (retry && tries.length < limits.attempts) continue;
          write(record.failure === 'aborted' ? 'aborted' : e instanceof Silence ? 'timeout' : 'error');
          if (e instanceof Silence) throw new ModelTimeoutError(`모델 응답을 ${tries.length}번 모두 받지 못했다(${e.reason})`);
          throw e;
        }
      }
    },
  };
}
