// 「다시 연결 필요」로 가는 길(명세 06 §5). 구글·네이버가 같이 쓴다.
import { and, eq, inArray } from 'drizzle-orm';
import { connections, pendingActions, syncJobs } from '@pickle/db';
import { insertCard, publishEnvelope, type Envelope, type NewAutomation } from '@pickle/events';
import { CONNECT_CARD_REF, type ConnectCardState, type ConnectProvider } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { emit } from './events.js';

export const PROVIDER_NAMES: Record<ConnectProvider, string> = { google: '구글', naver: '네이버 메일' };

/** 연결 카드에 맡겨 둔 부탁. 사용자의 말에서 이미 확인한 것만 담고 `until` 이 지나면 버린다. */
export type PendingAutomation = Omit<NewAutomation, 'userId' | 'title'> & { until: string; saidEveryMs?: number };

/** `connect` 카드 행의 payload. 다시 연결이면 `connectionId` 가 있다. */
export interface ConnectActionPayload {
  provider: ConnectProvider;
  connectionId?: string;
  /** 연결을 마치면 만들 자동화(명세 11 §4). */
  automation?: PendingAutomation;
}

/** 연결 카드를 만든다. 발행은 부르는 쪽이 커밋 뒤에 한다. */
const SCOPE_TEXT: Record<ConnectProvider, string> = {
  google: '메일은 읽기만 하고 보내거나 지우지 않아요. 일정은 승인한 것만 넣어요. 연결은 언제든 끊을 수 있어요.',
  naver: '메일은 읽기만 하고 보내거나 지우지 않아요. 연결은 언제든 끊을 수 있어요.',
};

export async function createConnectCardTx(
  tx: Parameters<typeof insertCard>[0],
  o: { userId: string; payload: ConnectActionPayload; title: string; body: string; buttonLabel: string },
): Promise<Envelope[]> {
  const [action] = await tx.insert(pendingActions).values({ userId: o.userId, kind: 'connect', payload: o.payload }).returning();
  const state: ConnectCardState = { actionId: action!.id, version: 0, provider: o.payload.provider, title: o.title, body: o.body, scopeText: o.payload.provider ? SCOPE_TEXT[o.payload.provider] : null, buttonLabel: o.buttonLabel, status: 'open', statusText: null };
  return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: CONNECT_CARD_REF, state })).envs;
}

/**
 * 연결을 「다시 연결 필요」로 바꾸고 못 쓰게 된 연결 정보를 지운다. 카드와 알림은 바뀐 그때 한 번만 나간다.
 * 이미 그 상태거나 끊는 중이면 false.
 */
export async function markReconnect(deps: Pick<FeatureDeps, 'db' | 'redis' | 'push'>, o: { userId: string; connectionId: string }): Promise<boolean> {
  const envs = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(connections)
      .set({ status: 'reconnect', keyRecord: null })
      .where(and(eq(connections.id, o.connectionId), eq(connections.userId, o.userId), eq(connections.status, 'connected')))
      .returning({ provider: connections.provider });
    if (!row) return null;
    await tx.update(syncJobs).set({ status: 'stopped' }).where(and(eq(syncJobs.connectionId, o.connectionId), inArray(syncJobs.status, ['queued', 'reading'])));
    const name = PROVIDER_NAMES[row.provider];
    return createConnectCardTx(tx, {
      userId: o.userId,
      payload: { provider: row.provider, connectionId: o.connectionId },
      title: `${name} 연결을 다시 해 주세요`,
      body: row.provider === 'naver' ? '연결이 끊겨 메일을 읽지 못하고 있어요.' : '연결이 끊겨 메일과 일정을 읽지 못하고 있어요.',
      buttonLabel: '다시 연결',
    });
  });
  if (!envs) return false;
  for (const env of envs) await publishEnvelope(deps.redis, o.userId, env);
  await emit(deps, o.userId, 'connection.updated', { connectionId: o.connectionId });
  await deps.push.sendNotice?.(o.userId, { type: 'connection', connectionId: o.connectionId, title: '연결을 다시 해 주세요' });
  return true;
}
