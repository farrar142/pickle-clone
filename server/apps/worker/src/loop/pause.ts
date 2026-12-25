/**
 * 사람을 기다리려 멈추는 자리. 여는 것·쥐고 기다리는 것·답을 잇는 것을 갈라 두 엔진이 같이 쓴다: loop 는 그 자리에서
 * 차례로 돌고([waitHere]), graph 는 멈춘 뒤 job 이 열고 `pause` 노드가 잇는다.
 */
import type { Db } from '@pickle/db';
import type { ResumeState } from '../permission.js';
import type { Step } from './route.js';
import type { ToolResults } from './state.js';

/** 카드를 여는 길. `keep` 은 대기에 남길 것을 적는 법이고, 없으면 `tasks.resume` 에 적는다. */
export interface WaitIo {
  db: Db;
  keep?: () => Promise<void>;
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

export async function waitHere(db: Db, p: Pause): Promise<Step> {
  const opened = await p.open({ db });
  if ('refused' in opened) return p.refused(opened.refused, opened.limit === true);
  const resume = await opened.hold();
  return resume ? resume() : 'end';
}
