import type { WireMessage } from './events.js';

/** `GET /v1/messages` 의 응답(명세 16 §4). `openCards` 는 그 구간 말풍선의 열린 카드다. */
export interface MessagesWindow {
  messages: WireMessage[];
  hasOlder: boolean;
  hasNewer: boolean;
  openCards: Array<Record<string, unknown>>;
  lastEventId: number;
}

/** 삭제한 계정(401)과 삭제 중인 계정(409)의 오류 코드(명세 16 §7). */
export const ACCOUNT_DELETED = 'account_deleted';
export const ACCOUNT_DELETING = 'account_deleting';
