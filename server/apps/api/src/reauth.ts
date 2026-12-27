import type { Redis } from 'ioredis';

/** 「새로 로그인했다」로 치는 시간(셋째 조각 명세 §10). */
const FRESH_LOGIN_SECONDS = 300;

export interface ReauthVerifier {
  isFresh(o: { userId: string; sessionId: string; idToken?: string }): Promise<boolean>;
}

const keyOf = (sessionId: string) => `pickle:fresh-login:${sessionId}`;

/** 로그인 티켓을 바꿔 세션을 만들 때 부른다. 갱신은 로그인이 아니다. */
export async function markFreshLogin(redis: Redis, sessionId: string, at: number): Promise<void> {
  await redis.set(keyOf(sessionId), String(at), 'EX', FRESH_LOGIN_SECONDS);
}

/** 5분 안의 로그인이면 그 시각, 아니면 null. */
export async function freshLoginAt(redis: Redis, sessionId: string): Promise<number | null> {
  const at = Number(await redis.get(keyOf(sessionId)));
  // 시각이 아닌 값(이전 판의 `1`)은 모르는 것으로 본다.
  return at > 1_000_000_000_000 ? at : null;
}

/**
 * 앱은 외부 OIDC 의 `id_token` 을 받지 않는다(서버 중개 로그인). 그래서 지금 구현은 「이 세션이 5분 안의 로그인으로
 * 만들어졌는가」를 본다. 앱은 평소 로그인을 다시 하고 새 세션으로 부른다.
 */
export const sessionReauth = (redis: Redis): ReauthVerifier => ({
  isFresh: async ({ sessionId }) => (await redis.exists(keyOf(sessionId))) === 1,
});
