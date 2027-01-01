// 연락처 그룹과 추가 대화(명세 16 §9).
export const GROUP_NAME_MAX = 20;
export const GROUPS_MAX = 20;
export const CONVERSATION_TITLE_MAX = 40;
export const CONVERSATIONS_PAGE = 30;

export interface ContactGroupDto {
  id: string;
  name: string;
  contactIds: string[];
}

export interface ContactGroupsResponse {
  groups: ContactGroupDto[];
}

/** 용건(`peer`) 또는 전화 기록(`phone`) 하나. */
export interface ConversationDto {
  kind: 'peer' | 'phone';
  /** 용건 id 또는 전화 id. */
  id: string;
  name: string;
  /** 내가 바꾼 이름, 없으면 첫 줄이나 용건. */
  title: string;
  at: string;
  archived: boolean;
  /** 진행 중이면 지우지 못한다. */
  active: boolean;
  /** 걸어 온 전화는 이름을 바꾸거나 넣어두지 못한다. */
  inbound?: true;
  /** 전화가 끝난 모양. 용건과 아직 끝나지 않은 전화에는 없다. */
  outcome?: ConversationOutcome;
}

export type ConversationOutcome = 'done' | 'no_answer' | 'declined' | 'failed' | 'cancelled';

export interface ConversationsResponse {
  items: ConversationDto[];
  next: string | null;
}
