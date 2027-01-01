// 자동화의 확인 쪽(메일·일정·웹)이 채우는 자리(명세 11 §5). 확인은 「무엇이 새로 생겼나」만 돌려준다.
// 신호·커서·기준값을 한 트랜잭션에 적고, 말풍선·알림·작업을 잇는 것은 부르는 쪽이 한다.
import type { automations, connections, DbExecutor } from '@pickle/db';
import type { AutomationPausedReason, AutomationWaiting } from '@pickle/protocol';
import type { FeatureDeps } from './feature.js';

export type AutomationRow = typeof automations.$inferSelect;
export type ConnectionRow = typeof connections.$inferSelect;

export interface Signal {
  /** 같은 자동화에서 같은 값은 한 번만 남는다. */
  dedupeKey: string;
  /** 같은 메일 대화처럼, 작업을 하루 한 번만 시작시킬 묶음. */
  threadKey?: string;
  /** 말풍선에 낼 글. 가린 것만 넣는다. 작업에는 넘기지 않는다. */
  summary: string;
  /** 일정 신호의 일정 시각. */
  eventAt?: Date;
  /**
   * `event_card` 만: 일정 제안을 카드로 낸다. 신호를 적은 뒤에 부른다. 바깥 글은 여기에만 담고 저장하지 않는다.
   * 부르기 전에 죽으면 카드 없이 `summary` 알림만 간다.
   */
  card?: () => Promise<void>;
}

/** 자동화 하나를 확인한 결과. */
export interface Checked {
  automationId: string;
  signals: Signal[];
  /** 앞 값·해시. 주면 바꿔 적는다. */
  watchState?: unknown;
  /** 지켜보기가 페이지를 본 방법. */
  method?: 'fetch' | 'computer';
  /** 다음 확인. 안 주면 종류의 기본 간격. */
  nextCheckAt?: Date;
  /** 볼 수 없어 멈춘다. */
  pause?: AutomationPausedReason;
  /** 풀릴 때까지 기다린다. null 이면 풀렸다. */
  waiting?: AutomationWaiting | null;
  /** 지켜보기의 첫 확인에서 읽은 것과 주기. 자동화마다 한 번만 말한다. */
  first?: string;
  /** 이번에는 보지 못했다(칸 없음·비킴). 기준값을 잡지 않는다. */
  notChecked?: true;
}

export interface CheckResult {
  automations: Checked[];
  /** 커서 전진. 신호를 적는 트랜잭션에서 부른다. 신호가 0건이어도 부른다. */
  commit?: (tx: DbExecutor) => Promise<void>;
  /** 그 트랜잭션이 끝난 뒤에 할 일(말풍선·푸시). */
  after?: () => Promise<void>;
}

/**
 * 연결 하나의 메일이나 일정을 확인한다. 그 연결에서 지금 확인할 자동화를 모두 받는다(커서가 연결의 것이다).
 * `baselineAt` 이 빈 자동화는 첫 확인이다: 기준만 잡고 앞의 것은 신호가 아니다.
 * 던지면 커서를 두고 다음에 다시 한다.
 */
export interface ConnectionWatcher {
  trigger: 'mail' | 'calendar';
  check(deps: FeatureDeps, o: { connection: ConnectionRow; automations: AutomationRow[] }): Promise<CheckResult>;
}

/** 이 확인은 작업 컴퓨터가 필요하다: `computer` 큐의 확인 job 에 넘긴다(명세 11 §9). */
export class NeedsComputer extends Error {
  constructor() {
    super('작업 컴퓨터가 필요하다');
    this.name = 'NeedsComputer';
  }
}

/** 지켜보기 하나를 확인한다. 던지면 다음 간격에 다시 한다. */
export interface WebWatcher {
  trigger: 'web';
  check(deps: FeatureDeps, o: { automation: AutomationRow }): Promise<CheckResult>;
}

export type Watcher = ConnectionWatcher | WebWatcher;
