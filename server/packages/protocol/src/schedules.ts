/** `/v1/schedules` 의 타입(명세 06 §11). */
export type ScheduleKind = 'task' | 'briefing' | 'check_reply' | 'reminder';
export type ScheduleState = 'on' | 'paused' | 'ended';

export interface WireSchedule {
  id: string;
  kind: ScheduleKind;
  madeBy: 'user' | 'pickle';
  title: string;
  instruction: string;
  rule: Record<string, unknown>;
  nextAt: string | null;
  state: ScheduleState;
  /** 사용자가 멈춘 것이 아닐 때만: `reset` 은 비밀번호를 다시 정해 멈췄다(명세 09 §5). */
  pausedReason?: 'reset' | 'proactive';
  version: number;
  /** 브리핑만: 오늘 것은 이미 보냈다. */
  sentToday?: true;
}

export interface WireScheduleRun {
  id: string;
  status: string;
  /** 예정된 때. 시작하지 못한 실행(건너뜀·놓침)은 이것만 있다. */
  scheduledAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** `GET /v1/schedules`. */
export interface SchedulesResponse {
  /** 연결 기능이 꺼진 배포만 싣는다. 앱은 예약 화면으로 가는 줄을 내지 않는다. */
  disabled?: true;
  schedules: WireSchedule[];
}

/** `GET /v1/schedules/{id}/runs`. 새것부터. */
export interface ScheduleRunsResponse {
  runs: WireScheduleRun[];
}
