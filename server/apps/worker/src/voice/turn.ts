// 통화 차례(명세 07 §4·§6·§7, #513). 음성 에이전트(#511)는 이 모양만 부른다.
import type { Redis } from 'ioredis';
import type { ModelRouter } from '@pickle/agent';
import type { Db } from '@pickle/db';
import type { Queues } from '@pickle/queues';

export interface CallTurnDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  router: ModelRouter;
  queues: Queues;
}

export interface CallTurnInput {
  userId: string;
  callId: string;
  /** 받아 적은 한 말. */
  text: string;
  /** 끼어들거나 말이 이어 붙으면 끊긴다. */
  signal: AbortSignal;
  /**
   * 말이 확정되면(이어 붙이기 기다림 1.5초가 지나거나 첫 소리가 나면) 저장한 사용자 말풍선의 id, 버려지면 거절된다.
   * 도구는 이것을 기다린 뒤에 실행한다. 말풍선(`call:{callId}:{n}`·`…:reply`)은 음성 에이전트가 저장한다.
   */
  confirmed: Promise<string>;
}

/** 답을 문장 단위로 흘려 낸다. */
export type CallTurn = (input: CallTurnInput) => AsyncIterable<string>;

export const FIXED_REPLY = '네, 듣고 있어요.';

export function createCallTurn(deps: CallTurnDeps): CallTurn {
  void deps;
  return async function* () {
    yield FIXED_REPLY;
  };
}
