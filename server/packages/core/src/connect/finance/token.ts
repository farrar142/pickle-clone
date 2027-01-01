// 업체 토큰은 연결 토큰과 같은 금고에 둔다.
import { VaultError, type SecretVault, type VaultRecord } from '@pickle/vault';
import { ConnectionClosed } from '../google.js';
import type { FinanceProvider } from '../../base/financeContract.js';

/** 다시 해도 열 수 없는 기록. */
const UNOPENABLE: ReadonlySet<string> = new Set(['record_invalid', 'open_failed', 'key_mismatch']);

export async function openFinanceToken(vault: SecretVault | undefined, provider: FinanceProvider, row: { userId: string; keyRecord: unknown }, context: string): Promise<string> {
  if (!vault) throw new ConnectionClosed('error');
  try {
    return (await vault.release({ userId: row.userId, source: { record: row.keyRecord as VaultRecord }, field: 'value', origin: `https://${provider.site}`, context })).value;
  } catch (e) {
    const code = e instanceof VaultError ? e.code : null;
    throw new ConnectionClosed(code === 'delegation_absent' ? 'locked' : code && UNOPENABLE.has(code) ? 'gone' : 'error');
  }
}

/** 업체 쪽 권한을 해제한다. 접근이 꺼져 열 수 없으면 `ConnectionClosed('locked')`, 업체가 거절하면 그 오류를 던진다. */
export async function revokeFinance(
  deps: { vault?: SecretVault; finance?: FinanceProvider | null },
  row: { userId: string; provider: string; keyRecord: unknown },
  context: string,
): Promise<void> {
  if (!deps.finance || deps.finance.name !== row.provider) return;
  await deps.finance.revoke(await openFinanceToken(deps.vault, deps.finance, row, context));
}
