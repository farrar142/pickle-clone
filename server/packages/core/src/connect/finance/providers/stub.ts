// 개발·시험용 업체. 연결 화면 없이 곧장 돌아오고, 정해 둔 계좌·거래를 준다.
import { randomUUID } from 'node:crypto';
import { FinanceError, type FinanceAccount, type FinanceProvider } from '../../../base/financeContract.js';

const ACCOUNTS: FinanceAccount[] = [
  { id: 'checking', name: '입출금 통장', kind: 'bank', number: '11022334455', currency: 'KRW', balance: 1_234_500 },
  { id: 'card', name: '신용카드', kind: 'card', number: '5500110022007788', currency: 'KRW', balance: -250_000 },
  { id: 'stock', name: '투자 계좌', kind: 'investment', number: '90188776655', currency: 'USD', balance: 3_200.5 },
];

const ago = (now: Date, days: number) => new Date(now.getTime() - days * 24 * 60 * 60_000).toISOString().slice(0, 10);

export function stubFinance(now: () => Date = () => new Date()): FinanceProvider & { revoked: string[] } {
  const revoked: string[] = [];
  const live = (token: string) => {
    if (!token.startsWith('stub-') || revoked.includes(token)) throw new FinanceError('reconnect');
  };
  return {
    name: 'stub',
    site: 'finance.example',
    revoked,
    linkUrl: ({ state, redirectUri }) => `${redirectUri}?${new URLSearchParams({ state, code: 'stub' })}`,
    async exchange(code) {
      // `stub:<이름>` 은 다른 기관의 연결을 만든다.
      if (code !== 'stub' && !code.startsWith('stub:')) throw new FinanceError('error');
      const item = code.slice(5) || 'demo';
      return { token: `stub-${randomUUID()}`, itemId: item, institution: item === 'demo' ? '데모 은행' : item, accounts: ACCOUNTS };
    },
    async accounts(token) {
      live(token);
      return ACCOUNTS;
    },
    async transactions(token, { from, to }) {
      live(token);
      return [
        { accountId: 'card', date: ago(now(), 1), description: '편의점', amount: -4_800, currency: 'KRW' },
        { accountId: 'checking', date: ago(now(), 3), description: '급여', amount: 2_500_000, currency: 'KRW' },
        { accountId: 'card', date: ago(now(), 10), description: '음악 구독', amount: -10_900, currency: 'KRW' },
      ].filter((t) => t.date >= from && t.date <= to);
    },
    async recurring(token) {
      live(token);
      return [{ name: '음악 구독', amount: -10_900, currency: 'KRW', every: 'month', next: ago(now(), -20) }];
    },
    async revoke(token) {
      revoked.push(token);
    },
  };
}
