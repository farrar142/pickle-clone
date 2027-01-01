// 잔액·거래·반복 결제를 업체에서 읽어 읽는 모델에 줄 줄로 만든다. 받은 것은 저장하지 않는다.
import { and, asc, eq } from 'drizzle-orm';
import { financeConnections, users } from '@pickle/db';
import { material } from '@pickle/agent';
import { DEFAULT_TIME_ZONE, wallTime, type FinanceLookKind } from '@pickle/protocol';
import type { FeatureDeps } from '../../base/feature.js';
import { emit } from '../events.js';
import { ConnectionClosed } from '../google.js';
import { outsideLine } from '../mask.js';
import { openFinanceToken } from './token.js';
import { FinanceError } from '../../base/financeContract.js';

const DAY = 24 * 60 * 60_000;
const DEFAULT_DAYS = 30;
const LINE_LIMIT = 100;
const KIND_NAMES = { bank: '은행', card: '카드', investment: '투자' } as const;
const EVERY_NAMES = { week: '매주', month: '매달', year: '매년' } as const;

export const last4 = (number: string): string => number.replace(/\D/g, '').slice(-4);

/** 업체가 준 글. 계좌·카드 번호 꼴은 끝 네 자리만 남긴다. */
export const safe = (text: string): string => outsideLine(text.replace(/\d(?:[ -]?\d){5,}/g, (m) => `••••${last4(m)}`), 100);

const money = (amount: number, currency: string): string =>
  `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(amount)} ${/^[A-Z]{3}$/.test(currency) ? currency : ''}`.trim();

export interface FinanceRead {
  kind: FinanceLookKind;
  query?: string;
  from?: string;
  to?: string;
}

/**
 * 연결한 계좌에서 읽는다. [forPeer] 면 주인이 「공개 범위에 따라」로 둔 연결만 본다.
 * 하나도 못 읽으면 그 까닭을 던진다.
 */
export async function financeLines(deps: FeatureDeps, userId: string, args: FinanceRead, forPeer = false): Promise<string[]> {
  const provider = deps.finance;
  const rows = provider
    ? await deps.db
        .select()
        .from(financeConnections)
        .where(and(eq(financeConnections.userId, userId), eq(financeConnections.provider, provider.name), ...(forPeer ? [eq(financeConnections.peerShare, 'by_level')] : [])))
        .orderBy(asc(financeConnections.createdAt), asc(financeConnections.id))
    : [];
  const live = rows.filter((r) => r.status === 'connected');
  if (!provider || live.length === 0) throw new ConnectionClosed(rows.some((r) => r.status === 'reconnect') ? 'reconnect' : 'gone');
  const [user] = await deps.db.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId));
  // 거래 날짜는 주인이 사는 곳의 날짜다.
  const day = (back: number) => wallTime(new Date(deps.now().getTime() - back * DAY), user?.timezone ?? DEFAULT_TIME_ZONE).toISOString().slice(0, 10);
  const range = { from: args.from ?? day(DEFAULT_DAYS), to: args.to ?? day(0) };
  const lines: string[] = [];
  const dated: Array<{ date: string; line: string }> = [];
  const missed: string[] = [];
  let closed: ConnectionClosed | undefined;
  let opened = 0;
  for (const row of live) {
    const accountName = (id: string) => {
      const a = row.accounts.find((x) => x.id === id);
      return a ? `${safe(a.name)} (끝 ${a.last4})` : '';
    };
    try {
      const token = await openFinanceToken(deps.vault, provider, row, '금융 계좌 읽기');
      const bank = safe(row.institution);
      if (args.kind === 'balances') {
        for (const a of await provider.accounts(token)) lines.push(`- ${KIND_NAMES[a.kind]} ${material(`${bank} · ${safe(a.name)}`)} (끝 ${last4(a.number)}): 잔액 ${money(a.balance, a.currency)}`);
      } else if (args.kind === 'recurring') {
        for (const r of await provider.recurring(token)) lines.push(`- ${EVERY_NAMES[r.every]} ${money(r.amount, r.currency)} ${material(safe(r.name))}${r.next ? ` · 다음 ${r.next.slice(0, 10)}` : ''}`);
      } else {
        const query = args.query?.toLowerCase();
        for (const t of await provider.transactions(token, range)) {
          if (query && !t.description.toLowerCase().includes(query)) continue;
          dated.push({ date: t.date.slice(0, 10), line: `- ${t.date.slice(0, 10)} ${money(t.amount, t.currency)} ${material(`${safe(t.description)} · ${bank} ${accountName(t.accountId)}`)}` });
        }
      }
      opened += 1;
    } catch (e) {
      if (e instanceof FinanceError && e.reason === 'reconnect') {
        await deps.db.update(financeConnections).set({ status: 'reconnect' }).where(and(eq(financeConnections.id, row.id), eq(financeConnections.status, 'connected')));
        await emit(deps, userId, 'connection.updated', { connectionId: row.id });
        closed = new ConnectionClosed('reconnect');
      } else {
        closed = e instanceof ConnectionClosed ? e : new ConnectionClosed('error');
      }
      missed.push(`(${material(safe(row.institution))} 은 읽지 못했다${closed.reason === 'reconnect' ? ': 다시 연결해야 한다' : ''})`);
    }
  }
  if (opened === 0) throw closed!;
  if (args.kind !== 'transactions') return [...lines, ...missed];
  const newest = dated.sort((a, b) => b.date.localeCompare(a.date)).map((d) => d.line);
  return [...(newest.length > LINE_LIMIT ? [...newest.slice(0, LINE_LIMIT), '(거래가 많아 최근 것만 봤다)'] : newest), ...missed];
}
