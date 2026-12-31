// 작업 진행 내역·「한 일」·취소의 와이어 타입(명세 16 §5).
import type { PhoneCallStatus } from './calls.js';

/** 화면의 상태 이름. 대기 중·작업 중·내 확인 필요·취소하는 중·완료·실패·취소됨. */
export type TaskViewStatus = 'queued' | 'running' | 'waiting' | 'cancelling' | 'done' | 'failed' | 'cancelled';

export interface TaskDetail {
  id: string;
  title: string;
  status: TaskViewStatus;
  createdAt: string;
  finishedAt: string | null;
  /** 예약·자동화·피클 부탁에서 시작한 일. */
  origin: { kind: 'schedule' | 'automation' | 'peer'; name: string } | null;
  steps: { label: string; at: string | null }[];
  /** 결과 말풍선이 달린 작업 카드. */
  resultCardId: string | null;
  files: { id: string; name: string }[];
  /** 못 한 까닭. */
  reason: string | null;
  /** 취소해도 남는 것: 이 작업이 올린 전화. */
  keepsCall: boolean;
  /** 지금 브라우저 화면을 열어 볼 수 있다(`GET /v1/tasks/{id}/live-view`). */
  browserView: boolean;
}

export type HistoryItem =
  | { kind: 'task'; id: string; title: string; status: TaskViewStatus; at: string }
  | { kind: 'phone'; id: string; title: string; status: PhoneCallStatus; resultLabel: string | null; at: string };

export interface HistoryPage {
  items: HistoryItem[];
  /** 다음 쪽의 `before`. 없으면 끝이다. */
  next: string | null;
}
