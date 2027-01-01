import { stubFinance } from './providers/stub.js';
import type { FinanceProvider } from '../../base/financeContract.js';

export * from '../../base/financeContract.js';

/** 환경값의 이름마다 하나. 업체를 더하면 여기에 이름을 더한다. */
const PROVIDERS: Record<string, (env: NodeJS.ProcessEnv) => FinanceProvider | null> = { stub: () => stubFinance() };

/** `FINANCE_PROVIDER` 가 없거나 모르는 이름이면 null 이고, 기능은 보이지 않는다. */
export function financeProvider(env: NodeJS.ProcessEnv = process.env): FinanceProvider | null {
  const name = env.FINANCE_PROVIDER?.trim() ?? '';
  return Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name]!(env) : null;
}
