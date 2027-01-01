// 금융 계좌(읽기, 명세 21 §16.36)의 말.
import type { PeerShare } from './remaining.js';

export type FinanceAccountKind = 'bank' | 'card' | 'investment';
export const FINANCE_LOOK_KINDS = ['balances', 'transactions', 'recurring'] as const;
export type FinanceLookKind = (typeof FINANCE_LOOK_KINDS)[number];

export interface WireFinanceAccount {
  name: string;
  kind: FinanceAccountKind;
  last4: string;
}

export interface WireFinanceConnection {
  id: string;
  institution: string;
  status: 'connected' | 'reconnect' | 'disconnecting';
  accounts: WireFinanceAccount[];
  peerShare: PeerShare;
}

export interface FinanceResponse {
  available: boolean;
  connections: WireFinanceConnection[];
}
