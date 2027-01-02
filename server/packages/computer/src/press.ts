/** 누르는 순간의 실제 요소와 그때의 페이지. */
export interface Press {
  /** 누르는 것의 접근성 이름과 보이는 글. 읽지 못했거나 이름이 없으면 빈 목록. */
  names: string[];
  /** 고르거나 적기만 하는 것(라디오·체크·탭·입력칸 등). */
  pick: boolean;
  role: string;
  /** 스크립트를 달지 않은 링크면 그 주소. */
  link?: string;
  /** 누르는 것 둘레의 글. */
  around: string;
  title: string;
  url: string;
  cardField: boolean;
  /** 보이는 비밀번호·인증번호 칸이 있다. 없으면(모르면) 거짓이다. */
  secretField?: boolean;
  /** 누르는 것이나 화면의 글을 읽지 못했다. 빈 값이 「없다」는 뜻이 아니다. */
  unread?: boolean;
  headings: string[];
  text: string;
}

/** 누르기 직전에 부른다. 글을 돌려주면 누르지 않고 그 글을 도구 결과로 낸다. 함수를 돌려주면 누름이 나가지 않은 것이 분명할 때 부른다. */
export type PressGate = (press: Press) => Promise<string | (() => Promise<void>) | null>;
