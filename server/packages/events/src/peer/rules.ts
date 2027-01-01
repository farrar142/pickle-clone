// 용건의 한도와 전이 판정(명세 05 §5). DB 를 모른다.
import type { ClosedReason } from '@pickle/protocol';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const PEER_LIMITS = {
  /** 용건 하나의 모델이 지은 말(양쪽 합). */
  modelMessages: 8,
  /** 용건 하나의 `ask_owner`, 쪽마다. */
  asksPerSide: 2,
  /** 용건 하나의 확인(약속·부탁). */
  proposals: 3,
  /** 같은 상대에게 연 용건: 동시, 하루. */
  openPerPeer: 3,
  dailyPerPeer: 10,
  /** 한 사람이 하루에 여는 용건. 가입 7일 안은 더 적다. */
  dailyTotal: 30,
  dailyTotalNewAccount: 3,
  newAccountMs: 7 * DAY,
  /** 주인의 답을 기다리는 시간. */
  ownerWaitMs: 72 * HOUR,
  /** 말하는 쪽이 실패한 뒤 다시 하기까지, 그리고 포기하는 횟수. */
  retryMs: 5 * 60 * 1000,
  failures: 3,
} as const;

/** 주인의 답을 기다릴 때 서버가 상대에게 넣는 말. */
export const ASKING_OWNER_TEXT = '확인하고 알려 드릴게요';

export type PeerSide = 'requester' | 'responder';
export type PeerActionKind = 'reply' | 'ask_owner' | 'propose' | 'request_owner_action';

/** 이번 차례에 말하는 쪽이 쓸 수 있는 것. */
export function allowedActions(o: { side: PeerSide; n: number; asks: number; proposals: number }): PeerActionKind[] {
  const out: PeerActionKind[] = ['reply'];
  if (o.asks < PEER_LIMITS.asksPerSide) out.push('ask_owner');
  if (o.n === 0) return out; // 첫 차례는 말과 주인에게 묻기뿐이다.
  if (o.proposals < PEER_LIMITS.proposals) {
    out.push('propose');
    if (o.side === 'responder') out.push('request_owner_action');
  }
  return out;
}

/** 모델의 말을 보낸 뒤 용건이 닫히는 까닭. 이어지면 null. `modelMessages` 는 이 말을 더한 수. */
export function closeAfterReply(o: { first: boolean; close: boolean; modelMessages: number }): ClosedReason | null {
  if (o.close && !o.first) return 'done';
  return o.modelMessages >= PEER_LIMITS.modelMessages ? 'limit' : null;
}

/** `unavailable` 은 보낼 수 없는 상대다. 차단과 그 밖의 상대 쪽 사정을 가르지 않는다. */
export type OpenRefusal = 'concurrent' | 'daily' | 'daily_total' | 'unavailable';

export function openRefusal(o: { openWithPeer: number; todayWithPeer: number; todayTotal: number; accountAgeMs: number }): OpenRefusal | null {
  if (o.openWithPeer >= PEER_LIMITS.openPerPeer) return 'concurrent';
  if (o.todayWithPeer >= PEER_LIMITS.dailyPerPeer) return 'daily';
  const total = o.accountAgeMs < PEER_LIMITS.newAccountMs ? PEER_LIMITS.dailyTotalNewAccount : PEER_LIMITS.dailyTotal;
  return o.todayTotal >= total ? 'daily_total' : null;
}

/** 한국 시간으로 오늘이 시작한 때. */
export function kstDayStart(now: Date): Date {
  const offset = 9 * HOUR;
  return new Date(Math.floor((now.getTime() + offset) / DAY) * DAY - offset);
}
