/**
 * 계정 삭제의 뒤처리(명세 16 §7). 장부에서 `done_at` 이 빈 것을 주기적으로 집는다. 몇 번을 돌려도 같다.
 * 차례: 로그인·통화·PC 끊기 → 바깥 장부 → 연결 권한 철회 → 금고 접근 끊기 → 도는 일 기다리기 → 용건 닫기 → 객체·볼륨 → DB 행.
 * 지운 뒤 하루 동안은 객체·볼륨과 작업 없는 체크포인트를 1시간마다 다시 지운다.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { accountDeletions, adminActions, connections, contacts, financeConnections, financeFlows, invites, mcpConnections, mcpDeviceFlows, mcpFlows, mcpUserServers, partnerApplications, pcPairings, pcs, peerErrands, peerMessages, peerProposals, phoneCalls, sessions, staffAccessLogs, tasks, users, vaultKeys, type Db, type DbExecutor } from '@pickle/db';
import { cancelErrand, closeSessionCalls, cutLive, LEDGER_PREFIX, ledgerKey, PC_REQUEST_CHANNEL, postMessage, publishSessionCut, putLedger, runPeer, transferKey, type CallDeps, type LedgerEntry, type PcRequest, type PeerDeps } from '@pickle/events';
import type { Launcher } from '@pickle/computer';
import { LockBusy, UserLock } from '@pickle/core/base/userLock.js';
import type { ObjectStore } from '@pickle/storage';
import { revokeLoginState, type LoginStateStore } from '@pickle/vault';
import { COMPUTER_QUEUE_LOCKS } from '../run/userLocks.js';

/** 도는 일을 기다리는 시간. 지나면 강제로 닫는다. */
export const DRAIN_MS = 10 * 60_000;
const REVOKE_TRIES = 3;
const REVOKE_TIMEOUT_MS = 10_000;
const RETRY_FIRST_MS = 60_000;
const RETRY_MAX_MS = 60 * 60_000;
const STUCK_MS = 24 * 60 * 60_000;
const LEDGER_DAYS = 90;
/** 지운 뒤 다시 지우는 기간과 간격. */
const AFTER_MS = 24 * 60 * 60_000;
const AFTER_EVERY_MS = 60 * 60_000;
/** 상대의 채팅에 남기는 고정 문구. */
export const PEER_GONE_TEXT = '상대가 탈퇴해서 용건을 닫았어요';

const RUNNING_TASKS = ['queued', 'provisioning', 'running', 'awaiting_permission'];
const LIVE_PHONE = ['calling', 'dialing', 'active', 'waiting_owner'] as const;
/** 그 사용자의 job 이 잡는 잠금들. */
const JOB_LOCKS = ['chat-lock', ...COMPUTER_QUEUE_LOCKS, 'peer-lock', 'pc-lock'];

/** 권한을 풀 수 없다(금고 접근이 꺼짐). 다시 해도 같다. */
export class RevokeLocked extends Error {}

export interface DeletionDeps {
  db: Db;
  redis: Redis;
  now: () => Date;
  peer: PeerDeps;
  /** 바깥 삭제 장부. 여기에 쓰지 못하면 아무것도 지우지 않는다. */
  ledger: Pick<ObjectStore, 'get' | 'put'>;
  /** `store`·`launcher` 가 없으면 지우지 않고 다시 한다. */
  store?: ObjectStore;
  /** 통화를 켠 서버의 방 지우기. */
  rooms?: CallDeps['rooms'];
  launcher?: Launcher;
  loginStates?: Pick<LoginStateStore, 'delete'>;
  /** 연결 하나의 권한을 서비스에서 철회한다. 실패하면 던진다. */
  revoke?: (connection: typeof connections.$inferSelect) => Promise<void>;
  revokeTimeoutMs?: number;
  /** MCP 연결 하나의 토큰을 서버에서 철회하고 버린다(명세 18 §9). 실패하면 던진다. */
  revokeMcp?: (connection: typeof mcpConnections.$inferSelect) => Promise<void>;
  revokeFinance?: (connection: typeof financeConnections.$inferSelect) => Promise<void>;
  /** 큐·잠금의 Redis 접두사. */
  prefix: string;
}

export type DeletionOutcome = 'done' | 'waiting' | 'retry' | 'busy';

const nextKey = (deps: DeletionDeps, userId: string) => `${deps.prefix}:account-delete:next:${userId}`;
const triesKey = (deps: DeletionDeps, userId: string) => `${deps.prefix}:account-delete:tries:${userId}`;

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('timeout')), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

/** 접수 때 api 가 한 끊기를 job 도 알린다. */
async function announceCuts(deps: DeletionDeps, userId: string, sessionIds: string[]): Promise<void> {
  const { db, redis, rooms } = deps;
  await publishSessionCut(redis, sessionIds);
  await redis.del(transferKey(userId));
  await cutLive(db, redis, [userId]);
  await closeSessionCalls({ db, redis, ...(rooms ? { rooms } : {}) }, userId, 'all', deps.now().getTime());
  const mine = await db.select({ id: pcs.id }).from(pcs).where(eq(pcs.userId, userId));
  for (const { id } of mine) await redis.publish(PC_REQUEST_CHANNEL, JSON.stringify({ kind: 'revoke', userId, pcId: id } satisfies PcRequest));
}

async function ensureLedger(deps: DeletionDeps, row: typeof accountDeletions.$inferSelect): Promise<void> {
  // 잠긴 버킷에 같은 것을 거듭 쓰지 않는다.
  if (await deps.ledger.get(ledgerKey(row.userId))) return;
  await putLedger(deps.ledger, { userId: row.userId, sessionIds: row.sessionIds, requestedAt: row.requestedAt.toISOString() });
}

/** 서비스에 철회를 몇 번 해 본다. 끝내 못 해도 토큰은 지우고 넘어간다. */
async function tryRevoke(deps: DeletionDeps, revoke: () => Promise<void>): Promise<void> {
  for (let tried = 1; tried <= REVOKE_TRIES; tried += 1) {
    try {
      await withTimeout(revoke(), deps.revokeTimeoutMs ?? REVOKE_TIMEOUT_MS);
      return;
    } catch (e) {
      console.warn(JSON.stringify({ event: 'account_delete_revoke_failed', error: (e as Error).name, tried }));
      if (e instanceof RevokeLocked) return;
    }
  }
}

/** 접근이 살아 있어야 토큰을 풀 수 있어 금고를 닫기 전에 한다. */
async function revokeConnections(deps: DeletionDeps, userId: string): Promise<void> {
  const rows = await deps.db.select().from(connections).where(eq(connections.userId, userId));
  for (const row of rows) {
    if (row.provider !== 'google' || !row.keyRecord || !deps.revoke) continue;
    await tryRevoke(deps, () => deps.revoke!(row));
  }
  // 승인을 기다리는 흐름을 먼저 지워 그 뒤에 토큰이 저장되지 않게 한다.
  await deps.db.delete(financeFlows).where(eq(financeFlows.userId, userId));
  for (const row of await deps.db.select().from(financeConnections).where(eq(financeConnections.userId, userId))) {
    if (deps.revokeFinance) await tryRevoke(deps, () => deps.revokeFinance!(row));
  }
  await deps.db.delete(mcpDeviceFlows).where(eq(mcpDeviceFlows.userId, userId));
  const mcp = await deps.db.select().from(mcpConnections).where(eq(mcpConnections.userId, userId));
  for (const row of mcp) {
    if (!row.keyRecord || !deps.revokeMcp) continue;
    await tryRevoke(deps, () => deps.revokeMcp!(row));
  }
}

async function closeAccess(deps: DeletionDeps, userId: string): Promise<void> {
  await deps.db.update(vaultKeys).set({ accessUntil: deps.now() }).where(eq(vaultKeys.userId, userId));
  await revokeLoginState(deps.redis, userId);
  await deps.loginStates?.delete({ userId });
  await deps.db.delete(connections).where(eq(connections.userId, userId));
  await deps.db.delete(financeFlows).where(eq(financeFlows.userId, userId));
  await deps.db.delete(financeConnections).where(eq(financeConnections.userId, userId));
  await deps.db.delete(mcpDeviceFlows).where(eq(mcpDeviceFlows.userId, userId));
  await deps.db.delete(mcpFlows).where(eq(mcpFlows.userId, userId));
  await deps.db.delete(mcpConnections).where(eq(mcpConnections.userId, userId));
  await deps.db.delete(mcpUserServers).where(eq(mcpUserServers.userId, userId));
}

/** 기다리는 동안 다시 들어온 것도 매번 닫는다. 도는 job 이 없는 작업은 바로 닫는다. */
async function stopIdle(deps: DeletionDeps, userId: string): Promise<void> {
  const at = deps.now();
  await deps.db.update(tasks).set({ status: 'failed', finishedAt: at, handoff: null, resume: null, interrupt: null }).where(and(eq(tasks.userId, userId), inArray(tasks.status, ['queued', 'awaiting_permission'])));
}

async function stillRunning(deps: DeletionDeps, userId: string): Promise<boolean> {
  const [task] = await deps.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, userId), inArray(tasks.status, RUNNING_TASKS))).limit(1);
  if (task) return true;
  const [phone] = await deps.db.select({ id: phoneCalls.id }).from(phoneCalls).where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, [...LIVE_PHONE]), isNull(phoneCalls.deletedAt))).limit(1);
  if (phone) return true;
  return (await deps.redis.exists(...JOB_LOCKS.map((name) => `${deps.prefix}:${name}:${userId}`))) > 0;
}

async function forceStop(deps: DeletionDeps, userId: string): Promise<void> {
  const at = deps.now();
  const left = await deps.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.userId, userId), inArray(tasks.status, RUNNING_TASKS)));
  for (const t of left) await deps.launcher?.delete(t.id);
  await deps.db.update(tasks).set({ status: 'failed', finishedAt: at, handoff: null, resume: null, interrupt: null }).where(and(eq(tasks.userId, userId), inArray(tasks.status, RUNNING_TASKS)));
  await deps.db.update(phoneCalls).set({ status: 'failed', endedAt: at }).where(and(eq(phoneCalls.userId, userId), inArray(phoneCalls.status, [...LIVE_PHONE])));
}

/** 열린 용건을 닫고, 상대 쪽에서 돌던 부탁 작업을 취소하고, 상대에게 알린다. 확정한 약속은 남는다. */
async function closeErrands(deps: DeletionDeps, userId: string): Promise<void> {
  const mine = or(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, userId));
  const all = await deps.db.select().from(peerErrands).where(mine);
  const peers = new Set<string>();
  for (const e of all) {
    const asked = e.requesterId === userId;
    const other = asked ? e.responderId : e.requesterId;
    peers.add(other);
    if (e.state === 'closed') continue;
    // 내가 요청했는데 상대가 나를 막은 용건은 상대가 본 적이 없다. 닫기 전에 알려야 다시 할 때도 알린다(`clientId` 로 한 번만).
    if (!e.noRedeliver) {
      await postMessage(deps.db, deps.redis, { userId: other, role: 'pickle', kind: 'text', body: { text: PEER_GONE_TEXT }, clientId: `account-gone:${e.id}` });
    }
    // 상대가 차단돼 나에게 오지 않은 용건은 상대에게 아무것도 알리지 않는다.
    if (!asked && e.noRedeliver) {
      await deps.db.update(peerErrands).set({ state: 'closed', closedReason: 'expired', waitUntil: null, retryAt: null }).where(eq(peerErrands.id, e.id));
    } else {
      await cancelErrand(deps.peer, userId, e.id);
    }
  }
  for (const other of peers) await runPeer(deps.peer, async (w) => w.deps.tasks.cancel(w, { userId: other, peerId: userId }));
}

async function removeFiles(deps: DeletionDeps, userId: string): Promise<void> {
  if (!deps.store || !deps.launcher) throw new Error('store_or_launcher_missing');
  await deps.store.deletePrefix(`users/${userId}/`);
  await deps.launcher.removeVolume(userId);
}

/** 남는 참조만 묘비 사용자(신원·이름·생년월일이 없는 새 행)로 옮기고 원래 행을 지운다. 나머지는 cascade 가 지운다. */
async function removeRows(deps: DeletionDeps, userId: string): Promise<void> {
  const at = deps.now();
  await deps.db.transaction(async (tx) => {
    const [user] = await tx.select({ step: users.onboardingStep }).from(users).where(eq(users.id, userId)).for('update');
    if (!user) return;
    // 주소록에서 자동으로 추가한 남의 연락처는 지워 주소록 줄만 남긴다(명세 17 §6). 대화는 「탈퇴한 사용자」로 남는다.
    await tx.delete(contacts).where(and(eq(contacts.peerUserId, userId), eq(contacts.fromPhonebook, true)));
    if (await isReferenced(tx, userId)) {
      const tombstone = randomUUID();
      await tx.insert(users).values({ id: tombstone, deletedAt: at });
      // 내게만 보이던 글.
      await tx.update(peerErrands).set({ quote: '', allowQuote: null, requesterTitle: null }).where(eq(peerErrands.requesterId, userId));
      await tx.update(peerErrands).set({ responderTitle: null }).where(eq(peerErrands.responderId, userId));
      await tx.update(peerErrands).set({ requesterId: tombstone }).where(eq(peerErrands.requesterId, userId));
      await tx.update(peerErrands).set({ responderId: tombstone }).where(eq(peerErrands.responderId, userId));
      await tx.update(peerErrands).set({ turnUserId: tombstone }).where(eq(peerErrands.turnUserId, userId));
      await tx.update(peerMessages).set({ senderId: tombstone }).where(eq(peerMessages.senderId, userId));
      await tx.update(peerProposals).set({ targetUserId: tombstone }).where(eq(peerProposals.targetUserId, userId));
      await tx.update(peerProposals).set({ cancelledBy: tombstone }).where(eq(peerProposals.cancelledBy, userId));
      await tx.update(contacts).set({ peerUserId: tombstone }).where(eq(contacts.peerUserId, userId));
    }
    // 가입 중에 지우면 초대를 되돌린다.
    if (user.step !== 'done') await tx.update(invites).set({ usedBy: null, usedAt: null }).where(eq(invites.usedBy, userId));
    await tx.update(invites).set({ revokedAt: at }).where(and(eq(invites.inviterUserId, userId), isNull(invites.usedAt), isNull(invites.revokedAt)));
    await tx.delete(pcPairings).where(sql`${pcPairings.approval}->>'userId' = ${userId}`);
    // 관리자였거나 관리자가 다룬 계정의 id 를 기록에서 지운다(명세 24). 열람 기록의 대상 id 는 1년 둔다.
    await tx.update(adminActions).set({ adminId: null }).where(eq(adminActions.adminId, userId));
    await tx.update(adminActions).set({ target: null }).where(eq(adminActions.target, userId));
    await tx.update(staffAccessLogs).set({ staff: null }).where(eq(staffAccessLogs.staff, userId));
    await tx.update(partnerApplications).set({ decidedBy: null }).where(eq(partnerApplications.decidedBy, userId));
    await tx.delete(users).where(eq(users.id, userId));
    await sweepTombstones(tx);
  });
}

/** 남의 것이 나를 가리키는가. 내 행(연락처)은 cascade 로 지워지니 세지 않는다. */
async function isReferenced(tx: DbExecutor, userId: string): Promise<boolean> {
  const [errand] = await tx.select({ id: peerErrands.id }).from(peerErrands).where(or(eq(peerErrands.requesterId, userId), eq(peerErrands.responderId, userId))).limit(1);
  if (errand) return true;
  const [contact] = await tx.select({ id: contacts.id }).from(contacts).where(eq(contacts.peerUserId, userId)).limit(1);
  return !!contact;
}

/** 양쪽이 모두 묘비인 용건을 지우고, 아무도 가리키지 않는 묘비를 지운다. */
async function sweepTombstones(tx: DbExecutor): Promise<void> {
  const gone = tx.select({ id: users.id }).from(users).where(isNotNull(users.deletedAt));
  await tx.delete(peerErrands).where(and(inArray(peerErrands.requesterId, gone), inArray(peerErrands.responderId, gone)));
  await tx.delete(users).where(
    and(
      isNotNull(users.deletedAt),
      sql`NOT EXISTS (SELECT 1 FROM ${peerErrands} WHERE ${peerErrands.requesterId} = ${users.id} OR ${peerErrands.responderId} = ${users.id})`,
      sql`NOT EXISTS (SELECT 1 FROM ${contacts} WHERE ${contacts.peerUserId} = ${users.id})`,
    ),
  );
}

async function steps(deps: DeletionDeps, row: typeof accountDeletions.$inferSelect, force: boolean): Promise<'done' | 'waiting'> {
  const { userId, requestedAt } = row;
  await announceCuts(deps, userId, row.sessionIds);
  await ensureLedger(deps, row);
  if (!deps.store || !deps.launcher) throw new Error('store_or_launcher_missing');
  const [user] = await deps.db.select({ id: users.id }).from(users).where(eq(users.id, userId));
  if (user) {
    await revokeConnections(deps, userId);
    await closeAccess(deps, userId);
    await stopIdle(deps, userId);
    if (await stillRunning(deps, userId)) {
      if (!force && deps.now().getTime() - requestedAt.getTime() < DRAIN_MS) return 'waiting';
      await forceStop(deps, userId);
    }
    await closeErrands(deps, userId);
    // 객체·볼륨을 지우기 전에는 DB 행을 지우지 않는다.
    await removeFiles(deps, userId);
    await removeRows(deps, userId);
  }
  // 지우는 동안 끝난 job 이 올린 것까지.
  await removeFiles(deps, userId);
  await deps.db.update(accountDeletions).set({ doneAt: deps.now() }).where(eq(accountDeletions.userId, userId));
  return 'done';
}

export async function runDeletion(deps: DeletionDeps, userId: string, o: { force?: boolean } = {}): Promise<DeletionOutcome> {
  const lock = new UserLock(deps.redis, { prefix: deps.prefix, name: 'delete-lock', queue: false });
  try {
    return await lock.run(userId, async () => {
      const [row] = await deps.db.select().from(accountDeletions).where(and(eq(accountDeletions.userId, userId), isNull(accountDeletions.doneAt)));
      if (!row) return 'done';
      try {
        const out = await steps(deps, row, !!o.force);
        if (out === 'done') await deps.redis.del(nextKey(deps, userId), triesKey(deps, userId));
        return out;
      } catch (e) {
        const tries = await deps.redis.incr(triesKey(deps, userId));
        const stuck = deps.now().getTime() - row.requestedAt.getTime() >= STUCK_MS;
        const wait = stuck ? RETRY_MAX_MS : Math.min(RETRY_FIRST_MS * 2 ** (tries - 1), RETRY_MAX_MS);
        await deps.redis.set(nextKey(deps, userId), String(deps.now().getTime() + wait), 'PX', 2 * STUCK_MS);
        // 24시간이 지나도 못 지웠으면 운영자가 봐야 한다.
        console.error(JSON.stringify({ event: stuck ? 'account_delete_stuck' : 'account_delete_failed', userId, tries, error: (e as Error).name }));
        return 'retry';
      }
    });
  } catch (e) {
    if (e instanceof LockBusy) return 'busy';
    throw e;
  }
}

/**
 * DB·객체를 백업에서 되살린 뒤, 서비스를 열기 전에 바깥 장부의 계정을 다시 지운다. 몇 번을 돌려도 같다.
 * 못 지운 id 는 `left` 로 돌려준다.
 */
export async function redelete(deps: DeletionDeps, ledger: Pick<ObjectStore, 'list' | 'get' | 'put'>): Promise<{ done: number; left: string[] }> {
  const out = { done: 0, left: [] as string[] };
  for (const key of await ledger.list(LEDGER_PREFIX)) {
    const entry = JSON.parse(new TextDecoder().decode((await ledger.get(key))!)) as LedgerEntry;
    const requestedAt = new Date(entry.requestedAt);
    await deps.db.transaction(async (tx) => {
      await tx
        .insert(accountDeletions)
        .values({ userId: entry.userId, sessionIds: entry.sessionIds, requestedAt })
        .onConflictDoUpdate({ target: accountDeletions.userId, set: { doneAt: null } });
      await tx.update(users).set({ deletingAt: requestedAt }).where(eq(users.id, entry.userId));
      await tx.update(sessions).set({ revokedAt: deps.now() }).where(and(eq(sessions.userId, entry.userId), isNull(sessions.revokedAt)));
    });
    if ((await runDeletion({ ...deps, ledger }, entry.userId, { force: true })) === 'done') out.done += 1;
    else out.left.push(entry.userId);
  }
  return out;
}

/** 장부가 0건이면 버킷을 잘못 가리켰을 수 있어 `allowEmpty` 로 밝혀야 성공이다. */
export function redeleteExitCode(out: { done: number; left: string[] }, allowEmpty: boolean): 0 | 1 {
  return out.left.length > 0 || (out.done === 0 && !allowEmpty) ? 1 : 0;
}

/** 지운 뒤에 끝난 일이 남긴 객체·볼륨·체크포인트를 다시 지운다. */
async function sweepAfter(deps: DeletionDeps): Promise<void> {
  const done = await deps.db.select({ userId: accountDeletions.userId }).from(accountDeletions).where(gte(accountDeletions.doneAt, new Date(deps.now().getTime() - AFTER_MS)));
  let swept = false;
  for (const { userId } of done) {
    const key = `${deps.prefix}:account-delete:after:${userId}`;
    if (Number(await deps.redis.get(key)) > deps.now().getTime()) continue;
    try {
      await removeFiles(deps, userId);
      await deps.redis.set(key, String(deps.now().getTime() + AFTER_EVERY_MS), 'PX', 2 * AFTER_MS);
      swept = true;
    } catch (e) {
      console.warn(JSON.stringify({ event: 'account_delete_resweep_failed', userId, error: (e as Error).name }));
    }
  }
  if (!swept) return;
  // 체크포인트의 thread_id 는 작업 id 다. FK 가 없어 작업 행이 지워진 뒤에 쓴 것은 남는다.
  for (const table of ['checkpoint_writes', 'checkpoint_blobs', 'checkpoints']) {
    await deps.db.execute(sql`DELETE FROM ${sql.identifier(table)} c WHERE NOT EXISTS (SELECT 1 FROM ${tasks} WHERE ${tasks.id}::text = c.thread_id)`);
  }
}

/** 남은 삭제를 하나씩 잇고, 지운 지 하루 안의 것을 다시 쓸고, 오래된 장부 행을 지운다. */
export async function sweepDeletions(deps: DeletionDeps): Promise<void> {
  const open = await deps.db.select({ userId: accountDeletions.userId }).from(accountDeletions).where(isNull(accountDeletions.doneAt));
  for (const { userId } of open) {
    if (Number(await deps.redis.get(nextKey(deps, userId))) > deps.now().getTime()) continue;
    await runDeletion(deps, userId);
  }
  await sweepAfter(deps);
  await deps.db.delete(accountDeletions).where(and(isNotNull(accountDeletions.doneAt), lt(accountDeletions.requestedAt, new Date(deps.now().getTime() - LEDGER_DAYS * 24 * 60 * 60_000))));
}
