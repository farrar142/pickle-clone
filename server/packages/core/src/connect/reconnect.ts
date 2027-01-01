// 「다시 연결 필요」로 가는 길(명세 06 §5). 구글·네이버가 같이 쓴다.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { connections, messages, pendingActions, syncJobs, notRewound } from '@pickle/db';
import { insertCard, postMessage, publishEnvelope, type Envelope, type NewAutomation } from '@pickle/events';
import { CONNECT_CARD_REF, type ConnectCardState, type ConnectProvider, type ConnectTarget } from '@pickle/protocol';
import type { FeatureDeps } from '../base/feature.js';
import { emit } from './events.js';

export const PROVIDER_NAMES: Record<ConnectProvider, string> = { google: '구글', microsoft: 'Microsoft', naver: '네이버 메일' };

/** 연결 카드에 맡겨 둔 부탁. 사용자의 말에서 이미 확인한 것만 담고 `until` 이 지나면 버린다. */
export type PendingAutomation = Omit<NewAutomation, 'userId' | 'title'> & { until: string; saidEveryMs?: number };

/** `connect` 카드 행의 payload. 다시 연결이면 `connectionId` 가 있다. */
export interface ConnectActionPayload {
  provider: ConnectTarget;
  connectionId?: string;
  /** 연결을 마치면 만들 자동화(명세 11 §4). */
  automation?: PendingAutomation;
  /** 같은 카드에 먼저 맡겨 둔 부탁들. */
  more?: PendingAutomation[];
  /** 이때까지 켜면 하던 부탁을 이어 간다. */
  resumeUntil?: string;
}

/** 허용을 부탁한 카드를 이 안에 켜면 하던 부탁을 이어 간다. */
export const RESUME_MS = 24 * 60 * 60_000;

const PHONE_SCOPE_TEXT = '읽은 내용은 서버와 모델 제공자를 지나요. 언제든 끌 수 있어요.';

const SCOPE_TEXT: Record<Exclude<ConnectTarget, `phone:${string}`>, string> = {
  'device-calendar': '일정의 내용은 서버와 모델 제공자를 지나요. 바꾸는 것은 카드를 누른 것만 해요.',
  phonebook: '이름과 번호는 잠가서 서버에 두고, 모델에는 번호 끝 네 자리만 가요. 연결은 언제든 끊을 수 있어요.',
  google: '메일 정리와 휴지통, 일정 넣기·고치기는 설정한 대로 하거나 먼저 물어요. 연결은 언제든 끊을 수 있어요.',
  microsoft: '메일 정리와 휴지통, 일정 넣기·고치기는 설정한 대로 하거나 먼저 물어요. 연결은 언제든 끊을 수 있어요.',
  naver: '메일은 읽고, 보내기는 카드를 눌러야 나가요. 지우거나 옮기지 않아요. 연결은 언제든 끊을 수 있어요.',
};

/** 연결 카드를 만든다. 발행은 부르는 쪽이 커밋 뒤에 한다. */
export async function createConnectCardTx(
  tx: Parameters<typeof insertCard>[0],
  o: { userId: string; payload: ConnectActionPayload; title: string; body: string; buttonLabel: string },
): Promise<Envelope[]> {
  const provider = o.payload.provider;
  const [action] = await tx.insert(pendingActions).values({ userId: o.userId, kind: 'connect', payload: o.payload }).returning();
  const state: ConnectCardState = { actionId: action!.id, version: 0, provider: o.payload.provider, title: o.title, body: o.body, scopeText: !provider ? null : provider.startsWith('phone:') ? PHONE_SCOPE_TEXT : SCOPE_TEXT[provider as keyof typeof SCOPE_TEXT], buttonLabel: o.buttonLabel, status: 'open', statusText: null };
  return (await insertCard(tx, { userId: o.userId, actionId: action!.id, bundleRef: CONNECT_CARD_REF, state })).envs;
}

export const CARD_ABOVE_TEXT = '위 연결 카드에서 연결해 주세요.';

export const CARD: Record<Exclude<ConnectTarget, `phone:${string}`>, { title: string; body: string; buttonLabel: string }> = {
  'device-calendar': { title: '휴대폰의 캘린더 접근을 허용해 주세요', body: '연결하면 이 휴대폰의 일정을 보고, 승인한 것을 만들고 바꿔요.', buttonLabel: '휴대폰 캘린더 연결' },
  phonebook: { title: '주소록 연결', body: '연결하면 이름으로 번호를 찾아 전화를 걸어요.', buttonLabel: '주소록 연결' },
  google: { title: '구글 연결이 필요해요', body: '연결하면 메일을 읽고, 승인한 일정을 캘린더에 넣을 수 있어요.', buttonLabel: '구글 연결' },
  microsoft: { title: 'Microsoft 연결이 필요해요', body: '연결하면 메일을 읽고, 승인한 일정을 캘린더에 넣을 수 있어요.', buttonLabel: 'Microsoft 연결' },
  naver: { title: '네이버 메일 연결이 필요해요', body: '연결하면 메일을 읽을 수 있어요.', buttonLabel: '네이버 메일 연결' },
};

/** 말에서 부른 연결 카드. 그 공급자의 열린 카드가 있으면 새로 만들지 않고 부탁만 거기에 맡긴다. */
export async function offerConnectCard(
  deps: Pick<FeatureDeps, 'db' | 'redis'>,
  o: { userId: string; messageId: string; provider: ConnectTarget; /** 이 연결의 다시 동의다. 다른 계정은 받지 않는다. */ connectionId?: string; automation?: PendingAutomation; resumeUntil?: string; card: { title: string; body: string; buttonLabel: string } },
): Promise<void> {
  const { envs, above } = await deps.db.transaction(async (tx) => {
    const [open] = await tx
      .select()
      .from(pendingActions)
      .where(and(eq(pendingActions.userId, o.userId), eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = ${o.provider}`, o.connectionId ? sql`${pendingActions.payload}->>'connectionId' = ${o.connectionId}` : undefined))
      .orderBy(desc(pendingActions.createdAt))
      .limit(1)
      .for('update');
    if (!open) return { envs: await createConnectCardTx(tx, { userId: o.userId, payload: { provider: o.provider, ...(o.connectionId ? { connectionId: o.connectionId } : {}), ...(o.automation ? { automation: o.automation } : {}), ...(o.resumeUntil ? { resumeUntil: o.resumeUntil } : {}) }, ...o.card }), above: false };
    if (o.automation || o.resumeUntil) {
      const had = open.payload as ConnectActionPayload;
      const payload: ConnectActionPayload = { ...had, ...(o.resumeUntil ? { resumeUntil: o.resumeUntil } : {}), ...(o.automation ? { automation: o.automation, ...(had.automation ? { more: [...(had.more ?? []), had.automation] } : {}) } : {}) };
      await tx.update(pendingActions).set({ payload }).where(eq(pendingActions.id, open.id));
    }
    // 이번 말보다 먼저 만든 카드면 어디에 있는지 말한다. 같은 차례에 만든 카드는 바로 보인다.
    const [said] = await tx.select({ at: messages.createdAt }).from(messages).where(and(eq(messages.id, o.messageId), notRewound));
    return { envs: [], above: !!said && open.createdAt < said.at };
  });
  for (const env of envs) await publishEnvelope(deps.redis, o.userId, env);
  if (above) await postMessage(deps.db, deps.redis, { userId: o.userId, role: 'pickle', kind: 'text', body: { text: CARD_ABOVE_TEXT }, clientId: `connect-card:${o.messageId}` });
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
