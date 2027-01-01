// 받아쓰기(명세 15 §5).

/** `POST /v1/dictation/session`. `loading` 은 게이트웨이가 모델을 올리는 중인지다(서버 방식일 때만). */
export interface DictationSession {
  mode: 'server' | 'device';
  maxSeconds: number;
  loading?: boolean;
  /** `WS /v1/dictation/stream` 으로 올리며 중간 글을 받는다(명세 21 §10). */
  stream?: boolean;
}

/** 초당 PCM16 16kHz mono 바이트. */
export const DICTATION_BYTES_PER_SECOND = 32_000;

/** `DICTATION_MAX_SECONDS`. 게이트웨이와 앱이 받는 600초를 넘지 않는다. */
export function dictationMaxSeconds(env: Record<string, string | undefined>): number {
  const asked = Number(env.DICTATION_MAX_SECONDS?.trim() || 300);
  return Number.isInteger(asked) && asked > 0 ? Math.min(asked, 600) : 300;
}

export const DICTATION_LIMITS = {
  /** 이어 올리기를 못 할 때(지난 앱·지난 게이트웨이)의 길이. */
  maxSeconds: 60,
  perMinute: 6,
  /** 한 말에 남기는 받아쓴 구간의 수. */
  maxSpans: 100,
} as const;

export interface DictatedSpan {
  start: number;
  end: number;
}

/** 앱이 보낸 받아쓴 구간 가운데 `text` 안에 있고 겹치지 않는 것. `lead` 는 글 앞에서 잘라 낸 길이다. */
export function dictatedSpans(raw: unknown, text: string, lead = 0): DictatedSpan[] {
  if (!Array.isArray(raw)) return [];
  const spans = raw
    .slice(0, DICTATION_LIMITS.maxSpans)
    .flatMap((v) => {
      const { start, end } = (v ?? {}) as Partial<DictatedSpan>;
      if (!Number.isInteger(start) || !Number.isInteger(end)) return [];
      const span = { start: start! - lead, end: end! - lead };
      return span.start >= 0 && span.start < span.end && span.end <= text.length ? [span] : [];
    })
    .sort((a, b) => a.start - b.start);
  return spans.reduce<DictatedSpan[]>((kept, span) => (span.start >= (kept.at(-1)?.end ?? 0) ? [...kept, span] : kept), []);
}
