// 공개 범위: 「말하지 않음」인 상대 대화에 기억이 없음(명세 18 §14, 항목 22).

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = [];

/** 받는 것: `{ client, api, signal, prefix, run }`. */
export async function peerShareCheck() {
  return { skip: '확인할 것이 아직 없다' };
}
