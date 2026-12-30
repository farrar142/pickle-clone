// MCP: 연결·읽기·쓰기 카드·끊기(명세 18 §14, 항목 21).

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = [];

/** 받는 것: `{ client, api, signal, prefix, run }`. */
export async function mcpCheck() {
  return { skip: '확인할 것이 아직 없다' };
}
