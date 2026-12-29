// 받아쓰기(명세 15 §5).

/** `POST /v1/dictation/session`. `loading` 은 게이트웨이가 모델을 올리는 중인지다(서버 방식일 때만). */
export interface DictationSession {
  mode: 'server' | 'device';
  maxSeconds: number;
  loading?: boolean;
}

export const DICTATION_LIMITS = {
  maxSeconds: 60,
  /** 60초 PCM16 16kHz 는 1.9MB 다. */
  maxBytes: 2 * 1024 * 1024,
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
