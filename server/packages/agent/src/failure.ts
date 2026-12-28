import { FederationError } from './federation.js';

/** 로그 한 줄에 남기는 실패 모양. 토큰·secret·요청 본문은 담지 않는다. */
export interface FailureInfo {
  /** `token_exchange`(발급자 JWT 받기·Anthropic 교환)·`messages`(모델 호출)·`internal`(그 밖). */
  stage: string;
  status?: number;
  errorType?: string;
  errorMessage?: string;
  requestId?: string;
  /** 요청한 주소의 호스트(토큰 교환 실패에만). */
  host?: string;
  /** 우리 쪽 오류 요약(`신원 발급자 거부(HTTP 400)` 같은, 비밀 없는 문장). */
  summary?: string;
  errorName: string;
}

const clip = (v: unknown, n = 300): string | undefined => (typeof v === 'string' && v ? v.slice(0, n) : undefined);

function fromResponseBody(raw: unknown): { errorType?: string; errorMessage?: string } {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try {
      v = JSON.parse(raw);
    } catch {
      return { errorMessage: clip(raw) as string };
    }
  }
  const err = v && typeof v === 'object' ? (v as { error?: unknown }).error : undefined;
  if (err && typeof err === 'object') {
    const e = err as { type?: unknown; message?: unknown };
    return { ...(clip(e.type, 64) ? { errorType: clip(e.type, 64)! } : {}), ...(clip(e.message) ? { errorMessage: clip(e.message)! } : {}) };
  }
  return {};
}

/** 대화 차례·모델 호출에서 잡힌 오류를 단계·HTTP 상태·Anthropic 오류 type/message·요청 id 로 풀어 놓는다. */
export function describeFailure(e: unknown): FailureInfo {
  if (e instanceof FederationError) {
    return { stage: e.stage, ...(e.status !== undefined ? { status: e.status } : {}), ...e.detail, summary: e.message, errorName: e.name };
  }
  // AI SDK 의 재시도 감싸개: 마지막 실패를 본다.
  const last = (e as { lastError?: unknown } | null)?.lastError;
  if (last && typeof last === 'object') return describeFailure(last);
  if (e && typeof e === 'object') {
    const a = e as { name?: unknown; message?: unknown; statusCode?: unknown; responseBody?: unknown; responseHeaders?: unknown; data?: unknown };
    if (typeof a.statusCode === 'number') {
      const h = a.responseHeaders && typeof a.responseHeaders === 'object' ? (a.responseHeaders as Record<string, string>) : {};
      const parsed = fromResponseBody(a.data ?? a.responseBody);
      const rid = clip(h['request-id'] ?? h['x-request-id'], 100);
      return {
        stage: 'messages',
        status: a.statusCode,
        ...parsed,
        ...(!parsed.errorMessage && clip(a.message) ? { errorMessage: clip(a.message)! } : {}),
        ...(rid ? { requestId: rid } : {}),
        errorName: clip(a.name, 64) ?? 'Error',
      };
    }
  }
  const err = e instanceof Error ? e : null;
  return { stage: 'internal', errorName: err?.name ?? 'Error', errorMessage: clip(err?.message ?? String(e)) as string };
}

/** 다시 말해도 같은 오류다: 크레딧·요청 거절(400), 인증(401·403), 없는 모델(404). */
export const isUnavailable = (e: unknown): boolean => [400, 401, 403, 404].includes(describeFailure(e).status ?? 0);

/** 구조화 로그 한 줄(JSON). `event` 로 거른다. */
export function logFailure(event: string, ctx: Record<string, unknown>, e: unknown, out: (line: string) => void = console.error): FailureInfo {
  const info = describeFailure(e);
  out(JSON.stringify({ level: 'error', event, ...ctx, ...info }));
  return info;
}

/**
 * 전화의 로그: 예외는 종류와 코드만 남긴다. 예외 글에는 번호와 통화 글이 섞일 수 있다(질의 실패의 매개변수 등).
 */
export function errorKind(e: unknown): { error: string; code?: string | number } {
  const a = (e ?? {}) as { name?: unknown; code?: unknown; statusCode?: unknown; cause?: { code?: unknown } };
  const short = (v: unknown) => (typeof v === 'number' || (typeof v === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(v)) ? v : undefined);
  const code = short(a.code) ?? short(a.cause?.code) ?? short(a.statusCode);
  return { error: short(a.name)?.toString() ?? 'Error', ...(code === undefined ? {} : { code }) };
}

export function logErrorKind(event: string, ctx: Record<string, unknown>, e: unknown, out: (line: string) => void = console.error): void {
  out(JSON.stringify({ level: 'error', event, ...ctx, ...errorKind(e) }));
}
