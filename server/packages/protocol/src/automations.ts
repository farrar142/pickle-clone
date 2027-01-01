/** `/v1/automations` 의 타입과 저장 꼴(명세 11 §4·§6·§14). */
export type AutomationTriggerType = 'cycle' | 'mail' | 'calendar' | 'web';

/** 평일(월~금)의 정한 시각, 또는 몇 시간마다(2~12). 매일·매주·매달·한 번은 예약이다. */
export type CycleTrigger =
  | { type: 'cycle'; every: 'weekdays'; time: string }
  /** `exceptDays` 는 돌지 않는 요일(0=일 … 6=토). */
  | { type: 'cycle'; every: 'hours'; hours: number; exceptDays?: number[] };

export interface MailTrigger {
  type: 'mail';
  /** 보낸이 이름·주소에서 찾을 낱말. 하나라도 있으면 된다. */
  from: string[];
  /** 뜻 조건. 읽는 모델이 판정한다. */
  about?: string;
  /** 직접 부탁한 결제·병원 주제(알림만). 그 주제의 민감한 메일은 보낸이·제목의 낱말로만 가려 알린다(§7). */
  topics?: MailTopic[];
}

export type MailTopic = 'money' | 'health';

/** `except` 의 낱말이 제목에 있는 일정은 뺀다. */
export type CalendarTrigger = { type: 'calendar'; words: string[]; except?: string[] } & ({ when: 'before'; minutes: number } | { when: 'changed' });

export interface WebTrigger {
  type: 'web';
  url: string;
  watch: 'price' | 'stock' | 'text' | 'items';
  /** `price` 만: 이 값 아래로 내려가면. */
  below?: number;
  /** `price` 만: 이 값 위로 올라가면. `below` 와 함께 두지 않는다. */
  above?: number;
  /** `price` 이고 기준 값이 없을 때만: 내려갈 때만 알린다. 없으면 「바뀌면」(오를 때도). */
  dropOnly?: boolean;
  /** `stock` 만: 매진 좌석·취소표. 짧은 간격으로 보고, 나면 끝난다. */
  seats?: true;
  about?: string;
}

export type AutomationTrigger = CycleTrigger | MailTrigger | CalendarTrigger | WebTrigger;

export type AutomationAction = 'notify' | 'event_card' | 'task';

export interface AutomationOptions {
  repeat: 'once' | 'every';
  ringAtNight: boolean;
  /** 끝나는 때. 사용자가 말했을 때만 있다. 연결 카드의 `until`(부탁을 버리는 때)과 다르다. */
  endsAt?: string;
  /** 멈춘 것을 다시 켤 때, 켠 것을 멈출 때. 한 번만 쓰고 손으로 켜거나 멈추면 지운다. */
  resumeAt?: string;
  pauseAt?: string;
  /** 끝나는 때가 지나 마지막 확인을 기다린다. */
  closing?: true;
  /** 마지막 확인을 마쳤다. */
  checkedLast?: true;
}

export type AutomationState = 'on' | 'paused' | 'ended';
export type AutomationPausedReason = 'user' | 'login' | 'code' | 'human' | 'blocked' | 'robots' | 'gone' | 'unreadable' | 'computer_limit' | 'failures' | 'disconnected' | 'reset';
/** 켜져 있지만 풀릴 때까지 확인하지 않는 까닭. */
export type AutomationWaiting = 'access' | 'reauth' | 'reading_off';

export interface WireAutomation {
  id: string;
  title: string;
  triggerType: AutomationTriggerType;
  /** 한 줄 조건(「평일 09:00」 「면접 메일」). 끝나는 때가 있으면 뒤에 「 · 오후 5:42까지」. */
  condition: string;
  action: AutomationAction;
  instruction: string;
  state: AutomationState;
  pausedReason?: AutomationPausedReason;
  waiting?: AutomationWaiting;
  /** 첫 확인이 아직 끝나지 않았다. */
  checking?: true;
  nextCheckAt: string | null;
  version: number;
  ringAtNight: boolean;
  /** 주기만. */
  cycle?: { every: 'weekdays'; time: string } | { every: 'hours'; hours: number };
  /** `price` 지켜보기만. */
  below?: number;
  above?: number;
  /** 지켜보기만. */
  url?: string;
  /** 지켜보기만. 첫 확인에서 읽은 페이지 이름(「」 안), 없으면 주소의 뒷부분. 바깥 글이라 모델에 넣지 않는다. */
  page?: string;
}

/** `GET /v1/automations`. */
export interface AutomationsResponse {
  automations: WireAutomation[];
}

/** `PATCH /v1/automations/{id}`. 준 것만 바꾼다. */
export interface AutomationPatch {
  version: number;
  state?: 'on' | 'paused';
  instruction?: string;
  ringAtNight?: boolean;
  /** 주기의 시각·간격. 종류(`every`)는 바꿀 수 없다. */
  cycle?: { time: string } | { hours: number };
  below?: number;
  above?: number;
}

export interface WireAutomationRun {
  id: string;
  /** 신호를 적은 때. */
  at: string;
  /** 작업 실행이 있으면 실행 상태, 없으면 신호 상태. */
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** `GET /v1/automations/{id}/runs`. 새것부터. */
export interface AutomationRunsResponse {
  runs: WireAutomationRun[];
}
