// 용건 하나를 한 사람의 카드로 옮기는 순수 함수(명세 05 §4·§5·§10).
import type { ClosedReason, ErrandState, PeerCardState, PeerResultCardState, PeerRow } from '@pickle/protocol';

export interface PeerCardView {
  errandId: string;
  side: 'requester' | 'responder';
  /** 내가 부르는 상대의 이름. */
  name: string;
  /** 요청자는 자기 인용, 응답자는 받은 첫 말. */
  firstLine: string;
  /** 상대 피클의 마지막 말. */
  peerText: string | null;
  state: ErrandState;
  closedReason: ClosedReason | null;
  /** 상대별 하루 한도로 상대의 차례가 미뤄졌다. */
  deferred: boolean;
  /** 24시간 무답 알림을 보냈다. */
  reminded: boolean;
  /** 내가 답할 질문이 열려 있다. */
  question: boolean;
  /** 마지막 확인. 요청자에게 부탁의 줄은 넘기지 않는다. */
  proposal: {
    id: string;
    version: number;
    kind: 'appointment' | 'action';
    status: 'open' | 'agreed' | 'rejected' | 'void' | 'expired' | 'cancelled';
    rows: PeerRow[];
    myAnswer: 'approve' | 'reject' | null;
  } | null;
}

export const NOT_AGREED_TEXT = '약속이 잡히지 않았어요';
export const CANCELLED_APPOINTMENT_TEXT = '취소한 약속';
export const DECLINED_ACTION_TEXT = '하지 않기로 했어요';

/** 끝난 용건의 결과 한 줄. */
export function outcomeOf(v: PeerCardView): string {
  const p = v.proposal;
  const mine = v.side === 'requester';
  if (p?.status === 'cancelled') return CANCELLED_APPOINTMENT_TEXT;
  // 내가 승인해 둔 약속이 다른 까닭으로 끝났다.
  const lost = p?.kind === 'appointment' && p.myAnswer === 'approve' && p.status !== 'agreed';
  switch (v.closedReason) {
    case 'agreed':
      if (p?.kind === 'action') return mine ? '맡아서 하기로 했어요' : '부탁을 맡았어요';
      return '약속이 잡혔어요';
    case 'done':
      return lost ? NOT_AGREED_TEXT : '이야기를 마쳤어요';
    case 'cancelled':
      if (mine) return '그만뒀어요';
      return lost ? NOT_AGREED_TEXT : '상대가 이야기를 마쳤어요';
    case 'declined':
      if (!mine) return '그만뒀어요';
      // 부탁을 거절한 것은 「자세히」와 같은 말로 보인다.
      if (p?.kind === 'action' && p.status === 'rejected') return DECLINED_ACTION_TEXT;
      return lost ? NOT_AGREED_TEXT : '상대가 이야기를 마쳤어요';
    case 'expired':
      return lost ? NOT_AGREED_TEXT : '답이 없어 그만 기다릴게요';
    case 'limit':
      return lost ? NOT_AGREED_TEXT : '여기까지 이야기했어요';
    case 'failed':
      return lost ? NOT_AGREED_TEXT : '답을 만들지 못했어요';
    default:
      return '';
  }
}

const source = (v: PeerCardView) => (v.peerText === null ? null : `${v.name}님 피클의 말`);

export function peerCardStateOf(v: PeerCardView): PeerCardState {
  const p = v.proposal;
  const state: PeerCardState = {
    errandId: v.errandId,
    title: v.name,
    firstLine: v.firstLine,
    firstExternal: v.side === 'responder',
    statusText: '이야기하는 중',
    status: 'waiting',
    peerText: v.peerText,
    peerSource: source(v),
    rows: [],
    proposalId: null,
    version: 0,
    approveLabel: p?.kind === 'action' ? '해 주세요' : '확정',
    rejectLabel: p?.kind === 'appointment' ? '이 시간은 안 돼요' : '안 할래요',
  };
  if (v.state === 'closed') {
    const agreed = p && (p.status === 'agreed' || p.status === 'cancelled') && (p.kind === 'appointment' || v.side === 'responder');
    return { ...state, status: 'closed', statusText: outcomeOf(v), rows: agreed ? p.rows : [] };
  }
  if (v.state === 'held') {
    // 삭제·차단·미추가는 요청자에게 똑같이 보인다(명세 §4).
    if (v.side === 'requester') return { ...state, statusText: '아직 답이 없어요. 상대도 나를 추가해야 답이 와요', peerText: null, peerSource: null };
    return { ...state, status: 'closed', statusText: '이야기가 멈췄어요' };
  }
  if (v.state === 'waiting_owner') {
    if (v.question) return { ...state, status: 'open', statusText: '내 답이 필요해요' };
    if (p?.status === 'open' && (p.kind === 'appointment' || v.side === 'responder')) {
      const shown = { ...state, rows: p.rows, proposalId: p.id, version: p.version };
      if (p.myAnswer) return { ...shown, statusText: '상대 확인을 기다리는 중' };
      return { ...shown, status: 'open', statusText: p.kind === 'action' ? `${v.name}님과 나눈 말로 만든 내용` : '확인해 주세요' };
    }
    return { ...state, statusText: v.reminded && v.side === 'requester' ? '아직 답이 없어요' : '답을 기다리는 중' };
  }
  if (p?.kind === 'appointment' && p.myAnswer === 'approve' && p.status !== 'agreed') return { ...state, statusText: NOT_AGREED_TEXT };
  if (v.side === 'requester') {
    if (v.reminded && v.peerText === null) return { ...state, statusText: '아직 답이 없어요' };
    if (v.deferred) return { ...state, statusText: '답을 기다리는 중' };
  }
  return state;
}

export function peerResultStateOf(v: PeerCardView): PeerResultCardState {
  const card = peerCardStateOf(v);
  return { errandId: v.errandId, title: v.name, outcome: card.statusText, peerText: v.peerText, peerSource: source(v), rows: card.rows };
}
