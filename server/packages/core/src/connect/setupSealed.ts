// 설정 맡기기가 휴대폰에 넘기는 잠긴 앱 비밀번호(명세 21 §10). Redis 에만 잠깐 둔다.
// `sealed` 는 휴대폰만 여는 글이고, `waiting` 은 아직 받지 않았다는 표시다. 받기·취소·만료 가운데 `waiting` 을 지운 하나만 뒷일을 한다.
import type { Redis } from 'ioredis';
import { NAVER_SETUP_TTL_SECONDS, type NaverSetupSealed } from '@pickle/protocol';

const sealedKey = (userId: string, taskId: string) => `naver_setup:sealed:${userId}:${taskId}`;
const pressedKey = (userId: string, taskId: string) => `naver_setup:pressed:${userId}:${taskId}`;
const waitingKey = (userId: string, taskId: string) => `naver_setup:waiting:${userId}:${taskId}`;

export async function putSealedSetup(redis: Redis, o: { userId: string; taskId: string; cardId: string; sealed: NaverSetupSealed }): Promise<void> {
  await redis
    .multi()
    .set(sealedKey(o.userId, o.taskId), JSON.stringify(o.sealed), 'EX', NAVER_SETUP_TTL_SECONDS)
    // 만료를 알리는 일이 늦어도 표시는 남아 있어야 한다.
    .set(waitingKey(o.userId, o.taskId), o.cardId, 'EX', NAVER_SETUP_TTL_SECONDS * 6)
    .exec();
}

export async function readSealedSetup(redis: Redis, userId: string, taskId: string): Promise<NaverSetupSealed | null> {
  const value = await redis.get(sealedKey(userId, taskId));
  return value ? (JSON.parse(value) as NaverSetupSealed) : null;
}

/** 잠긴 글을 지운다. 아직 받지 않은 것을 이 부름이 치웠으면 그 작업의 카드 id, 아니면 null. */
export async function dropSealedSetup(redis: Redis, userId: string, taskId: string): Promise<string | null> {
  const results = await redis.multi().get(waitingKey(userId, taskId)).del(waitingKey(userId, taskId)).del(sealedKey(userId, taskId)).exec();
  return (results?.[0]?.[1] as string | null) ?? null;
}

/** 「생성하기」를 누른다. worker 가 죽어도 정리가 알 수 있게 누르기 전에 적는다. */
export async function markSetupPressed(redis: Redis, userId: string, taskId: string): Promise<void> {
  await redis.set(pressedKey(userId, taskId), '1', 'EX', 7 * 24 * 60 * 60);
}

export async function setupWasPressed(redis: Redis, userId: string, taskId: string): Promise<boolean> {
  return (await redis.exists(pressedKey(userId, taskId))) === 1;
}
