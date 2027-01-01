import type { PickleLook } from './look.js';
import type { LinkedPhonebookDto, PhonebookAskDto } from './phoneIdentity.js';
import type { PeerResultKind } from './peerBundles.js';
// 피클끼리 대화(명세 05)의 공용 타입과 값 검사. 서버의 모든 덩어리가 이것만 본다.
import { ALIAS_CHARS } from './names.js';

/** 연락처 단계. 뒤로 갈수록 가깝다. */
export const CONTACT_LEVELS = ['stranger', 'acquaintance', 'close', 'all'] as const;
export type ContactLevel = (typeof CONTACT_LEVELS)[number];
export const levelAtLeast = (level: ContactLevel, min: ContactLevel): boolean => CONTACT_LEVELS.indexOf(level) >= CONTACT_LEVELS.indexOf(min);

export const FACT_CATEGORIES = ['general', 'hobby', 'schedule', 'place', 'health', 'money', 'relationship', 'belief', 'other'] as const;
export type FactCategory = (typeof FACT_CATEGORIES)[number];
/** 분류마다 처음 정하는 「누구까지」(명세 21 §16.15): 취향은 알고 지내는 사이, 근황은 친한 사이, 일정 내용·위치와 민감한 것은 전부 공유. */
export const categoryMinLevel = (c: FactCategory): ContactLevel => (c === 'hobby' ? 'acquaintance' : c === 'general' ? 'close' : 'all');
/** 이 분류는 `all` 아래로 내릴 수 없다(DB check 와 같다). */
export const isSensitiveCategory = (c: FactCategory): boolean => c !== 'general' && c !== 'hobby' && c !== 'schedule' && c !== 'place';

export const ERRAND_STATES = ['held', 'active', 'waiting_owner', 'closed'] as const;
export type ErrandState = (typeof ERRAND_STATES)[number];
export const CLOSED_REASONS = ['done', 'agreed', 'declined', 'cancelled', 'expired', 'limit', 'failed'] as const;
export type ClosedReason = (typeof CLOSED_REASONS)[number];

/** 확인 카드의 줄(부탁). */
export interface PeerRow {
  label: string;
  value: string;
}

export const PLACE_MAX = 30;
export const MEMO_MAX = 80;
export const SAY_MAX = 500;
export const ROWS_MAX = 6;
export const ROW_LABEL_MAX = 12;
export const ROW_VALUE_MAX = 80;

/** 장소·별명에 허용하는 글자(명세 §6). 공백은 U+0020 만이다. */
const PLAIN = /^[가-힣A-Za-z0-9 ·(),&'-]+$/u;

/** 앞뒤 공백을 자른 장소. 꼴이 틀리면 null. */
export function parsePlace(input: string): string | null {
  const s = input.replace(/^ +| +$/g, '');
  return s.length >= 1 && s.length <= PLACE_MAX && PLAIN.test(s) ? s : null;
}

/** 별명은 일본어 글자(가나·한자)도 받는다. */
const ALIAS = new RegExp(`^[${ALIAS_CHARS}]+$`, 'u');

/** 상대가 정한 이름을 별명으로 쓸 수 있는지(2~20자, 장소의 글자와 일본어 글자). 안 되면 null. */
export function parsePeerAlias(input: string): string | null {
  const s = input.replace(/^ +| +$/g, '');
  return s.length >= 2 && s.length <= 20 && ALIAS.test(s) ? s : null;
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 한국 시간 `YYYY-MM-DDTHH:mm` 을 읽는다. 꼴이 틀리거나 지금보다 뒤가 아니거나 1년을 넘으면 null. */
export function parseStartsAt(input: string, now: Date): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(input);
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const wall = new Date(Date.UTC(y, mo - 1, d, h, mi));
  // 2월 30일처럼 넘친 값은 다른 날짜로 바뀌므로 거른다.
  if (wall.toISOString().slice(0, 16) !== input) return null;
  const at = new Date(wall.getTime() - KST_OFFSET_MS);
  const limit = new Date(now);
  limit.setUTCFullYear(limit.getUTCFullYear() + 1);
  return at > now && at <= limit ? at : null;
}

/** 카드와 주 대화 프롬프트가 함께 쓰는 시각 글: `2026년 12월 26일 (토) 19:00`. */
export function formatStartsAt(at: Date): string {
  const k = new Date(at.getTime() + KST_OFFSET_MS);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${k.getUTCFullYear()}년 ${k.getUTCMonth() + 1}월 ${k.getUTCDate()}일 (${'일월화수목금토'[k.getUTCDay()]}) ${two(k.getUTCHours())}:${two(k.getUTCMinutes())}`;
}

/** 상대의 질문·부탁 줄에 있으면 거절하는 낱말(명세 §7). */
export const asksForSecret = (text: string): boolean => /비밀번호|인증\s*번호|계좌|카드\s*번호/.test(text);

export const FACT_TEXT_MAX = 200;

/** 사실로 저장하지 않는 글(명세 05 §6): 카드 번호가 있거나 비밀번호·인증번호를 말한다. */
export const isSecretFact = (text: string): boolean => /비밀번호|인증\s*번호/.test(text) || maskCardNumbers(text) !== text;

/** 13~19자리(공백·`-` 허용)이고 Luhn 이 맞는 번호를 가린다. */
export function maskCardNumbers(text: string): string {
  return text.replace(/\d(?:[ -]?\d){12,18}/g, (m) => (luhn(m.replace(/[ -]/g, '')) ? '[가림]' : m));
}

/** 카드 번호의 검사 숫자. `digits` 는 숫자만이다. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  }
  return sum % 10 === 0;
}

// --- API(명세 §11). 시각은 ISO 8601 이다. ---

export interface ContactIdResponse {
  contactId: string;
}

export interface ContactLookupResponse {
  pickleName: string;
  ownerName: string;
  /** 상대 피클의 모습(명세 19 §2). */
  look?: PickleLook;
}

export interface ContactDto {
  id: string;
  /** 상대 피클의 모습(명세 19 §2). 없거나 null 이면 첫 글자 원. */
  look?: PickleLook;
  alias: string;
  level: ContactLevel;
  note: string;
  muted: boolean;
  /** 주소록의 번호로 자동 추가했다(명세 17). */
  fromPhonebook?: boolean;
  /** 아직 친구가 아니다: `pending` 은 보낸 요청을 기다리는 중, `none` 은 상대의 연락처에 내가 없다. 친구면 없다. */
  friend?: 'pending' | 'none';
  /** 이어진 주소록 항목. 있으면 화면의 이름은 `phonebook.name` 이다. */
  phonebook?: LinkedPhonebookDto | null;
}

/** 새로 생기는 연락처의 기본 공개 범위(명세 16 §8). */
export interface SharingDefaults {
  invite: ContactLevel;
  phonebook: ContactLevel;
  /** 「추천에 나 보이기」. 미성년 계정과 생년월일이 없는 계정에는 없다(명세 21 §16.16). */
  suggestMe?: boolean;
  /** 「생일을 친구에게 보이기」. 생년월일이 없으면 없다. */
  birthdayVisible?: boolean;
  /** 생년월일을 넣으면 위 두 설정을 쓸 수 있다. */
  needsBirthDate?: true;
}

/** 친구의 생일(명세 21 §16.16). 해는 없다. */
export interface FriendBirthdayDto {
  contactId: string;
  name: string;
  month: number;
  day: number;
}

/** 추천 친구. `mutual` 은 함께 아는 친구의 수다. */
export interface FriendSuggestionDto {
  id: string;
  name: string;
  mutual: number;
  look?: PickleLook;
}

export interface ContactsResponse {
  contacts: ContactDto[];
  /** 「추가 대화」의 수. */
  inboxCount: number;
  /** 확인받는 연결(명세 17 §5). */
  asks?: PhonebookAskDto[];
}

export interface BlockDto {
  id: string;
  name: string;
}

export interface InboxItemDto {
  errandId: string;
  name: string;
  firstLine: string;
  createdAt: string;
}

export interface ErrandSummaryDto {
  id: string;
  firstLine: string;
  state: ErrandState;
  closedReason: ClosedReason | null;
  /** 확정했던 약속을 취소했다(`closedReason` 은 `agreed` 그대로다). */
  appointmentCancelled?: boolean;
  /** 끝난 용건의 결과 말. 채팅 카드와 같다. */
  outcomeText?: string;
  outcomeKind?: PeerResultKind;
  createdAt: string;
}

export interface ProposalDto {
  id: string;
  version: number;
  kind: 'appointment' | 'action';
  /** 카드와 같은 「시각」·「장소」·「메모」 또는 부탁의 줄. */
  rows: PeerRow[];
  myAnswer: 'approve' | 'reject' | null;
  status: 'open' | 'agreed' | 'rejected' | 'void' | 'expired' | 'cancelled';
  /** 내가 「약속 취소」를 할 수 있는지. */
  cancellable: boolean;
}

export interface QuestionDto {
  id: string;
  question: string;
  expiresAt: string;
}

export interface ErrandDetailDto extends ErrandSummaryDto {
  contactName: string;
  /** 상대가 내 연락처에 있으면 그 연락처. */
  contactId?: string;
  messages: Array<{ n: number; mine: boolean; text: string; at: string }>;
  question: QuestionDto | null;
  proposals: ProposalDto[];
  /** 내가 끝내면 상대에게 알림이 가는가. 끝난 용건에는 없다. */
  stopNotifies?: boolean;
}

export interface AnswerProposalRequest {
  version: number;
  approve: boolean;
  /** 거절하며 덧붙이는 말. */
  text?: string;
}

/** `text: null` 은 「답하지 않기」. */
export interface AnswerQuestionRequest {
  text: string | null;
}

export interface FactDto {
  id: string;
  text: string;
  category: FactCategory;
  minLevel: ContactLevel;
}

export interface FactsResponse {
  facts: FactDto[];
}

/** 받은 친구 요청(명세 21 §6). */
export interface FriendRequestDto {
  id: string;
  name: string;
  createdAt: string;
  look?: PickleLook;
}

/** 「말하지 않는 것」의 기본 줄(명세 21 §5). `never_items.builtin` 인 줄은 저장한 글 대신 이 글을 화면 언어로 옮겨 낸다. */
export const NEVER_DEFAULT = '카드 번호, 비밀번호, 인증번호처럼 알려지면 안 되는 값';

export interface NeverItemDto {
  id: string;
  text: string;
}

/**
 * 피클끼리 대화 푸시의 FCM 데이터(값은 모두 문자열). 앱은 `title`·`body` 를 그대로 보이고, 누르면 `cardId` 말풍선으로 간다.
 * 질문·확인·결과·24시간 무답이 모두 이 꼴이다. 글은 서버 고정 문구이고 상대의 글은 넣지 않는다.
 * `users.notify_peer` 가 꺼졌으면 서버가 보내지 않는다.
 */
export type PeerPushData = {
  type: 'peer';
  errandId: string;
  cardId: string;
  /** 「{별명}님 일로 확인이 필요해요」 같은 알림 제목. */
  title: string;
  body?: string;
  /** 상대 피클과의 대화가 시작됐다는 알림(명세 21 §16.21). 앱은 다른 분류로 띄운다. */
  start?: '1';
  /** 카드에서 답해야 하는 질문·확인. 앱은 이 알림에 답장을 달지 않는다. */
  ask?: '1';
};
