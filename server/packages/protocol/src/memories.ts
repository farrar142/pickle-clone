/** `GET /v1/memories` 의 한 줄(명세 06 §11). */
export interface WireMemory {
  id: string;
  kind: string;
  text: string;
  source: string;
  observedAt: string;
  confirmed: boolean;
  /** 다가오는 일의 날짜(`YYYY-MM-DD`). */
  date?: string;
}

/** 「다가오는 일」은 그 날짜가 지나고 이만큼 뒤 지운다(`expiresAt` = 날짜 + 이 값). */
export const UPCOMING_KEEP_MS = 7 * 24 * 60 * 60_000;
