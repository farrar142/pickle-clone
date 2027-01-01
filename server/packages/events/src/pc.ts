import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { pcCommands, pcs, tasks, type Db, type DbExecutor } from '@pickle/db';
import { PC_NOT_DONE_TEXT, PC_STOPPED_TEXT } from '@pickle/protocol';
import type { PcCall, PcDirectory, PcReply, PcSummary } from '@pickle/pc-protocol';
import { subscriberConnection } from './bus.js';
import type { PcStop } from './stoppedText.js';

/** worker → api. PC 의 연결은 api 가 쥐고 있다(명세 08 §14). */
export const PC_REQUEST_CHANNEL = 'pickle:pc:requests';
export const pcReplyChannel = (callId: string): string => `pickle:pc:reply:${callId}`;
/** PC 가 접속하면 알린다(`PcOnline`). 「PC 기다림」을 이어 가는 쪽이 듣는다. */
export const PC_ONLINE_CHANNEL = 'pickle:pc:online';
/** 켜짐 표시. api 가 연결이 살아 있는 동안 갱신한다. */
export const pcOnlineKey = (pcId: string): string => `pickle:pc:on:${pcId}`;

export interface PcOnline {
  userId: string;
  pcId: string;
}

export type PcRequest =
  | { kind: 'send'; userId: string; pcId: string; call: PcCall; timeoutMs: number }
  | { kind: 'cancel'; userId: string; pcId: string; callId: string }
  | { kind: 'release'; userId: string; pcId: string; taskId: string }
  /** 그 PC 의 연결을 닫는다(계정 삭제). */
  | { kind: 'revoke'; userId: string; pcId: string }
  /** 등록은 두고 지금 연결만 닫는다(계정 정지). */
  | { kind: 'disconnect'; userId: string; pcId: string }
  /** 기다리던 쪽이 그만 기다린다. PC 에는 알리지 않는다. */
  | { kind: 'forget'; callId: string };

/** 끊지 않은 내 PC, 등록한 순서. */
export async function listPcs(db: Db, redis: Redis, userId: string) {
  const rows = await db.select().from(pcs).where(and(eq(pcs.userId, userId), isNull(pcs.revokedAt))).orderBy(asc(pcs.createdAt), asc(pcs.id));
  const online = rows.length > 0 ? await redis.mget(rows.map((r) => pcOnlineKey(r.id))) : [];
  return rows.map((r, i) => ({ ...r, online: online[i] !== null }));
}

/** api 가 쥔 연결에 Redis 로 요청하고 답을 기다린다. */
export class WsPcDirectory implements PcDirectory {
  private readonly sub: Redis;
  private readonly waiting = new Map<string, (reply: PcReply) => void>();

  constructor(private readonly db: Db, private readonly redis: Redis) {
    this.sub = subscriberConnection(redis);
    this.sub.on('message', (channel: string, raw: string) => this.waiting.get(channel)?.(JSON.parse(raw) as PcReply));
  }

  async list(userId: string): Promise<PcSummary[]> {
    const rows = await listPcs(this.db, this.redis, userId);
    return rows.map(({ id, name, online, lastSeenAt, version, screen }) => ({ id, name, online, lastSeenAt, version, screen }));
  }

  async send(userId: string, pcId: string, call: PcCall, { timeoutMs }: { timeoutMs: number }): Promise<PcReply> {
    const channel = pcReplyChannel(call.id);
    let timer: NodeJS.Timeout | undefined;
    let timedOut = false;
    const reply = new Promise<PcReply>((resolve) => {
      this.waiting.set(channel, resolve);
      timer = setTimeout(() => {
        timedOut = true;
        resolve({ status: 'timeout' });
      }, timeoutMs);
    });
    try {
      // 답을 놓치지 않게 귀를 먼저 연다.
      await this.sub.subscribe(channel);
      const heard = await this.publish({ kind: 'send', userId, pcId, call, timeoutMs });
      // 듣는 api 가 없으면 닿을 길이 없다.
      if (heard === 0) return { status: 'offline' };
      const result = await reply;
      if (timedOut) await this.publish({ kind: 'forget', callId: call.id });
      return result;
    } finally {
      clearTimeout(timer);
      this.waiting.delete(channel);
      await this.sub.unsubscribe(channel).catch(() => {});
    }
  }

  async cancel(userId: string, pcId: string, callId: string): Promise<void> {
    await this.publish({ kind: 'cancel', userId, pcId, callId });
  }

  async release(userId: string, pcId: string, taskId: string): Promise<void> {
    await this.publish({ kind: 'release', userId, pcId, taskId });
  }

  close(): void {
    this.sub.disconnect();
  }

  private publish(request: PcRequest): Promise<number> {
    return this.redis.publish(PC_REQUEST_CHANNEL, JSON.stringify(request));
  }
}

/** 그만둔 일이 PC 에서 어디까지 갔는지. PC 에 시킨 일이 아니면 undefined. */
export async function pcStopOf(db: DbExecutor, taskId: string): Promise<PcStop | undefined> {
  const [task] = await db.select({ pcTask: tasks.pcTask, pcId: tasks.pcId }).from(tasks).where(eq(tasks.id, taskId));
  if (!task?.pcTask && !task?.pcId) return undefined;
  const rows = await db.select({ outcome: pcCommands.outcome }).from(pcCommands).where(eq(pcCommands.taskId, taskId));
  if (rows.some((r) => r.outcome === 'stopped')) return 'stopped';
  if (rows.some((r) => r.outcome === 'unknown')) return 'unknown';
  return rows.some((r) => r.outcome === 'ran' || r.outcome === 'approved' || r.outcome === 'failed') ? 'ran' : 'none';
}

/**
 * 내 PC 작업이 하지 않고 끝날 때 카드·푸시가 쓰는 말. PC 작업이 아니면 undefined(「그만뒀어요」 그대로).
 * [stoppedByUser] 는 「멈추기」로 끝낸 것: 이미 돌았으면 「멈췄어요」, 허락하지 않아 끝났으면 「하지 않았어요」.
 */
export async function pcEndedText(db: DbExecutor, taskId: string, stoppedByUser: boolean, acted = false): Promise<string | undefined> {
  const stop = await pcStopOf(db, taskId);
  if (stop === undefined) return undefined;
  return stop === 'stopped' || stop === 'unknown' || (stoppedByUser && (acted || stop === 'ran')) ? PC_STOPPED_TEXT : PC_NOT_DONE_TEXT;
}
