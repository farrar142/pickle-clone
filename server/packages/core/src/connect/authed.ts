// 연결한 앱의 토큰을 붙여 요청하는 곳(명세 03 §11). 부르는 쪽은 토큰을 보지 않는다.

/** 연결의 자격으로 보내는 `fetch`. `authorization` 은 여기서 붙으므로 `headers` 에 적지 않는다. */
export type AuthedFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export const bearerFetch =
  (token: string): AuthedFetch =>
  (url, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${token}`);
    return fetch(url, { ...init, headers });
  };
