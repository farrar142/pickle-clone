// MCP 서버 추가 카드(`pending_actions` 의 `mcp_add`, 명세 19 §4). 주소는 이 카드에만 담는다.
import { and, desc, eq, sql } from 'drizzle-orm';
import { cards, pendingActions, type DbExecutor } from '@pickle/db';
import { insertCard, patchCardTx, publishEnvelope, type Envelope } from '@pickle/events';
import { MCP_ADD_CARD_REF, type McpAddCardState, type PatchOp, type PendingActionState } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';

/** 카드에 더할 수 있는 것: 고른 비밀 정보, 찾은 주소의 출처, 연결 작업. */
export type McpAddExtras = Pick<McpAddCardState, 'secretId' | 'source' | 'taskId'>;

export interface McpAddPayload extends McpAddExtras {
  url: string;
  name: string;
  host: string;
  /** 「연결」을 누른 뒤 만든 서버 행. */
  serverId?: string;
}

const ofUser = (userId: string) => and(eq(pendingActions.userId, userId), eq(pendingActions.kind, 'mcp_add'), eq(pendingActions.state, 'open'));

/** 카드를 만든다. 같은 주소의 열린 카드가 있으면 만들지 않고 false. */
export async function offerMcpCard(deps: Pick<FeatureDeps, 'db' | 'redis'>, o: { userId: string; url: string; name: string; host: string; connected?: boolean } & McpAddExtras): Promise<boolean> {
  const envs = await deps.db.transaction(async (tx) => {
    const [open] = await tx.select({ id: pendingActions.id }).from(pendingActions).where(and(ofUser(o.userId), sql`${pendingActions.payload}->>'url' = ${o.url}`)).limit(1);
    if (open) return null;
    const extras: McpAddExtras = { ...(o.secretId ? { secretId: o.secretId } : {}), ...(o.source ? { source: o.source } : {}), ...(o.taskId ? { taskId: o.taskId } : {}) };
    const payload: McpAddPayload = { url: o.url, name: o.name, host: o.host, ...extras };
    const [action] = await tx.insert(pendingActions).values({ userId: o.userId, kind: 'mcp_add', payload }).returning();
    const state: McpAddCardState = { actionId: action!.id, version: 0, name: o.name, url: o.url, host: o.host, serverId: null, status: 'open', statusText: o.connected ? '이미 연결돼 있어요' : null, ...(o.connected ? { connected: true } : {}), ...extras };
    return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: MCP_ADD_CARD_REF, state })).envs;
  });
  for (const env of envs ?? []) await publishEnvelope(deps.redis, o.userId, env);
  return !!envs;
}

/** 열린 카드의 상태를 바꾼다. 발행은 부르는 쪽이 커밋 뒤에 한다. */
export async function patchMcpCardTx(
  tx: DbExecutor,
  o: { userId: string; actionId: string; serverId?: string; state?: PendingActionState; statusText?: string | null },
): Promise<Envelope | null> {
  const [action] = await tx.select().from(pendingActions).where(and(ofUser(o.userId), eq(pendingActions.id, o.actionId))).for('update');
  if (!action) return null;
  const version = action.version + 1;
  const payload = { ...(action.payload as McpAddPayload), ...(o.serverId ? { serverId: o.serverId } : {}) };
  await tx.update(pendingActions).set({ payload, version, ...(o.state ? { state: o.state } : {}) }).where(eq(pendingActions.id, action.id));
  const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, action.id)).limit(1);
  if (!card) return null;
  const ops: PatchOp[] = [
    ...(o.serverId ? [{ op: 'replace' as const, path: '/serverId', value: o.serverId }] : []),
    ...(o.state ? [{ op: 'replace' as const, path: '/status', value: o.state }] : []),
    ...(o.statusText !== undefined ? [{ op: 'replace' as const, path: '/statusText', value: o.statusText }] : []),
    { op: 'replace', path: '/version', value: version },
  ];
  return (await patchCardTx(tx, { userId: o.userId, cardId: card.id, ops })).env;
}

/** 지운 서버의 열린 카드를 닫는다. */
export async function closeMcpCardsTx(tx: DbExecutor, userId: string, serverId: string, statusText: string): Promise<Envelope[]> {
  const open = await tx.select({ id: pendingActions.id }).from(pendingActions).where(and(ofUser(userId), sql`${pendingActions.payload}->>'serverId' = ${serverId}`)).orderBy(desc(pendingActions.createdAt));
  const envs: Envelope[] = [];
  for (const { id } of open) {
    const env = await patchMcpCardTx(tx, { userId, actionId: id, state: 'dismissed', statusText });
    if (env) envs.push(env);
  }
  return envs;
}
