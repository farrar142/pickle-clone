/** 사람을 기다리려 멈추는 자리. 그래프가 멈춘 뒤 job 이 열고 `pause` 노드가 잇는다. */
import type { Db } from '@pickle/db';
import type { ResumeState } from '@pickle/core/task/permission.js';
import type { Step } from './route.js';
import type { ToolResults } from './state.js';

/** 카드를 여는 길. `keep` 은 대기에 남길 것(체크포인트)을 적는 법이다. */
export interface WaitIo {
  db: Db;
  keep: () => Promise<void>;
}

export type Opening =
  | { refused: string; limit?: boolean }
  | {
      requestId: string;
      /** 컨테이너를 쥐고 답을 기다린다. 낸 함수가 답을 잇는다. null 이면 job 을 끝낸다(작업은 대기에 남거나 닫혔다). */
      hold: () => Promise<(() => Promise<Step>) | null>;
    };

export interface Pause {
  kind: 'card' | 'pc' | 'takeover';
  callId: string;
  /** 같은 응답의 다른 호출 결과와, PC 를 기다리며 내려놓은 호출. */
  others: ToolResults;
  pc?: ResumeState['pc'];
  open: (io: WaitIo) => Promise<Opening>;
  /** 열 수 없었다. `error` 는 모델에 줄 글이다. */
  refused: (error: string, limit: boolean) => Promise<Step>;
}
