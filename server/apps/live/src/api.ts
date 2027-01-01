// api 의 내부 API. 410 만 「끝난 세션」이고 그 밖의 실패는 던진다(부르는 쪽이 다시 보낸다).
import { LIVE_ACTIVITY_PATH, LIVE_GONE_STATUS, LIVE_LEFT_PATH, LIVE_SESSIONS_PATH, type LiveInternalApi } from '@pickle/protocol';

const TIMEOUT_MS = 5000;

export function httpLiveApi(o: { apiUrl: string; internalToken: string }): LiveInternalApi {
  const post = async <T>(path: string, body: unknown): Promise<T | null> => {
    const res = await fetch(`${o.apiUrl}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${o.internalToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === LIVE_GONE_STATUS) return null;
    if (!res.ok) throw new Error(`내부 API ${res.status}`);
    return (await res.json()) as T;
  };
  return {
    openSession: (req) => post(LIVE_SESSIONS_PATH, req),
    activity: (req) => post(LIVE_ACTIVITY_PATH, req),
    left: async (req) => void (await post(LIVE_LEFT_PATH, req)),
  };
}
