// 메일 읽기 어댑터의 모양(명세 06 §12). 지메일(#473)과 IMAP(#471)이 같은 꼴로 붙는다.
// 바꾸기는 [MailSink] 로만 한다. 여는 데 실패하면 `ConnectionClosed`(`google.ts`)를 던진다.

import type { MailAction } from '@pickle/protocol';

export interface MailSummary {
  /** 어댑터 안에서만 뜻이 있다(지메일 id, IMAP 은 편지함과 UID). */
  id: string;
  /** 보낸이 머리말 그대로(`이름 <주소>`). */
  from: string;
  subject: string;
  /** 본문 앞 200자 안팎. */
  snippet: string;
  date: Date;
  /** 사용자가 보낸 것. 답장으로 치지 않는다. */
  fromMe: boolean;
  /** 대화를 가르는 값: 지메일 `threadId`, IMAP 은 `Message-ID`. */
  threadKey: string;
  /** IMAP 의 `In-Reply-To`·`References`. 지메일은 빈 배열. */
  replyTo: string[];
  /** 수신 거부 머리말이 있는 대량 메일. 목록에서 거르지 못하는 IMAP 만 채운다. */
  listed?: boolean;
}

export interface MailMessage extends MailSummary {
  /** 글로만 된 본문. 가리기 전의 원문이다. */
  body: string;
}

export interface MailQuery {
  /** `all` 은 받은 것과 보낸 것. 스팸·휴지통은 어느 쪽에도 없다. */
  box: 'inbox' | 'sent' | 'all' | 'trash';
  /** 사용자의 검색어. */
  text?: string;
  /** 보낸이·제목의 낱말. */
  from?: string;
  subject?: string;
  since?: Date;
  until?: Date;
  /** 첨부가 있는 것만. */
  attachment?: boolean;
  /** 지메일의 프로모션·소셜 분류를 뺀다. 분류가 없는 어댑터는 무시한다. */
  excludeBulk?: boolean;
  /** 이 대화(`threadKey`)에 속하거나 답한 것. */
  thread?: string;
  limit: number;
}

export interface MailAttachment {
  name: string;
  mime: string;
  size: number;
  load(): Promise<Uint8Array>;
}

export interface MailSource {
  /** 메일에 붙은 파일. */
  attachments?(id: string): Promise<MailAttachment[]>;
  headers?(id: string): Promise<MailHeaders | null>;
  /** 새것부터 id. */
  list(query: MailQuery): Promise<string[]>;
  /** 없어진 id 는 뺀다. 순서는 `ids` 를 따른다. */
  summaries(ids: string[]): Promise<MailSummary[]>;
  message(id: string): Promise<MailMessage | null>;
  /**
   * [cursor] 뒤에 온 받은 메일. null 이면 지금 위치만 돌려준다(`ids` 는 빈 배열).
   * cursor 가 낡았으면(지메일 404, `UIDVALIDITY` 바뀜) 최근 이틀을 다시 훑는다. cursor 의 꼴은 어댑터가 정한다.
   */
  changes(cursor: string | null, limit: number): Promise<{ ids: string[]; cursor: string }>;
  close(): Promise<void>;
}

export interface MailChange {
  /** 실제로 바뀐 id. */
  changed: string[];
  /** [changed] 가운데 바꾸기 전에 받은 편지함에 있던 것. */
  inbox: string[];
  /** `trash` 에서 바꾸기 전에 있던 폴더. `untrash` 에 돌려줘야 하는 업체만 낸다. */
  from?: Record<string, string>;
  /** 새 라벨을 만들었다. */
  created?: true;
}

/** 답장·전달할 메일의 머리글. */
export interface MailHeaders {
  from: string;
  replyTo: string;
  to: string;
  cc: string;
  subject: string;
  messageId: string;
  references: string;
  threadKey: string;
}

export interface OutgoingMail {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  attachments: Array<{ name: string; mime: string; data: Uint8Array }>;
  inReplyTo?: string;
  references?: string;
  /** 어댑터가 대화에 붙이는 값. 전달에는 없다. */
  threadKey?: string;
  /** 보낸 뒤 대화의 키가 필요하다(답장 확인). */
  trackThread?: boolean;
}

/** 보내지 않은 것이 확실한 실패. 그 밖의 실패는 보냈는지 모른다. [hint] 는 카드에 덧붙일 안내다. */
export class MailNotSent extends Error {
  constructor(
    message?: string,
    readonly hint?: string,
  ) {
    super(message);
  }
}

export interface MailSink {
  /** 한 번만 부른다. 답장을 찾을 대화의 키(`threadId`·`conversationId`·`Message-ID`)를 돌려준다. 모르면 null. */
  send(mail: OutgoingMail): Promise<string | null>;
  /** 임시보관에 저장한다. */
  saveDraft(mail: OutgoingMail): Promise<void>;
  /** [from] 은 `untrash` 가 돌려놓을 원래 폴더다.
   * 이미 그 상태인 메일은 건드리지 않는다. `label_delete` 는 새로 만든 라벨을 되돌릴 때만 쓴다. */
  change(ids: string[], action: MailAction | 'label_delete', label: string | null, from?: Record<string, string>): Promise<MailChange>;
}

export interface CalendarEvent {
  id: string;
  title: string;
  /** 종일 일정이면 `allDay` 이고 사용자 시간대의 날짜 0시다. */
  start: Date;
  end: Date;
  allDay: boolean;
  place: string | null;
  /** 구글만. 참석자의 주소와 내 응답. 남이 쓸 수 있는 값이라 모델에는 주지 않는다. */
  attendees?: Array<{ email: string; self: boolean; response: string | null }>;
  /** 구글만. 반복 일정의 한 회차면 그 원본 id. */
  seriesId?: string | null;
  /** 구글만. 남이 만든 일정에 내가 참석자다. 손님 목록이 숨겨져 나만 보여도 초대다. */
  invitedByOther?: boolean;
  /** 공유·구독 캘린더의 일정. 읽기만 한다. */
  readonly?: boolean;
}

export interface CalendarSource {
  /** 기본·공유·구독 캘린더의 [from, to) 에 걸친 일정을 시작 순서로. 설명은 읽지 않는다. */
  list(query: { from: Date; to: Date; text?: string; limit: number; timeZone: string }): Promise<CalendarEvent[]>;
}

/** 어느 연결에서 왔는지 아는 메일. */
export type CheckableMail = MailSummary & { connectionId: string };
