// 상대와 말하는 피클의 금융 계좌 읽기: 주인이 「공개 범위에 따라」로 둔 연결만. 가장 좁은 분류로 다룬다.
import { and, eq } from 'drizzle-orm';
import { financeConnections } from '@pickle/db';
import { FINANCE_LOOK_KINDS, type FinanceLookKind } from '@pickle/protocol';
import type { FeatureDeps } from '../../base/feature.js';
import type { PeerApps } from '../../mcp/peer.js';
import { financeLines } from './read.js';

const NAMES: Record<FinanceLookKind, string> = { balances: '잔액', transactions: '거래', recurring: '반복 결제' };
const toolName = (kind: FinanceLookKind) => `mcp__finance__${kind}`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function peerFinance(deps: FeatureDeps): PeerApps {
  async function shared(userId: string): Promise<boolean> {
    if (!deps.finance) return false;
    const [row] = await deps.db
      .select({ id: financeConnections.id })
      .from(financeConnections)
      .where(and(eq(financeConnections.userId, userId), eq(financeConnections.provider, deps.finance.name), eq(financeConnections.status, 'connected'), eq(financeConnections.peerShare, 'by_level')))
      .limit(1);
    return !!row;
  }
  return {
    async list(userId) {
      if (!(await shared(userId))) return [];
      return [
        {
          name: '금융 계좌',
          category: 'money' as const,
          tools: FINANCE_LOOK_KINDS.map((kind) => ({
            name: toolName(kind),
            description: `주인의 금융 계좌 ${NAMES[kind]}를 읽는다.`,
            inputSchema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } }, additionalProperties: false },
          })),
        },
      ];
    },
    async call(userId, tool, args) {
      const kind = FINANCE_LOOK_KINDS.find((k) => toolName(k) === tool);
      if (!kind || !(await shared(userId))) return null;
      const i = (args ?? {}) as { from?: unknown; to?: unknown };
      const date = (v: unknown) => (typeof v === 'string' && DATE.test(v) ? v : undefined);
      try {
        return (await financeLines(deps, userId, { kind, from: date(i.from), to: date(i.to) }, true)).join('\n');
      } catch {
        return '(읽지 못했습니다)';
      }
    },
  };
}
