// 금융 계좌(읽기) 업체 자리(명세 21 §16.36). 이체·결제로 이어지는 것은 두지 않는다.
import type { FinanceAccountKind } from '@pickle/protocol';

export interface FinanceAccount {
  id: string;
  name: string;
  kind: FinanceAccountKind;
  /** 업체가 준 계좌 번호나 그 끝자리. 저장·표시에는 끝 네 자리만 쓴다. */
  number: string;
  currency: string;
  balance: number;
}

export interface FinanceTransaction {
  accountId: string;
  /** `YYYY-MM-DD` */
  date: string;
  description: string;
  /** 나간 돈은 음수. */
  amount: number;
  currency: string;
}

export interface FinanceRecurring {
  name: string;
  amount: number;
  currency: string;
  every: 'week' | 'month' | 'year';
  /** `YYYY-MM-DD` */
  next?: string;
}

export interface FinanceLink {
  token: string;
  /** 업체에서 이 연결을 가리키는 값. 같은 사용자가 다시 연결하면 같고, 새 `token` 이 옛 것을 대신한다. */
  itemId: string;
  institution: string;
  accounts: FinanceAccount[];
}

export interface FinanceProvider {
  name: string;
  /** 금고가 토큰을 묶는 등록 도메인. */
  site: string;
  /** 업체의 연결 화면. 은행 로그인은 거기서 하고 끝나면 `redirectUri` 에 `state` 와 `code` 를 실어 돌아온다. */
  linkUrl(o: { state: string; redirectUri: string }): string;
  exchange(code: string): Promise<FinanceLink>;
  accounts(token: string): Promise<FinanceAccount[]>;
  transactions(token: string, o: { from: string; to: string }): Promise<FinanceTransaction[]>;
  recurring(token: string): Promise<FinanceRecurring[]>;
  revoke(token: string): Promise<void>;
}

/** 업체가 다시 로그인하라고 하면 `reconnect`, 그 밖은 `error`. */
export class FinanceError extends Error {
  constructor(readonly reason: 'reconnect' | 'error') {
    super(reason);
    this.name = 'FinanceError';
  }
}
