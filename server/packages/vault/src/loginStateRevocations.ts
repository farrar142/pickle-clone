// 로그인 상태를 지워야 했던 일(접근 끄기·새 키·항목 삭제·바꾸기)의 횟수. 도는 작업은 연 때의 값과 견줘,
// 그 사이에 늘었으면 자기 브라우저의 상태를 남기지 않는다(명세 §12). 값은 담지 않는다.

/** ioredis 가 맞는 만큼. */
export interface CounterStore {
  hincrby(key: string, field: string, by: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
  expire(key: string, seconds: number): Promise<number>;
}

const EVERY = '*';
// 작업 하나보다 길면 된다.
const TTL_SECONDS = 7 * 24 * 3600;
const keyOf = (userId: string): string => `vault:login-revoked:${userId}`;

/** `domain` 이 없으면 그 사용자의 것 전부. */
export async function revokeLoginState(redis: CounterStore, userId: string, domain?: string): Promise<void> {
  await redis.hincrby(keyOf(userId), domain ?? EVERY, 1);
  await redis.expire(keyOf(userId), TTL_SECONDS);
}

/** 지금까지의 횟수를 잡아 두고, 그 뒤에 `domain` 의 것을 지울 일이 있었는지 말하는 판정을 돌려준다. */
export async function watchLoginStateRevocations(redis: CounterStore, userId: string): Promise<() => Promise<(domain: string) => boolean>> {
  const before = await redis.hgetall(keyOf(userId));
  return async () => {
    const after = await redis.hgetall(keyOf(userId));
    return (domain) => after[EVERY] !== before[EVERY] || after[domain] !== before[domain];
  };
}
