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
  version: number;
}

export interface WireScheduleRun {
  id: string;
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
}
