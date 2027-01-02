/**
 * 브라우저 직접 조작의 worker 쪽(넷째 조각 명세 `docs/spec/04-live-view.md` §5~§7): 요청을 열고, 영상을 켜고 끄며
 * 답을 기다린다. 재개 job 은 없다: 컨테이너가 내려가면 끝이다.
 */
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { logFailure } from '@pickle/agent';
import type { ComputerEndpoint, ComputerHost, LiveStream, TakeoverRun, TakeoverScreen } from '@pickle/computer';
import { cards, permissionRequests, taskSteps, tasks, type Db, type DbExecutor, type TakeoverResult } from '@pickle/db';
import { closeTakeover, createTakeoverTx, limitNow, patchCardTx, permissionChannel, publishEnvelope, readTakeover, type TakeoverPush, subscriberConnection } from '@pickle/events';
import { liveConnKey, liveHostKey, liveLeaseKey, LIVE_LEASE_RENEW_MS, LIVE_LEASE_TTL_SECONDS, takeoverChannel, TAKEOVER_PREPARE, type LiveConnValue, TAKEOVER_UNLIMITED_SECONDS } from '@pickle/protocol';
import { drivenTasks, releaseContainer, spareFirst, type PermissionLimits } from '@pickle/core/task/permission.js';
import { transitionTask } from '@pickle/core/task/taskState.js';

/** 직접 조작을 쓰는 배포의 설정. 없으면 도구를 모델에 보이지 않는다. */
export interface LiveDeps {
  host: ComputerHost;
  stream: LiveStream;
  holdSeconds: number;
  driveSeconds: number;
}

/** 저장한 기다림·조작 시간을 얹은 설정. 넘기기를 시작할 때 읽는다. */
export async function liveNow(db: Db, live: LiveDeps): Promise<LiveDeps> {
  const now = async (key: 'takeoverHoldSeconds' | 'takeoverDriveSeconds', env: number) =>
    (await limitNow(db, key, env === TAKEOVER_UNLIMITED_SECONDS ? null : env)) ?? TAKEOVER_UNLIMITED_SECONDS;
  return { ...live, holdSeconds: await now('takeoverHoldSeconds', live.holdSeconds), driveSeconds: await now('takeoverDriveSeconds', live.driveSeconds) };
}

export const TAKEOVER_WAITING_LABEL = '직접 하기를 기다리는 중';
export const TAKEOVER_QUEUED_LABEL = '직접 하기가 끝나면 시작해요';

/** 컨테이너 최대 나이가 다하기 전에 닫는 여유. */
const CAP_MARGIN_MS = 60_000;
/** `done` 때 `capAt` 까지 이보다 적게 남았으면 같은 화면에서 이어 가지 않는다. */
export const CLOSING_MS = 5 * 60_000;
/** 마감 타이머는 이보다 짧게 걸지 않는다. */
const MIN_TIMER_MS = 500;
const CONN_ERROR = '화면을 열지 못했어요';

/** 작업이 지금 쓰는 컨테이너의 원격 화면. */
export interface TakeoverTarget {
  endpoint: ComputerEndpoint;
  screen: TakeoverScreen;
}

export interface OpenedTakeover {
  requestId: string;
  cardId: string;
  push: TakeoverPush;
  run: TakeoverRun;
  capAt: Date;
}

export interface OpenInput {
  userId: string;
  taskId: string;
  taskCardId: string;
  callId: string;
  reason: string;
  target: TakeoverTarget;
  /** 사용자가 스스로 시작했다. */
  byUser?: boolean;
  /** `permission.ts` 의 `WaitInput.seq` 와 같다. */
  seq: number;
  /** `permission.ts` 의 `WaitInput.keep` 과 같다. */
  keep: () => Promise<void>;
  now: Date;
}

/**
 * 넘기기가 쥘 자리. 동시 상한(`maxTakeovers`, 칸 수를 넘지 않는다)만큼 넘기기가 있거나 비킬 대기가 모자라면 `null`,
 * 아니면 비키게 할 대기들. 넘기기끼리는 칸을 다 쓸 수 있다.
 */
export async function holdingRoom(db: DbExecutor, limits: PermissionLimits, now: Date) {
  const holding = await db
    .select({ requestId: permissionRequests.id, taskId: permissionRequests.taskId, kind: permissionRequests.kind, code: sql<boolean>`coalesce(${permissionRequests.vault}->>'form', '') = 'code'` })
    .from(permissionRequests)
    .where(and(eq(permissionRequests.status, 'open'), isNull(permissionRequests.containerReleasedAt), gt(permissionRequests.holdUntil, now)))
    .orderBy(asc(permissionRequests.createdAt));
  const takeovers = holding.filter((h) => h.kind === 'takeover').length;
  const over = holding.length + 1 - Math.max(limits.slots - 1, takeovers + 1);
  const yieldable = spareFirst(holding.filter((h) => !h.code && h.kind !== 'takeover'), await drivenTasks(db, holding.map((h) => h.taskId)));
  if (takeovers >= Math.min(limits.maxTakeovers, limits.slots) || over > yieldable.length) return null;
  return { yieldable: yieldable.slice(0, Math.max(0, over)) };
}

/**
 * 컨테이너의 남은 나이 안에 넘기기의 상한. 기다림과 조작 시간이 이보다 길면 거기까지로 줄고(마감이 `capAt` 을 넘지 않는다),
 * 각각 1분(더 짧게 정했으면 그만큼)도 남지 않았으면 `null`.
 */
export function takeoverCap(live: LiveDeps, target: TakeoverTarget, now: Date): Date | null {
  const expiresAt = target.endpoint.expiresAt ? Date.parse(target.endpoint.expiresAt) : Number.NaN;
  const capAt = new Date(expiresAt - CAP_MARGIN_MS);
  const need = (seconds: number) => Math.min(seconds, 60);
  return capAt.getTime() - now.getTime() >= (need(live.holdSeconds) + need(live.driveSeconds)) * 1000 ? capAt : null;
}

/** 넘길 수 없으면 `null`(모델에는 거절 글 하나). 열면 작업은 `awaiting_permission` 이다. */
export async function openTakeover(deps: { db: Db; redis: Redis }, live: LiveDeps, limits: PermissionLimits, a: OpenInput): Promise<OpenedTakeover | null> {
  const { db, redis } = deps;
  const capAt = takeoverCap(live, a.target, a.now);
  if (!capAt) return null;
  const host = a.target.screen.frontHost();
  if (!host) return null;

  // 카드 칸 비우기·입력 지켜보기를 요청이 보이기 전에 끝낸다(보인 뒤에는 누가 언제든 넘겨받는다).
  const sink: { publishHost?: (host: string) => Promise<void> } = {};
  let run: TakeoverRun;
  try {
    run = await a.target.screen.start({ onHost: (h) => void sink.publishHost?.(h) });
  } catch (e) {
    logFailure('takeover_screen_not_ready', { taskId: a.taskId }, e);
    return null;
  }
  const opened = await db
    .transaction(async (tx) => {
      // 쥔 대기의 수는 허락 대기와 같은 잠금으로 센다.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('pickle:permission-holding'))`);
      const room = await holdingRoom(tx, limits, a.now);
      if (!room) return null;
      await tx.select({ id: cards.id }).from(cards).where(eq(cards.id, a.taskCardId)).for('update');
      // 그만두거나 바꾸라는 말이 와 있으면 카드를 만들지 않는다.
      if (!(await transitionTask(tx, a.taskId, 'awaiting_permission', { unlessInterrupted: true }))) return null;
      await a.keep();
      await tx.update(tasks).set({ resume: null }).where(eq(tasks.id, a.taskId));
      const created = await createTakeoverTx(tx, { userId: a.userId, taskId: a.taskId, callId: a.callId, host, reason: a.reason, capAt, holdSeconds: live.holdSeconds, driveSeconds: live.driveSeconds, byUser: a.byUser });
      const { seq } = a;
      await tx.insert(taskSteps).values({ taskId: a.taskId, seq, tool: 'request_takeover', label: TAKEOVER_WAITING_LABEL, input: { reason: a.reason }, startedAt: a.now, endedAt: a.now });
      const patched = await patchCardTx(tx, {
        userId: a.userId,
        cardId: a.taskCardId,
        ops: [
          { op: 'add', path: '/steps/-', value: { seq, tool: 'request_takeover', label: TAKEOVER_WAITING_LABEL } },
          { op: 'replace', path: '/status', value: 'awaiting_permission' },
          { op: 'replace', path: '/currentLabel', value: TAKEOVER_WAITING_LABEL },
        ],
      });
      const yielded: Array<{ requestId: string; taskId: string }> = [];
      for (const h of room.yieldable) {
        if (await releaseContainer(tx, h.requestId, a.now)) yielded.push(h);
      }
      return { created, envs: [...created.envs, patched.env], yielded };
    })
    .catch(async (e) => {
      await run.finish().catch((fe) => logFailure('takeover_screen_not_restored', { taskId: a.taskId }, fe));
      throw e;
    });
  if (!opened) {
    await run.finish();
    return null;
  }
  const { created } = opened;
  sink.publishHost = hostWriter(redis, created.requestId, capAt);
  await sink.publishHost(a.target.screen.frontHost());
  for (const env of opened.envs) await publishEnvelope(redis, a.userId, env);
  for (const y of opened.yielded) await redis.publish(permissionChannel(y.taskId), y.requestId);
  return { requestId: created.requestId, cardId: created.card.cardId, push: created.push, run, capAt };
}

const ttlSeconds = (capAt: Date): number => Math.max(1, Math.ceil((capAt.getTime() - Date.now()) / 1000));

const hostWriter = (redis: Redis, requestId: string, capAt: Date) => async (host: string): Promise<void> => {
  const key = liveHostKey(requestId);
  await redis
    .multi()
    .set(key, host, 'EX', ttlSeconds(capAt))
    .publish(key, host)
    .exec()
    .catch((e) => logFailure('takeover_host_not_published', { requestId }, e));
};

export interface AwaitTakeover {
  taskId: string;
  requestId: string;
  capAt: Date;
  target: TakeoverTarget;
  /** 알림을 놓쳤을 때 다시 읽는 간격. */
  pollMs: number;
  now: () => Date;
  stop?: AbortSignal;
  alive?: () => Promise<boolean>;
}

export interface TakeoverEnded {
  result: TakeoverResult;
  /** 누가 한 번이라도 넘겨받았다. */
  opened: boolean;
}

/**
 * 답이 올 때까지 기다린다. 마감은 행의 `hold_until` 하나라 알림이 오거나 타이머가 울릴 때마다 다시 읽는다.
 * 구독·DB 오류로는 끝내지 않는다. 넘겨받을 수 있는 동안 lease 를 잇고, `prepare` 가 오면 영상을 켠다.
 */
export async function awaitTakeover(deps: { db: Db; redis: Redis }, live: LiveDeps, o: AwaitTakeover): Promise<TakeoverEnded> {
  const { db, redis } = deps;
  const sub = subscriberConnection(redis);
  let wake = (): void => {};
  let dirty = false;
  const poke = (): void => {
    dirty = true;
    wake();
  };
  let preparing: Promise<void> | null = null;
  const conn = (value: LiveConnValue): Promise<unknown> => redis.set(liveConnKey(o.requestId), JSON.stringify(value), 'EX', ttlSeconds(o.capAt));
  const prepare = async (): Promise<void> => {
    try {
      await conn({ state: 'preparing' });
      await live.host.attachLive(o.taskId);
      await conn({ state: 'ready', connection: await live.stream.start(o.target.endpoint) });
    } catch (e) {
      logFailure('takeover_prepare_failed', { taskId: o.taskId }, e);
      await conn({ state: 'error', error: CONN_ERROR }).catch(() => {});
    }
  };
  const renew = (): void => void redis.set(liveLeaseKey(o.requestId), '1', 'EX', LIVE_LEASE_TTL_SECONDS).catch(() => {});
  renew();
  const lease = setInterval(renew, LIVE_LEASE_RENEW_MS);
  o.stop?.addEventListener('abort', poke);
  try {
    sub.on('message', (channel: string, message: string) => {
      if (channel !== takeoverChannel(o.requestId)) return poke();
      if (message === TAKEOVER_PREPARE) preparing ??= prepare().finally(() => (preparing = null));
    });
    sub.on('error', (e) => logFailure('takeover_subscribe_failed', { taskId: o.taskId }, e));
    await sub.subscribe(permissionChannel(o.taskId), takeoverChannel(o.requestId)).catch((e) => logFailure('takeover_subscribe_failed', { taskId: o.taskId }, e));
    const lose = async (): Promise<boolean> => (await closeTakeover(db, redis, { requestId: o.requestId, result: 'lost' })) !== null;
    for (;;) {
      dirty = false;
      let waitMs = o.pollMs;
      try {
        const view = await readTakeover(db, o.requestId);
        // 행이 없으면(계정 삭제 등) 기다릴 것이 없다.
        if (!view) return { result: 'lost', opened: false };
        if (view.status === 'answered') return { result: view.result ?? 'lost', opened: view.session > 0 };
        if (o.stop?.aborted || (o.alive && !(await o.alive()))) {
          if (await lose()) return { result: 'lost', opened: view.session > 0 };
          continue;
        }
        if (view.remainingMs === 0 && (await closeTakeover(db, redis, { requestId: o.requestId, result: 'timeout' }))) return { result: 'timeout', opened: view.session > 0 };
        // 0행이면 늘리기가 먼저였다: 마감을 다시 읽어 건다.
        waitMs = Math.max(MIN_TIMER_MS, Math.min(o.pollMs, view.remainingMs));
      } catch (e) {
        logFailure('takeover_wait_failed', { taskId: o.taskId }, e);
        // `capAt` 을 지나도록 읽지 못하면 계속할 수 없다.
        if (o.stop?.aborted || o.now() >= o.capAt) return { result: 'lost', opened: true };
      }
      let timer: NodeJS.Timeout | undefined;
      await new Promise<void>((resolve) => {
        wake = resolve;
        if (dirty) return resolve();
        timer = setTimeout(resolve, waitMs);
      });
      clearTimeout(timer);
    }
  } finally {
    clearInterval(lease);
    o.stop?.removeEventListener('abort', poke);
    sub.disconnect();
    await preparing;
  }
}

/** 영상의 흔적(접속 정보·lease·호스트)을 지운다. */
export async function forgetLive(redis: Redis, requestId: string): Promise<void> {
  await redis.del(liveConnKey(requestId), liveLeaseKey(requestId), liveHostKey(requestId));
}

/**
 * 조작을 끝맺는다: 영상을 끄고 확인한 뒤에야 화면을 만진다(입력값 가리기·화면 사진 차단·남은 창 하나).
 * false 면 컨테이너를 남길 수 없다.
 */
export async function endTakeover(live: LiveDeps, o: { taskId: string; requestId: string; target: TakeoverTarget; run: TakeoverRun }, redis: Redis): Promise<boolean> {
  try {
    await live.stream.stop(o.target.endpoint);
    await o.run.finish();
    return true;
  } catch (e) {
    logFailure('takeover_not_ended', { taskId: o.taskId }, e);
    return false;
  } finally {
    await live.host.detachLive(o.taskId).catch((e) => logFailure('takeover_live_not_detached', { taskId: o.taskId }, e));
    await forgetLive(redis, o.requestId).catch((e) => logFailure('takeover_keys_left', { taskId: o.taskId }, e));
  }
}
