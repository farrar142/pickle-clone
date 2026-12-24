/**
 * 작업 컴퓨터에 거는 `fetch`. 요청마다 연결을 닫는다: 지운 컴퓨터의 주소를 새 컴퓨터가 받는데, 남겨 둔 연결로
 * 보내면 첫 요청이 끊긴다(#809). 같은 기계 안의 연결이라 새로 여는 값은 작다.
 */
export const computerFetch: typeof globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  headers.set('connection', 'close');
  return globalThis.fetch(input, { ...init, headers });
};
