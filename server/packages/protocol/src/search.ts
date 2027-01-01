// 지난 대화 검색과 말풍선 앞뒤 읽기(명세 16 §4).
import type { WireMessage } from './events.js';

export const SEARCH_WORD_MIN = 1;
export const SEARCH_QUERY_MAX = 100;
export const SEARCH_PAGE = 30;
/** `around` 가 앞뒤로 주는 말풍선 수. */
export const AROUND_EACH = 25;

interface SearchHitBase {
  at: string;
  /** 찾은 낱말 앞뒤 한 줄. 긴 숫자와 비밀번호 값은 가린다. */
  snippet: string;
}

export type SearchHit = SearchHitBase &
  (
    | { kind: 'chat'; seq: number; from: 'me' | 'pickle' }
    /** `n` 이 null 이면 용건 자체(인용·별명)에서 찾았다. */
    | { kind: 'peer'; errandId: string; n: number | null; contactId: string | null; contactName: string; from: 'me' | 'peer' }
    /** `line` 이 null 이면 상대 이름·제목에서 찾았다. */
    | { kind: 'phone'; phoneCallId: string; line: number | null; name: string; from: 'pickle' | 'other' | null; inbound?: true }
  );

export interface SearchRequest {
  q: string;
  cursor?: string;
}

export interface SearchResponse {
  results: SearchHit[];
  /** 다음 쪽의 `cursor`. 더 없으면 null. */
  next: string | null;
}

/** `GET /v1/search/days?month=YYYY-MM`. 대화가 있는 날(`YYYY-MM-DD`, 사용자 시간대). */
export interface SearchDaysResponse {
  days: string[];
}

/** `GET /v1/search/days/:date`. */
export interface SearchDayResponse {
  /** 기본 채팅에서 갈 말풍선. 말풍선이 하나도 없으면 null. */
  seq: number | null;
  peer: SearchHit[];
  phone: SearchHit[];
}

/** `GET /v1/messages?around=` · `?after=`. `openCards` 는 그 구간 말풍선의 열린 카드다. */
export interface MessageWindowResponse {
  messages: WireMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
  openCards: Array<{ cardId: string; bundleRef: string; state: unknown; eventSeq: number }>;
  lastEventId: number;
  serverTime: string;
}
