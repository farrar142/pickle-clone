// 적어 둔 글의 확인(명세 08 §10)과 표시 있는 허락 예외 `/v1/rules`.

export const PERMISSION_RULE_TEXT_LIMIT = 200;

/** 화면에 안 보이는 글자(제어·서식·무시되는 코드점). 모델은 읽고 사용자는 못 본다. */
export const UNSEEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/gu;

/** 사용자가 「맞아요」를 누를 때 글 전체를 보는가. */
export const shownWhole = (text: string, max: number): boolean => [...text].length <= max && text.search(UNSEEN) < 0;

/** 표시가 있는 예외. `confirmable` 이 아니면 지우기만 된다. */
export interface WireMarkedRule {
  id: string;
  text: string;
  confirmable: boolean;
}

/** `GET /v1/rules`. `paused` 는 비밀번호를 다시 정해 멈춘 예외(명세 09 §5)이고 `confirmable` 이면 다시 켤 수 있다. */
export interface RulesResponse {
  rules: WireMarkedRule[];
  paused: WireMarkedRule[];
}
