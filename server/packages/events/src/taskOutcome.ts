/**
 * 작업 하나가 지금 어떤 상태인지 정하는 곳. 「한 일」과 진행 알림(명세 20 §3)이 같이 쓴다.
 * `declined` 는 그만두라는 답으로 하지 않고 끝난 일이다: 작업 상태는 `succeeded` 그대로라 카드 상태로 가른다.
 * 「한 일」은 `cancelled` 로, 진행 알림은 `removed`(그만두기처럼 지운다)로 옮겨 쓴다. 막혀서 못 한 것(`unable`)은 `failed` 다.
 */
import type { TaskViewStatus } from '@pickle/protocol';

export type TaskOutcome = TaskViewStatus | 'declined';

export interface OutcomeTask {
  status: string;
  errorCode: string | null;
  cancelRequestedAt?: Date | null;
  cancelledAt: Date | null;
}

export function taskOutcome(t: OutcomeTask, card: { declined?: boolean; unable?: boolean } | null | undefined): TaskOutcome {
  if (t.cancelledAt) return 'cancelled';
  // 끝났지만 까닭이 적힌 것은 하지 못했거나 일부만 한 것이다.
  if (t.status === 'succeeded') return t.errorCode || card?.unable ? 'failed' : card?.declined ? 'declined' : 'done';
  if (t.status === 'failed') return 'failed';
  if (t.cancelRequestedAt) return 'cancelling';
  if (t.status === 'running') return 'running';
  return t.status === 'awaiting_permission' ? 'waiting' : 'queued';
}
