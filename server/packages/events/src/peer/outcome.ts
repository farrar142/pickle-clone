// 끝난 용건의 결과 말. 채팅 카드(worker)와 용건 화면·연락처 상세(api)가 같은 말을 쓴다(명세 05 §10 결과 표).
import type { ClosedReason, PeerResultKind } from '@pickle/protocol';
import type { peerProposals } from '@pickle/db';

type Proposal = typeof peerProposals.$inferSelect;

export const NOT_AGREED_TEXT = '약속이 잡히지 않았어요';
export const CANCELLED_APPOINTMENT_TEXT = '취소한 약속';
export const DECLINED_ACTION_TEXT = '하지 않기로 했어요';

export interface PeerOutcome {
  text: string;
  kind: PeerResultKind;
}

export function peerOutcome(v: {
  side: 'requester' | 'responder';
  closedReason: ClosedReason | null;
  /** 마지막 확인. `status` 는 이 사람에게 보이는 값이다. */
  proposal: { kind: Proposal['kind']; status: Proposal['status']; myAnswer: Proposal['requesterAnswer'] } | null;
}): PeerOutcome | null {
  const p = v.proposal;
  const mine = v.side === 'requester';
  const no = (text: string): PeerOutcome => ({ text, kind: 'no' });
  if (p?.status === 'cancelled') return no(CANCELLED_APPOINTMENT_TEXT);
  // 부탁의 거절은 양쪽에 같은 말이다.
  if (v.closedReason === 'declined' && p?.kind === 'action' && p.status === 'rejected') return no(DECLINED_ACTION_TEXT);
  // 내가 승인해 둔 약속이 다른 까닭으로 끝났다.
  const lost = p?.kind === 'appointment' && p.myAnswer === 'approve' && p.status !== 'agreed';
  const unless = (outcome: PeerOutcome): PeerOutcome => (lost ? no(NOT_AGREED_TEXT) : outcome);
  switch (v.closedReason) {
    case 'agreed':
      if (p?.kind === 'action') return { text: mine ? '맡아서 하기로 했어요' : '부탁을 맡았어요', kind: 'ok' };
      return { text: '약속이 잡혔어요', kind: 'ok' };
    case 'done':
      return unless({ text: '이야기를 마쳤어요', kind: 'answered' });
    case 'cancelled':
      return mine ? no('그만뒀어요') : unless(no('상대가 이야기를 마쳤어요'));
    case 'declined':
      return mine ? unless(no('상대가 이야기를 마쳤어요')) : no('그만뒀어요');
    case 'expired':
      return unless({ text: '답이 없어 그만 기다릴게요', kind: 'waiting' });
    case 'limit':
      return unless({ text: '여기까지 이야기했어요', kind: 'answered' });
    case 'failed':
      return unless({ text: '답을 만들지 못했어요', kind: 'fail' });
    default:
      return null;
  }
}
