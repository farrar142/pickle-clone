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
  /** 끼어들면 끊긴다. */
  signal: AbortSignal;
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
