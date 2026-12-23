// 연결 마무리(connect.complete)·끊기(connect.disconnect)·request_connection 도구·정리(명세 06 §4·§5). 네이버는 #471.
import { randomInt } from 'node:crypto';
import { and, desc, eq, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { connectFlows, connections, memories, pendingActions, cards, schedules, syncJobs, vaultKeys } from '@pickle/db';
import { connectionToolSet, type AgentCall } from '@pickle/agent';
import { patchCardTx, postMessage, publishEnvelope, type Envelope } from '@pickle/events';
import { GOOGLE_CALENDAR_SCOPE, GOOGLE_MAIL_SCOPE, type ConnectionFailedReason, type PatchOp } from '@pickle/protocol';
import { VaultError, type VaultRecord } from '@pickle/vault';
import type { ConnectJob } from '@pickle/queues';
import type { FeatureDeps, WorkerFeature } from '../feature.js';
import { emit } from './events.js';
import { accountOf, exchangeCode, GOOGLE_SITE, openRefreshToken, revokeToken, type TokenAnswer } from './google.js';
import { createConnectCardTx, markReconnect } from './reconnect.js';
import { connectedServices } from './state.js';

type Job<K extends ConnectJob['kind']> = Extract<ConnectJob, { kind: K }>;
type Connection = typeof connections.$inferSelect;

/** 「끊는중」이 이보다 오래 남으면 다시 넣는다. */
export const DISCONNECT_RETRY_MS = 60_000;
const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const recordName = (): string => `CONN_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;

const FAILED_TEXT: Record<ConnectionFailedReason, string> = {
  no_scope: '메일과 일정을 둘 다 허용하지 않아 연결하지 않았어요.',
  in_use: '이 구글 계정은 다른 사용자에게 연결돼 있어요.',
  wrong_account: '처음 연결한 계정으로만 다시 연결할 수 있어요. 원래 계정을 골라 주세요.',
  access_off: '접근이 꺼져 있어 연결하지 못했어요. 앱을 연 뒤 다시 연결해 주세요.',
  failed: '구글 연결을 마치지 못했어요. 처음부터 다시 해 주세요.',
};
const REVOKE_GUIDE_TEXT = '연결은 끊었어요. 구글에 남은 권한은 구글 계정의 「타사 앱 및 서비스」에서 직접 지워 주세요.';

class Rejected extends Error {
  constructor(readonly reason: ConnectionFailedReason) {
    super(reason);
  }
}

async function say(deps: FeatureDeps, userId: string, text: string, clientId: string): Promise<void> {
  await postMessage(deps.db, deps.redis, { userId, role: 'pickle', kind: 'text', body: { text }, clientId });
}

async function fail(deps: FeatureDeps, userId: string, reason: ConnectionFailedReason, flowState: string): Promise<void> {
  await emit(deps, userId, 'connection.failed', { provider: 'google', reason });
  await say(deps, userId, FAILED_TEXT[reason], `connect:${flowState}`);
}

/** 열린 연결·일정 카드를 닫는다. `payload` 를 비우면 카드에 옮긴 값도 지운다. */
async function closeActions(
  deps: FeatureDeps,
  userId: string,
  where: ReturnType<typeof and>,
  o: { state: 'done' | 'expired'; statusText: string; wipe?: boolean },
): Promise<void> {
  const envs = await deps.db.transaction(async (tx) => {
    const rows = await tx.select().from(pendingActions).where(and(eq(pendingActions.userId, userId), where)).for('update');
    const out: Envelope[] = [];
    for (const a of rows) {
      const version = a.version + 1;
      await tx.update(pendingActions).set({ state: o.state, version, ...(o.wipe ? { payload: {} } : {}) }).where(eq(pendingActions.id, a.id));
      const [card] = await tx.select({ id: cards.id }).from(cards).where(eq(cards.actionId, a.id)).limit(1);
      if (!card) continue;
      const ops: PatchOp[] = [
        { op: 'replace', path: '/status', value: o.state },
        { op: 'replace', path: '/statusText', value: o.statusText },
        { op: 'replace', path: '/version', value: version },
        ...(o.wipe && a.kind === 'calendar_add' ? ([{ op: 'replace', path: '/rows', value: [] }, { op: 'replace', path: '/source', value: null }] as PatchOp[]) : []),
      ];
      out.push((await patchCardTx(tx, { userId, cardId: card.id, ops })).env);
    }
    return out;
  });
  for (const env of envs) await publishEnvelope(deps.redis, userId, env);
}

/** 버리는 토큰은 그 계정을 쓰는 연결이 어디에도 없을 때만 회수한다(회수는 같은 계정의 다른 연결까지 끊는다). */
async function discardToken(deps: FeatureDeps, accountKey: string, answer: TokenAnswer): Promise<void> {
  const [used] = await deps.db.select({ id: connections.id }).from(connections).where(eq(connections.accountKey, accountKey)).limit(1);
  if (!used) await revokeToken(deps.connect.google!, answer.refreshToken ?? answer.accessToken);
}

/** 첫 읽기를 줄 세운다. 끝낸 적이 있으면 따라잡기(#475)에 맡긴다. */
async function queueFirstRead(deps: FeatureDeps, userId: string, connectionId: string): Promise<void> {
  const [last] = await deps.db.select().from(syncJobs).where(eq(syncJobs.connectionId, connectionId)).orderBy(desc(syncJobs.createdAt)).limit(1);
  if (last?.status === 'done' || last?.status === 'reading') return;
  let id = last?.id;
  if (last && last.status !== 'cancelled') await deps.db.update(syncJobs).set({ status: 'queued' }).where(eq(syncJobs.id, last.id));
  else id = (await deps.db.insert(syncJobs).values({ connectionId, kind: 'first' }).returning({ id: syncJobs.id }))[0]!.id;
  await deps.queues.sync.add('sync', { userId, syncJobId: id! }, { jobId: `sync-${id}` });
}

async function save(deps: FeatureDeps, flow: { userId: string; connectionId: string | null }, answer: TokenAnswer): Promise<Connection> {
  const { userId } = flow;
  const account = accountOf(answer.idToken);
  if (!account) throw new Rejected('failed');
  const accountKey = `google:${account.sub}`;
  const granted = { mail: answer.scopes.includes(GOOGLE_MAIL_SCOPE), calendar: answer.scopes.includes(GOOGLE_CALENDAR_SCOPE) };
  try {
    const [existing] = await deps.db.select().from(connections).where(eq(connections.accountKey, accountKey)).limit(1);
    if (existing && existing.userId !== userId) throw new Rejected('in_use');
    if (flow.connectionId && existing?.id !== flow.connectionId) throw new Rejected('wrong_account');
    if (existing?.status === 'disconnecting') throw new Rejected('failed');
    if (!granted.mail && !granted.calendar) throw new Rejected('no_scope');
    if (!answer.refreshToken) throw new Rejected('failed');
    const [key] = await deps.db.select({ keyId: vaultKeys.keyId }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
    if (!key || !deps.vault) throw new Rejected('failed');
    let record: VaultRecord;
    try {
      ({ record } = await deps.vault.store({ userId, keyId: key.keyId, name: recordName(), sites: [GOOGLE_SITE], value: answer.refreshToken, context: '구글 연결' }));
    } catch (e) {
      throw new Rejected(e instanceof VaultError && e.code === 'delegation_absent' ? 'access_off' : 'failed');
    }
    // 전에 받지 못한 쪽을 이번에 받았으면 켜고, 사용자가 끈 쪽은 끈 채로 둔다.
    const before = existing?.granted as { mail: boolean; calendar: boolean } | null | undefined;
    const values = {
      accountEmail: account.email,
      granted,
      keyRecord: record,
      status: 'connected' as const,
      mailOn: granted.mail && (before?.mail ? existing!.mailOn : true),
      calendarOn: granted.calendar && (before?.calendar ? existing!.calendarOn : true),
    };
    const [row] = existing
      ? await deps.db.update(connections).set(values).where(and(eq(connections.id, existing.id), ne(connections.status, 'disconnecting'))).returning()
      : await deps.db.insert(connections).values({ ...values, userId, provider: 'google', accountKey }).onConflictDoNothing({ target: connections.accountKey }).returning();
    if (!row) throw new Rejected('failed');
    return row;
  } catch (e) {
    await discardToken(deps, accountKey, answer);
    throw e;
  }
}

async function complete(deps: FeatureDeps, job: Job<'complete'>): Promise<void> {
  // api 가 표를 쓴 흐름만 한 번 잡는다. 코드와 verifier 는 잡는 즉시 행에서 지우고, 행은 끝날 때 지운다(죽으면 정리가 알린다).
  const flow = await deps.db.transaction(async (tx) => {
    const [row] = await tx.select().from(connectFlows).where(and(eq(connectFlows.state, job.flowState), eq(connectFlows.userId, job.userId))).for('update').limit(1);
    if (!row?.code || row.ticket !== null) return null;
    await tx.update(connectFlows).set({ code: null, codeVerifier: '' }).where(eq(connectFlows.state, row.state));
    return row;
  });
  if (!flow) return;
  try {
    if (!deps.connect.google) throw new Rejected('failed');
    const row = await save(deps, flow, await exchangeCode(deps.connect.google, flow.code!, flow.codeVerifier));
    await emit(deps, job.userId, 'connection.updated', { connectionId: row.id });
    const partial = !row.mailOn ? ' 메일은 허용하지 않아 일정만 연결했어요.' : !row.calendarOn ? ' 일정은 허용하지 않아 메일만 연결했어요.' : '';
    await say(deps, job.userId, `${row.accountEmail} 구글 계정을 연결했어요.${partial}`, `connect:${flow.state}`);
    await closeActions(deps, job.userId, and(eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'provider' = 'google'`), { state: 'done', statusText: '연결했어요' });
    await queueFirstRead(deps, job.userId, row.id);
  } catch (e) {
    const reason = e instanceof Rejected ? e.reason : 'failed';
    console.warn('[worker] 구글 연결 실패', { reason, error: (e as Error).name });
    await fail(deps, job.userId, reason, flow.state);
  } finally {
    await deps.db.delete(connectFlows).where(eq(connectFlows.state, flow.state));
  }
}

async function disconnect(deps: FeatureDeps, job: Job<'disconnect'>): Promise<void> {
  const where = and(eq(connections.id, job.connectionId), eq(connections.userId, job.userId), eq(connections.status, 'disconnecting'));
  const [row] = await deps.db.select().from(connections).where(where).limit(1);
  if (!row) return;
  let revoked = false;
  if (row.provider === 'google' && deps.connect.google && row.keyRecord) {
    const token = await openRefreshToken(deps, row, '구글 연결 끊기').catch(() => null);
    if (token) revoked = await revokeToken(deps.connect.google, token);
  }
  const [other] = await deps.db.select({ id: connections.id }).from(connections).where(and(eq(connections.userId, job.userId), eq(connections.provider, 'google'), ne(connections.id, row.id))).limit(1);
  // 일정 카드는 그 연결의 것. 남은 구글 연결이 없으면 모두.
  const cardsOfThis = other ? sql`${pendingActions.payload}->>'connectionId' = ${row.id}` : row.provider === 'google' ? sql`true` : sql`false`;
  await closeActions(deps, job.userId, and(eq(pendingActions.kind, 'calendar_add'), inArray(pendingActions.state, ['open', 'failed']), cardsOfThis), { state: 'expired', statusText: '연결을 끊어 닫았어요', wipe: true });
  await closeActions(deps, job.userId, and(eq(pendingActions.kind, 'connect'), eq(pendingActions.state, 'open'), sql`${pendingActions.payload}->>'connectionId' = ${row.id}`), { state: 'expired', statusText: '연결을 끊었어요' });
  await deps.db.transaction(async (tx) => {
    // 끊는 중 묶음 저장과 겹치지 않게 연결 행을 먼저 잠근다.
    await tx.select({ id: connections.id }).from(connections).where(where).for('update');
    await tx
      .update(schedules)
      .set({ deletedAt: deps.now(), state: 'ended', nextAt: null, instruction: '' })
      .where(and(eq(schedules.userId, job.userId), eq(schedules.kind, 'check_reply'), sql`${schedules.target}->>'connectionId' = ${row.id}`));
    if (job.deleteMemories) await tx.delete(memories).where(and(eq(memories.userId, job.userId), eq(memories.connectionId, row.id)));
    await tx.delete(connections).where(where);
  });
  await emit(deps, job.userId, 'connection.updated', { connectionId: row.id });
  if (job.deleteMemories) await emit(deps, job.userId, 'memory.updated', {});
  if (row.provider === 'google' && !revoked) await say(deps, job.userId, REVOKE_GUIDE_TEXT, `disconnect:${row.id}`);
}

async function sweep(deps: FeatureDeps): Promise<void> {
  const now = deps.now();
  const closing = await deps.db.select().from(connections).where(eq(connections.status, 'disconnecting'));
  for (const row of closing) {
    const asked = (row.cursors as { disconnect?: { at: string; deleteMemories: boolean } } | null)?.disconnect;
    if (asked && now.getTime() - Date.parse(asked.at) < DISCONNECT_RETRY_MS) continue;
    await deps.queues.connect.add('disconnect', { kind: 'disconnect', userId: row.userId, connectionId: row.id, deleteMemories: asked?.deleteMemories ?? false }, { jobId: `disconnect-${row.id}` });
  }

  const expired = await deps.db.delete(connectFlows).where(lt(connectFlows.expiresAt, now)).returning();
  for (const flow of expired) {
    // 동의까지 하고 끝나지 않은 것만 말로 알린다. 동의 화면을 닫고 만 것은 이벤트로 끝낸다.
    if (flow.code !== null || flow.codeVerifier === '') await fail(deps, flow.userId, 'failed', flow.state);
    else await emit(deps, flow.userId, 'connection.failed', { provider: 'google', reason: 'failed' });
  }

  // 새 암호화 키를 만들면 옛 연결 정보는 열 수 없다.
  const stale = await deps.db
    .select({ userId: connections.userId, connectionId: connections.id })
    .from(connections)
    .leftJoin(vaultKeys, eq(vaultKeys.userId, connections.userId))
    .where(and(eq(connections.status, 'connected'), isNotNull(connections.keyRecord), sql`${connections.keyRecord}->>'key_id' IS DISTINCT FROM ${vaultKeys.keyId}`));
  for (const row of stale) await markReconnect(deps, row);
}

export const linkFeature: WorkerFeature = {
  name: 'connect-link',
  connectJobs: { complete, disconnect },
  sweep,
  async chatTools(deps, ctx) {
    if (!deps.connect.enabled || !deps.connect.google) return null;
    const have = await connectedServices(deps.db, ctx.userId);
    if (have.mail && have.calendar) return null;
    return {
      tools: connectionToolSet(),
      guides: ['메일이나 일정을 봐야 하는 부탁인데 그것이 연결돼 있지 않으면 request_connection 을 부른다.'],
      run: async (calls: AgentCall[]) => {
        const envs = await deps.db.transaction((tx) =>
          createConnectCardTx(tx, {
            userId: ctx.userId,
            payload: { provider: 'google' },
            title: '구글 연결이 필요해요',
            body: '연결하면 메일을 읽고, 승인한 일정을 캘린더에 넣을 수 있어요.',
            buttonLabel: '구글 연결',
          }),
        );
        for (const env of envs) await publishEnvelope(deps.redis, ctx.userId, env);
        return calls.map((call) => ({ call, ok: true, noticed: true, endsTurn: true, text: '연결 카드를 띄웠다.' }));
      },
    };
  },
};
