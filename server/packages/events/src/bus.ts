import { Redis } from 'ioredis';
import { appendEvent, type DbExecutor } from '@pickle/db';
import type { ServerEventType } from '@pickle/protocol';
import { eventChannel, type Envelope } from './envelope.js';
import { refreshScheduleBubbles } from './scheduleBubble.js';

export { eventChannel, publishEnvelope, type Envelope } from './envelope.js';

/** 허락 답이 확정됐음을 기다리는 job 에 알리는 채널. */
export const permissionChannel = (taskId: string): string => `pickle:permission:${taskId}`;
/** 같은 사용자의 다른 job 이 컴퓨터를 기다린다. 메시지는 보내는 job 의 작업 id 다. */
export const preemptChannel = (userId: string): string => `pickle:preempt:${userId}`;
/** 시험(`/__dev/calls/{id}/say`)의 글이 api 에서 음성 에이전트로 가는 채널. */
export const callSayChannel = (callId: string): string => `pickle:call-say:${callId}`;
/** 세션 하나가 폐기됐음을 그 세션의 열린 연결에 알리는 채널(명세 09 §5). */
export const sessionCutChannel = (sessionId: string): string => `pickle:session-cut:${sessionId}`;
const statusKey = (userId: string): string => `pickle:status:${userId}`;
/** 상태 줄이 어떤 이유로 안 지워져도 이 시간 뒤엔 사라진다. */
/** worker 가 차례 도중 갱신한다. 죽으면 이 시간 뒤에 사라진다. */
export const STATUS_TTL_SECONDS = 60;

export function createRedis(url: string): Redis {
  return new Redis(url, { maxRetriesPerRequest: null });
}

/**
 * 구독 전용 연결. 구독은 늘 이것으로 연다.
 * ready 확인(`INFO`)을 켜면, 연결·재연결 중에 나간 `SUBSCRIBE` 뒤의 `INFO` 가 거절돼 연결이 끊기고 알림을 놓친다.
 */
export function subscriberConnection(redis: Redis): Redis {
  return redis.duplicate({ enableReadyCheck: false });
}

/**
 * 이벤트를 쓰고(번호는 사용자 행 잠금으로 직렬화) 커밋 뒤에 발행한다.
 * 이미 트랜잭션 안이면 `publishAfterCommit` 쪽을 쓰고 이 함수는 부르지 않는다.
 */
export async function publishEvent(db: DbExecutor, redis: Redis, userId: string, type: ServerEventType, payload: object): Promise<Envelope> {
  const ev = await appendEvent(db, userId, type, payload);
  const env: Envelope = { id: ev.seq, type: ev.type, ts: ev.createdAt.toISOString(), payload: ev.payload };
  await redis.publish(eventChannel(userId), JSON.stringify(env));
  // 예약이 바뀐 곳은 모두 이 알림을 낸다. 채팅의 예약 말풍선도 여기서 따라간다.
  if (type === 'schedule.updated') await refreshScheduleBubbles(db, redis, userId, (payload as { scheduleId: string }).scheduleId);
  return env;
}

/** `status.changed`: 번호 없이, DB 에 남기지 않고 보낸다. 현재 값은 `hello` 용으로 Redis 에 둔다. */
export async function publishStatus(redis: Redis, userId: string, text: string | null, now: Date = new Date()): Promise<void> {
  if (text === null) await redis.del(statusKey(userId));
  else await redis.set(statusKey(userId), text, 'EX', STATUS_TTL_SECONDS);
  const env: Envelope = { type: 'status.changed', ts: now.toISOString(), payload: { text } };
  await redis.publish(eventChannel(userId), JSON.stringify(env));
}

/** 보낸 말의 전달·읽음(명세 21 §16.2). 번호 없이, DB 에 남기지 않고 보낸다. 놓친 앱은 뒤의 답으로 안다. */
export async function publishReceipt(redis: Redis, userId: string, messageIds: string[], state: 'delivered' | 'read', now: Date = new Date()): Promise<void> {
  const env: Envelope = { type: 'message.receipt', ts: now.toISOString(), payload: { messageIds, state } };
  await redis.publish(eventChannel(userId), JSON.stringify(env));
}

/** `transfer.changed`(명세 13): 번호 없이, DB 에 남기지 않고 보낸다. */
export async function publishTransfer(redis: Redis, userId: string, requestId: string, state: 'claimed' | 'sealed' | 'cancelled', now: Date = new Date()): Promise<void> {
  const env: Envelope = { type: 'transfer.changed', ts: now.toISOString(), payload: { requestId, state } };
  await redis.publish(eventChannel(userId), JSON.stringify(env));
}

/** 보관함 키 옮기기(명세 13)의 요청. 계정마다 하나다. */
export const transferKey = (userId: string) => `pickle:vault:transfer:${userId}`;
/** 값을 꺼낸 시각. 알림 job 이 보고 보낼지 정한다. */
export const transferTakenKey = (requestId: string) => `pickle:vault:transfer-taken:${requestId}`;

// KEYS: 꺼낸 표시, 요청. ARGV: 요청 id. 한 번에 읽어 그 사이의 꺼내기를 놓치지 않는다.
const TAKEN_AT = `
local at = redis.call('get', KEYS[1])
if at then return at end
local raw = redis.call('get', KEYS[2])
if raw and cjson.decode(raw).id == ARGV[1] then return 'pending' end
return false
`;

/** 값을 꺼냈으면 그 시각, 아직 꺼낼 수 있으면 `pending`, 꺼내지 않고 끝났으면 null. */
export async function transferTakenAt(redis: Redis, userId: string, requestId: string): Promise<number | 'pending' | null> {
  const at = (await redis.eval(TAKEN_AT, 2, transferTakenKey(requestId), transferKey(userId), requestId)) as string | null;
  return at === null || at === 'pending' ? at : Number(at);
}

export async function currentStatus(redis: Redis, userId: string): Promise<string | null> {
  return redis.get(statusKey(userId));
}

/** 폐기한 세션의 열린 WebSocket 을 바로 닫게 한다. 폐기를 DB 에 적은 뒤에 부른다. */
export async function publishSessionCut(redis: Redis, sessionIds: string[]): Promise<void> {
  for (const id of sessionIds) await redis.publish(sessionCutChannel(id), '{}');
}
