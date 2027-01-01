// 실제 전화의 채팅 도구와 번호 찾기 작업(명세 14 §6.1~§6.4).
import type { ModelMessage } from 'ai';
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import { contacts, messages, phoneCalls, tasks, users, notRewound } from '@pickle/db';
import {
  foreignAnswer,
  logErrorKind,
  PHONE_CALL,
  phoneCardKorean,
  phonePurposeShown,
  phoneSpokenLine,
  phoneContentAllowed,
  phoneSourceAllowed,
  pickRouter,
  PROPOSE_PHONE_CALL,
  proposePhoneCallToolSet,
  realPhoneCallToolSet,
  SYSTEM_BODY_FLAG,
  type AgentCall,
} from '@pickle/agent';
import {
  checkRealPhone,
  closePhoneAction,
  createTaskCard,
  insertRealPhoneCallCard,
  lockPhoneAction,
  closeTask,
  phoneMinutes,
  phoneNumberHash,
  postMessage,
  publishEnvelope,
  publishEvent,
  shortMinutesWarning,
  type RealPhoneConfig,
  type TaskCardState, userLocale } from '@pickle/events';
import {
  checkPhoneNumber,
  hasTimeTerm,
  isSecretFact,
  maskPhoneNumbers,
  PHONE_NIGHT_CARD_TEXT,
  REAL_CALL_CARD_TEXT,
  REAL_CARD_TEXT,
  SAME_CARD_TEXT,
  PHONE_UNAVAILABLE_TEXT,
  phoneBlockedText,
  PHONE_PERIODS,
  phoneNumbersIn,
  quotableText,
  realPhoneRefusalText,
  reserveMinutes,
  type PhoneCallKind,
  type PhoneNumberSource,
  type PhoneTerms,
  type PhoneSlot,
  passedDates,
  PHONE_PAST_DATE_TEXT,
  phoneToday,
  phoneShareDefault,
  isText,
  languageOf,
  LOCALES,
  type Translated,
} from '@pickle/protocol';
import { loadPhonebook, manyInPhonebookText, namesakes, notInPhonebookText, phonebookSource, pickPhonebookNumber, searchPhonebook, type PickedNumber, whichNamesakeText, whichNumberText } from '../base/phonebook.js';
import { ITEMS_MAX, spokenWhen } from './realRules.js';
import { dateConflict } from './saidDates.js';
import { scheduleCall, WHEN_ERROR, whenOf } from './scheduledCall.js';
import { phoneSecrets, SECRETS_ERROR, SECRETS_FALLBACK } from './phoneSecrets.js';
import { proposeWake, wakeRequest } from './wakeCall.js';
import type { StoredCall } from '../schedule/storedCall.js';
import type { ChatToolContext, ChatToolResult, ChatTools, FeatureDeps, TaskTools } from '../base/feature.js';
import type { Handoff, PhoneLookup, PhoneRequestValues } from '../task/handoff.js';
import { taskFailedText } from '../base/texts.js';
import type { CallFeatureOptions } from './feature.js';

export { REAL_CALL_CARD_TEXT, REAL_CARD_TEXT, SAME_CARD_TEXT };
export const LOOKING_TEXT = '번호를 찾아볼게요. 찾으면 카드를 올릴게요.';
export const NOT_FOUND_TEXT = '번호를 찾지 못했어요. 번호를 적어 주시면 걸게요.';
export const NO_COMPUTER_TEXT = '지금은 번호를 찾을 수 없어요. 번호를 적어 주시면 걸게요.';
export const DATE_MISMATCH_TEXT = '말한 날과 카드의 날짜가 달라요. 몇 월 며칠인지 알려 주세요.';
export const ASK_NUMBER_TEXT = '번호를 채팅에 글로 적어 주시면 걸게요.';
export const NOT_IN_PHONEBOOK_TEXT = '연락처에서 찾지 못했어요. 번호를 적어 주시면 걸게요.';
export const WHICH_NUMBER_TEXT = '어느 번호로 걸까요?';
const WHICH_CONTACT_TEXT = '연락처에 맞는 이름이 여럿이에요. 어느 쪽에 걸까요?';
/** 연락처의 번호는 다시 걸기에 옮기지 않는다(명세 15 §6.3). */
export const RETYPE_NUMBER_TEXT = '번호를 적어 주세요.';

export const REAL_GUIDE = [
  '사용자가 전화해 달라고 하면 phone_call 을 부른다. 실제로 걸리는 전화이고, 카드의 「걸기」를 눌러야 걸린다. 채팅의 「응」으로는 걸리지 않는다. 방금 올려 아직 열려 있는 카드가 있을 때만 버튼을 눌러 달라고 말하고, 걸었거나 「안 걸기」를 누른 뒤의 새 부탁·다시 해 달라는 말에는 phone_call 을 불러 새로 올린다.',
  '예약·문의도 전화해 달라거나 「물어봐 줘」처럼 상대에게 말해 달라는 부탁이면 웹 도구나 ask_permission 이 아니라 phone_call 이다. 지난 전화로 한 예약을 바꾸거나 취소해 달라는 말도 phone_call 이다. 전화라는 말 없이 동네 병원·식당·미용실의 예약을 처음 부탁하면 「전화로 예약할까요?」 하고 묻는다. 전화번호를 알려 달라는 부탁, 전화 말고 사이트로 해 달라는 부탁은 phone_call 이 아니다.',
  '상대나 용건이 분명하지 않으면 먼저 묻는다. 「거기」「그 식당」은 대화에서 가리킨 상호를 contact 에 쓰고, 기록 줄에 그 전화의 「전화 id」가 있으면 previous 에 넣는다.',
  'number 에는 사용자가 채팅에 글로 적은 번호만 넣는다. 가게·병원·기관의 번호를 모르면 number 를 빼고 부른다. 개인의 번호를 모르면 부르지 말고 번호를 적어 달라고 한다. 음성 통화 중이면 채팅에 적어 달라고 한다.',
  '긴급 전화는 바로 직접 걸라고 말한다. 광고·홍보·설문·선거·협박이나 반복 독촉 전화는 하지 않는다고 말한다.',
  '예약·변경은 날짜와 시간이 있어야 한다. 사용자가 말한 때는 후보·범위까지 빠짐없이 terms 에 담는다. 말한 품목·수량·시술(「김밥 20줄 포장」「커트만」)은 terms.items 에 적는다. 날짜마다 되는 시각이 다르면 terms.slots 에 날짜마다 적고, 말하지 않은 날짜·시각의 짝은 만들지 않는다. 「제일 빠른 때」처럼 날짜를 정할 수 없으면 날짜를 짐작해 넣지 말고 묻는다.',
  '생년월일·주민등록번호·비밀번호·인증번호·카드 번호는 전화에서 말할 수 없다. 전해 달라고 하면 phone_call 을 부르기 전에 그 까닭을 말하고, 그것 없이 걸 수 있으면 그렇게 할지 묻는다.',
  '내 번호는 disclose 에 넣지 않는다. 사용자가 자기 번호를 남겨 달라고 했으면 leaveNumber 를 true 로 한다. 예약·변경·취소 카드의 「내 번호를 알려 줘도 돼요」는 켜진 채 올라간다. 사용자가 번호를 알려 주지 말라고 했으면 shareNumber 를 false 로 한다. 카드에서 꺼져 있는데 남겨 달라고 했으면 켜 달라고 말한다.',
  '밤에는 사용자가 카드에서 「아침 8시에 걸기」와 「지금 걸기」 중에 고른다. 따로 묻지 않고, 대신 고르지 않는다.',
  '「내일 9시에 전화해 줘」처럼 나중에 걸라는 말은 when 에 거는 때를 담아 부른다. 때가 되면 카드가 올라간다. 예약할 날짜·시간은 terms 다. 시각이 없으면 묻는다. 「평일마다」처럼 when 에 없는 주기는 할 수 없다고 말한다.',
  '결과를 보고 다른 곳에 이어 걸기는 할 수 없다. 그렇게 말하고 첫 곳의 카드만 올린다. 걸기로 한 전화의 취소와 끊기는 전화 기록 화면에서 한다고 안내하고 새 카드를 만들지 않는다.',
  '확정되지 않은 결과를 예약됐다고 말하지 않는다. 문자는 보낼 수 없다.',
].join(' ');

const PERSONAL_RULE = '개인의 번호를 모르면 부르지 말고 번호를 적어 달라고 한다.';
/** 번호 연락처가 있으면 개인의 번호를 거기서 먼저 찾는다. */
export const realGuide = (phonebook: boolean): string => (phonebook ? REAL_GUIDE.replace(PERSONAL_RULE, '개인의 번호는 find_phonebook 으로 먼저 찾고, 없으면 적어 달라고 한다.') : REAL_GUIDE);

export const LOOKUP_GUIDE = [
  '이 작업은 전화번호를 찾아 `propose_phone_call` 로 확인 카드를 올리는 일입니다. 직접 걸지 않습니다. 그 가게·기관의 공식 페이지나 지도에서 찾고, 같은 이름의 지점이 여럿이면 어느 곳인지 묻습니다. 010 번호는 올리지 않습니다.',
  '번호가 있는 페이지를 browser_read 로 읽은 뒤 그 주소를 source_url 에 씁니다. 검색 결과 화면과 게시판·블로그 글은 출처가 아닙니다. 로그인하지 않습니다.',
  `찾지 못하면 마지막 답으로 「${NOT_FOUND_TEXT}」만 씁니다. 카드를 올린 뒤에는 도구 결과에 적힌 문장만 답합니다.`,
].join(' ');

const LIMITS = { label: 30, purpose: 100, disclose: 5, discloseItem: 40, name: 20, items: ITEMS_MAX, dates: 5, times: 5 } as const;
const KINDS: readonly PhoneCallKind[] = ['book', 'change', 'cancel', 'ask', 'tell'];
const RECENT_MS = 24 * 60 * 60_000;

const REPEAT_TEXT = '날짜가 있는 전화는 되풀이로 걸 수 없어요. 되풀이는 묻거나 전하는 전화만 돼요.';

interface FoundNumber {
  number: string;
  source: PhoneNumberSource;
  sourceUrl: string | null;
  sourceTitle: string | null;
  phonebookEntryId?: string | null;
}

const fromPhonebook = (picked: PickedNumber, number: string): FoundNumber => ({ number, source: 'phonebook', sourceUrl: null, sourceTitle: phonebookSource(picked.person), phonebookEntryId: picked.person.id });

function line(v: unknown, max: number): string {
  const s = typeof v === 'string' ? maskPhoneNumbers(v).replace(/\s+/g, ' ').trim() : '';
  return [...s].length > max ? `${[...s].slice(0, max - 1).join('')}…` : s;
}

const PLACEHOLDER = /[○●◯□△]|OOO|XXX/;
const BRACKETS: Record<string, string> = { ')': '(', ']': '[', '）': '（', '」': '「' };

function paired(s: string): boolean {
  const open: string[] = [];
  for (const c of s) {
    if (Object.values(BRACKETS).includes(c)) open.push(c);
    else if (BRACKETS[c] && open.pop() !== BRACKETS[c]) return false;
  }
  return open.length === 0;
}

/** 상대 이름. 함께 적은 번호는 괄호째 뺀다. 자리표시자나 짝 없는 괄호가 있으면 빈 글. */
function contactName(v: unknown): string {
  if (typeof v !== 'string' || PLACEHOLDER.test(v)) return '';
  const name = maskPhoneNumbers(v)
    .replace(/[([（]?\s*○○○\s*[)\]）]?/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s·,:-]+|[\s·,:-]+$/g, '');
  return paired(name) ? line(name, LIMITS.label) : '';
}

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v;
const isTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** 입력을 거절한 까닭. 로그에 남으므로 칸 이름과 코드만 담는다(값은 담지 않는다). */
export type RejectWhy = 'missing' | 'format' | 'too_long' | 'range' | 'unknown_key' | 'secret' | 'conflict' | 'order';
export interface Rejection {
  field: string;
  why: RejectWhy;
}

const WHY_TEXT: Record<RejectWhy, string> = {
  missing: '비어 있다',
  format: '꼴이 다르다',
  too_long: '너무 길다',
  range: '범위를 벗어났다',
  unknown_key: '쓰지 않는 칸이다',
  secret: '전화에서 말할 수 없는 정보다',
  conflict: '다른 칸과 함께 쓸 수 없다',
  order: '끝이 시작보다 앞이다',
};

const FIELD_HELP: Record<string, string> = {
  kind: 'book·change·cancel·ask·tell 가운데 하나를 쓴다',
  contact: '번호·○·짝 없는 괄호 없이 상대 이름만 쓴다',
  purpose: '용건을 한 줄로 쓴다',
  date: 'YYYY-MM-DD',
  dates: 'YYYY-MM-DD 5개까지',
  time: '24시간 HH:MM(오후 3시는 15:00)',
  timeTo: '24시간 HH:MM',
  timeFrom: '24시간 HH:MM',
  times: '24시간 HH:MM 5개까지',
  anyTime: 'true 만 쓴다. 다른 시각 칸은 뺀다',
  period: '정해진 값만 쓴다',
  people: '1 이상의 정수. 말하지 않았으면 뺀다',
  name: '예약자 이름',
  items: `품목·수량·시술을 ${ITEMS_MAX}자 이내의 글 하나로 쓴다`,
  slots: '날짜마다 date 와 시각만 5개까지',
  disclose: '짧은 글 5개까지. 비밀번호·카드 번호는 넣지 않는다',
};

/** 모델에 돌려줄 글. */
function rejectionText({ field, why }: Rejection): string {
  const help = FIELD_HELP[field.split('.').at(-1)!];
  return `${field} 칸이 ${WHY_TEXT[why]}.${help ? ` ${help}.` : ''} 그 칸만 고쳐 다시 부른다. 사용자가 말하지 않은 값은 넣지 않고, 알 수 없으면 묻는다.`;
}

const rejected = (v: object): v is Rejection => 'why' in v;

/** 모델은 품목을 목록으로도 보낸다. 글의 목록이면 한 줄로 잇는다. */
function itemsLine(v: unknown): string {
  const list = Array.isArray(v) && v.every((x) => typeof x === 'string') ? v.map((x) => x.trim()).filter(Boolean).join(', ') : v;
  return typeof list === 'string' ? line(list, list.length) : '';
}

/** 정해진 키와 꼴만. */
function fields(v: unknown, allowed: readonly (keyof PhoneTerms)[], at: string): PhoneTerms | Rejection {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return { field: at, why: 'format' };
  const out: PhoneTerms = {};
  for (const [key, value] of Object.entries(v)) {
    if (value === undefined || value === null || value === '' || (Array.isArray(value) && value.length === 0) || key === 'slots') continue;
    // 모델이 지은 키 이름은 로그에 옮기지 않는다.
    if (!(allowed as readonly string[]).includes(key)) return { field: `${at}.${key in FIELD_HELP ? key : '(unknown)'}`, why: 'unknown_key' };
    const bad = (why: RejectWhy): Rejection => ({ field: `${at}.${key}`, why });
    if (key === 'date') {
      if (!isDate(value)) return bad('format');
      out.date = value;
    } else if (key === 'dates') {
      if (!Array.isArray(value) || !value.every(isDate)) return bad('format');
      if (value.length > LIMITS.dates) return bad('range');
      out.dates = value;
    } else if (key === 'time' || key === 'timeTo' || key === 'timeFrom') {
      if (!isTime(value)) return bad('format');
      out[key] = value;
    } else if (key === 'times') {
      if (!Array.isArray(value) || !value.every(isTime)) return bad('format');
      if (value.length > LIMITS.times) return bad('range');
      out.times = [...new Set(value)];
    } else if (key === 'anyTime') {
      if (typeof value !== 'boolean') return bad('format');
      if (value) out.anyTime = true;
    } else if (key === 'people') {
      if (!Number.isInteger(value)) return bad('format');
      if ((value as number) <= 0 || (value as number) >= 1000) return bad('range');
      out.people = value as number;
    } else if (key === 'name') {
      if (!line(value, LIMITS.name)) return bad('format');
      out.name = line(value, LIMITS.name);
    } else {
      const items = itemsLine(value);
      if (!items) return bad('format');
      // 확정하는 값이라 자르지 않는다. 길면 받지 않는다.
      if ([...items].length > LIMITS.items) return bad('too_long');
      if (isSecretFact(items)) return bad('secret');
      out.items = items;
    }
  }
  return out;
}

/** 날짜마다 다른 시각. [rest] 는 날짜·시각 밖의 조건이고, 시각이 없는 날에는 [fallback] 의 시각을 쓴다. */
function slotTerms(slots: unknown[], rest: Record<string, unknown>, at: string): PhoneTerms | Rejection {
  if (slots.length > LIMITS.dates) return { field: `${at}.slots`, why: 'range' };
  const { people, name, items, ...time } = rest;
  delete time.date;
  delete time.dates;
  const base = fields({ people, name, items }, ['people', 'name', 'items'], at);
  if (rejected(base)) return base;
  const fallback = newTerms(time, at);
  if (rejected(fallback)) return fallback;
  const list: PhoneSlot[] = [];
  for (const slot of slots) {
    const t = newTerms(slot, `${at}.slots`);
    if (rejected(t)) return t;
    if (!t.date) return { field: `${at}.slots.date`, why: 'missing' };
    if (t.dates || t.slots || t.people || t.name || t.items) return { field: `${at}.slots`, why: 'conflict' };
    const { date, ...own } = t;
    list.push({ date, ...(hasTimeTerm(own) ? own : fallback) });
  }
  const times = list.map((s) => JSON.stringify({ ...s, date: undefined }));
  // 날마다 같으면 한 가지 조건이다.
  if (times.every((t) => t === times[0])) {
    const dates = list.map((s) => s.date);
    const shared: PhoneTerms = { ...list[0]! };
    delete shared.date;
    return { ...shared, ...(dates.length === 1 ? { date: dates[0]! } : { dates }), ...base };
  }
  return { dates: list.map((s) => s.date), slots: list, ...base };
}

/** 새 조건. 뭉뚱그린 때(`period`)는 정한 범위로 바꾸고, 시각의 말은 한 가지 꼴로 맞춘다. */
function newTerms(v: unknown, at: string): PhoneTerms | Rejection {
  const object = !!v && typeof v === 'object' && !Array.isArray(v);
  const { period, slots, ...rest } = (object ? v : {}) as Record<string, unknown>;
  if (Array.isArray(slots) && slots.length > 0) return slotTerms(slots, { ...rest, period }, at);
  const t = fields(object ? rest : v, ['date', 'dates', 'time', 'timeTo', 'timeFrom', 'times', 'anyTime', 'people', 'name', 'items'], at);
  if (rejected(t)) return t;
  if (period !== undefined && period !== null && period !== '') {
    const range = PHONE_PERIODS[period as keyof typeof PHONE_PERIODS];
    if (!range) return { field: `${at}.period`, why: 'format' };
    // 시각까지 말했으면 그쪽이 더 좁다.
    if (!hasTimeTerm(t)) [t.time, t.timeTo] = range;
  }
  if (t.times?.length === 1 && !t.time) {
    t.time = t.times[0]!;
    delete t.times;
  }
  if (t.timeFrom && t.timeTo && !t.time) {
    t.time = t.timeFrom;
    delete t.timeFrom;
  }
  const clock = !!(t.time || t.timeTo || t.timeFrom);
  if (t.times && (clock || t.anyTime)) return { field: `${at}.times`, why: 'conflict' };
  if (t.anyTime && clock) return { field: `${at}.anyTime`, why: 'conflict' };
  if (t.timeFrom && t.time) return { field: `${at}.timeFrom`, why: 'conflict' };
  if (t.time && t.timeTo && t.timeTo < t.time) return { field: `${at}.timeTo`, why: 'order' };
  return t;
}

/** 예약·변경에서 날짜나 시간이 정해지지 않았으면 되물을 말. 확정할 수 없는 카드는 만들지 않는다. */
export function missingTermsQuestion(v: Pick<PhoneRequestValues, 'kind' | 'terms' | 'existing'>): string | null {
  if (v.kind !== 'book' && v.kind !== 'change') return null;
  const date = !!(v.terms.date || v.terms.dates?.length || v.existing?.date);
  const time = hasTimeTerm(v.terms) || !!v.existing?.time;
  if (v.kind === 'change' && date && time && Object.keys(v.terms).every((k) => ['shown', 'language', 'spoken'].includes(k))) return '예약을 어떻게 바꿀까요? 바꿀 날짜나 시간, 인원을 알려 주세요.';
  if (date && time) return null;
  if (date) return '몇 시가 좋으세요? 상관없으면 그렇게 말해 주세요.';
  const day = v.kind === 'change' ? '지금 예약과 바꿀 날짜' : '날짜';
  return time ? `${day}를 알려 주세요.` : `${day}와 시간을 알려 주세요. 시간은 상관없으면 그렇게 말해 주세요.`;
}

const UNSAYABLE: ReadonlyArray<{ name: string; word: RegExp }> = [
  { name: '주민등록번호는', word: /주민\s*(?:등록)?\s*번호|(?<!\d)\d{6}\s*-\s*[1-8]\d{6}(?!\d)/ },
  { name: '생년월일은', word: /생년월일|\d{1,2}월\s*\d{1,2}일\s*생(?![가-힣])/ },
  { name: '비밀번호는', word: /비밀\s*번호/ },
  { name: '인증번호는', word: /인증\s*번호/ },
  { name: '카드 번호는', word: /카드\s*번호/ },
];

/**
 * 상대에게 말할 수 없는 정보를 전해 달라는 부탁이면 걸기 전에 할 말.
 * 용건은 「카드 번호 변경 문의」 같은 물음이 있어, 생년월일·주민등록번호를 값과 함께 적은 것만 본다.
 */
export function unsayableText(input: unknown): string | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const told = Array.isArray(i.disclose) ? i.disclose.filter((d): d is string => typeof d === 'string') : [];
  told.push(itemsLine((i.terms as { items?: unknown } | undefined)?.items));
  const purpose = typeof i.purpose === 'string' && /\d{2}/.test(i.purpose) ? i.purpose : '';
  const found = UNSAYABLE.find(({ word }, n) => told.some((d) => word.test(d)) || (n < 2 && word.test(purpose)));
  return found ? `${found.name} 전화에서 말할 수 없어요. 상대가 본인 확인을 요구하면 통화를 멈추고 알려 드릴게요. 그것 없이 걸까요?` : null;
}

type RealPhoneRequest = PhoneRequestValues & { number: string | null; previous: string | null };

export function checkRealPhoneCall(input: unknown): { call: RealPhoneRequest } | { bad: Rejection } {
  const i = (input ?? {}) as Record<string, unknown>;
  const no = (field: string, why: RejectWhy) => ({ bad: { field, why } });
  const kind = KINDS.find((k) => k === i.kind);
  if (!kind) return no('kind', i.kind ? 'format' : 'missing');
  const label = contactName(i.contact);
  if (!label) return no('contact', i.contact ? 'format' : 'missing');
  const purpose = line(i.purpose, LIMITS.purpose);
  if (!purpose) return no('purpose', 'missing');
  const shown = typeof i.purposeShown === 'string' ? line(i.purposeShown, LIMITS.purpose) : '';
  const terms = newTerms(i.terms, 'terms');
  if (rejected(terms)) return { bad: terms };
  const language = LOCALES.find((l): l is Translated => l !== 'ko' && l === i.language);
  const existing = fields(i.existing, ['date', 'time', 'name'], 'existing');
  if (rejected(existing)) return { bad: existing };
  const raw = i.disclose ?? [];
  if (!Array.isArray(raw) || raw.some((d) => typeof d !== 'string')) return no('disclose', 'format');
  if (raw.length > LIMITS.disclose) return no('disclose', 'range');
  if ((raw as string[]).some((d) => isSecretFact(d))) return no('disclose', 'secret');
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  return {
    call: {
      kind,
      label,
      purpose,
      // 확정하는 것은 예약·변경뿐이고, 지금 예약은 변경·취소에만 있다.
      terms: { ...(kind === 'book' || kind === 'change' ? terms : {}), ...(shown ? { shown } : {}), ...(language ? { language } : {}) },
      existing: (kind === 'change' || kind === 'cancel') && Object.keys(existing).length > 0 ? existing : null,
      disclose: (raw as string[]).map((d) => line(d, LIMITS.discloseItem)).filter(Boolean),
      leaveNumber: i.leaveNumber === true,
      shareNumber: phoneShareDefault(kind) && i.shareNumber !== false,
      number: text(i.number),
      previous: text(i.previous),
    },
  };
}

export function parseRealPhoneCall(input: unknown): RealPhoneRequest | null {
  const checked = checkRealPhoneCall(input);
  return 'call' in checked ? checked.call : null;
}

const SEARCH_URL = /^https?:\/\/(?:search\.|[^/]*duckduckgo\.com)|^https?:\/\/[^?#]*\/search(?:[/?#.]|$)/i;
const SIGNED_IN = /로그아웃|log ?out|sign ?out/i;

/** 작업이 `browser_read` 로 읽은 [url] 의 글. 읽지 않았으면 null. 첫 줄은 `제목 — 주소` 다. */
export function readPageIn(seen: readonly ModelMessage[], url: string): { title: string; text: string } | null {
  const plain = (u: string) => u.split('#')[0]!.replace(/\/$/, '');
  for (let n = seen.length - 1; n >= 0; n -= 1) {
    const m = seen[n]!;
    if (m.role !== 'tool') continue;
    for (const part of m.content) {
      if (part.type !== 'tool-result' || part.toolName !== 'browser_read' || part.output.type !== 'text') continue;
      const text = part.output.value;
      const head = text.split('\n', 1)[0]!;
      const at = head.lastIndexOf(' — ');
      if (at >= 0 && plain(head.slice(at + 3)) === plain(url)) return { title: head.slice(0, at), text };
    }
  }
  return null;
}

/** 새 카드를 알린 글. 이 뒤의 말이 이번 부탁이다. */
const NEW_CARD_TEXTS: readonly string[] = [REAL_CARD_TEXT, REAL_CALL_CARD_TEXT, PHONE_NIGHT_CARD_TEXT];

/** 예약자 이름이 없거나, 이번 부탁의 말에도 같은 곳의 열린 카드에도 없는 이름이면 계정 이름을 쓴다. 앞 부탁의 이름이 따라오지 않게. */
async function bookingName(deps: FeatureDeps, userId: string, label: string, terms: PhoneTerms): Promise<PhoneTerms> {
  const tight = (s: string) => s.replace(/\s/g, '');
  const rows = await deps.db
    .select({ role: messages.role, body: messages.body })
    .from(messages)
    .where(and(notRewound, eq(messages.userId, userId), eq(messages.kind, 'text')))
    .orderBy(desc(messages.seq))
    .limit(50);
  for (const r of terms.name ? rows : []) {
    if (r.role === 'user' && tight(quotableText(r.body)).includes(tight(terms.name!))) return terms;
    if (r.role === 'pickle' && NEW_CARD_TEXTS.some((t) => isText((r.body as { text?: string }).text ?? '', t))) break;
  }
  const open = await deps.db
    .select({ terms: phoneCalls.terms })
    .from(phoneCalls)
    .where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.label, label), eq(phoneCalls.status, 'awaiting_approval'), isNull(phoneCalls.deletedAt)));
  if (terms.name && open.some((o) => o.terms?.name === terms.name)) return terms;
  const [user] = await deps.db.select({ name: users.name }).from(users).where(eq(users.id, userId));
  const rest = { ...terms };
  delete rest.name;
  const own = line(user?.name, LIMITS.name);
  return own ? { ...rest, name: own } : rest;
}

export function realPhoneTools(opts: CallFeatureOptions) {
  const { settings, computer, phonebookKey, queues } = opts;
  const sip = settings.phoneSip;
  if (settings.phoneLine !== 'sip' || !sip) return null;
  const config: RealPhoneConfig = { sip, plan: settings.phonePlan };

  const changed = (deps: FeatureDeps, userId: string, phoneCallId: string, status: string) => publishEvent(deps.db, deps.redis, userId, 'phone.changed', { phoneCallId, status });

  /** 광고·괴롭힘이면 그 문구, 분류하지 못했으면 걸 수 없다는 문구, 걸어도 되면 null. */
  async function contentRefusal(deps: FeatureDeps, userId: string, v: PhoneRequestValues): Promise<string | null> {
    try {
      const allowed = await phoneContentAllowed(pickRouter(deps.router, userId).router, { kind: v.kind, contact: v.label, purpose: v.purpose, terms: v.terms, existing: v.existing, disclose: v.disclose });
      return allowed ? null : phoneBlockedText('abuse');
    } catch (e) {
      logErrorKind('phone_content_unchecked', { userId }, e);
      return PHONE_UNAVAILABLE_TEXT;
    }
  }

  /**
   * 통화는 `purpose` 로 말한다. 모델이 다른 언어로 채웠으면 카드를 올리기 전에 한국어로 옮긴다. 옮길 것이 없으면 받은 값 그대로, 옮기지 못하면 null.
   * 한국어로 말한 사용자의 품목·알려 줄 것에 있는 외국어(상품명)는 두고 본다.
   */
  async function koreanWords<T extends PhoneRequestValues>(deps: FeatureDeps, userId: string, v: T, userKorean: boolean): Promise<T | null> {
    const items = v.terms.items ?? '';
    const foreignPurpose = foreignAnswer(v.purpose);
    if (!foreignPurpose && (userKorean || ![items, ...v.disclose].some(foreignAnswer))) return v;
    try {
      const ko = await phoneCardKorean(pickRouter(deps.router, userId).router, { purpose: v.purpose, items, disclose: v.disclose });
      const purpose = line(ko.purpose, LIMITS.purpose);
      const translated = items ? itemsLine(ko.items) : '';
      if (!purpose || foreignAnswer(purpose) || (items && (!translated || [...translated].length > LIMITS.items))) return null;
      // 사용자의 말로 보일 용건이 없으면 모델이 처음 쓴 것을 보인다.
      const shown = v.terms.shown ?? (foreignPurpose && !userKorean ? v.purpose : undefined);
      return { ...v, purpose, disclose: ko.disclose.map((d) => line(d, LIMITS.discloseItem)).filter(Boolean), terms: { ...v.terms, ...(translated ? { items: translated } : {}), ...(shown ? { shown } : {}) } };
    } catch (e) {
      logErrorKind('phone_card_untranslated', { userId }, e);
      return null;
    }
  }

  /** 번호가 정해진 전화의 검사와 카드. 돌려주는 글은 채팅에 남길 말. */
  async function card(deps: FeatureDeps, userId: string, v: PhoneRequestValues, found: FoundNumber, fromCallId: string | null, replace = false, taskId?: string): Promise<{ made: boolean; text: string }> {
    const now = deps.now();
    const check = await checkRealPhone(deps.db, { userId, number: found.number, source: found.source, now, terms: v.terms, existing: v.existing }, config);
    // 밤과 「지금 통화 중」은 거절이 아니다. 카드는 올리고 걸 때 다시 본다.
    if (!check.ok && check.reason !== 'night' && check.reason !== 'busy') return { made: false, text: realPhoneRefusalText(check, config.plan.perDay) };
    const rule = checkPhoneNumber(found.number, found.source, sip!.number);
    if (!rule.ok) return { made: false, text: phoneBlockedText(rule.reason, rule.number) };
    const number = rule.number;
    const night = !check.ok && check.reason === 'night';
    const [contact] = await deps.db.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.alias, v.label))).limit(1);

    const made = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${userId}`}))`);
      // 같은 번호·출처의 열린 카드는 같은 전화다.
      const open = await tx
        .select()
        .from(phoneCalls)
        .where(and(eq(phoneCalls.userId, userId), eq(phoneCalls.practice, false), eq(phoneCalls.status, 'awaiting_approval'), eq(phoneCalls.number, number), eq(phoneCalls.numberSource, found.source), isNull(phoneCalls.deletedAt)));
      const key = (x: { kind: unknown; label: string; purpose: string; terms: unknown; existing: unknown; disclose: unknown; leaveNumber?: boolean; secrets?: Array<{ id: string }> }) =>
        JSON.stringify([x.kind, x.label, x.purpose, x.terms, x.existing ?? null, x.disclose, !!x.leaveNumber, (x.secrets ?? []).map((s) => s.id)], (_k, val: unknown) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val).sort()) : val));
      // 알려 주지 말라는 말은 켠 카드를 새 카드로 바꾼다.
      const declined = phoneShareDefault(v.kind) && !v.shareNumber;
      if (!replace && open.some((o) => key(o) === key(v) && !(declined && o.shareNumber))) return null;
      const envs = [];
      const closed: string[] = [];
      for (const old of open) {
        const action = await lockPhoneAction(tx, userId, old.id);
        if (action?.state !== 'open') continue;
        const done = await closePhoneAction(tx, { userId, action, state: 'dismissed', statusText: '새 카드로 바꿨어요', now });
        envs.push(...done.envs);
        if (done.cancelled) closed.push(done.cancelled);
      }
      const [phone] = await tx
        .insert(phoneCalls)
        .values({
          userId, practice: false, contactId: contact?.id ?? null, fromCallId, status: 'awaiting_approval', createdAt: now,
          kind: v.kind, label: v.label, purpose: v.purpose, terms: v.terms, existing: v.existing, disclose: v.disclose, leaveNumber: v.leaveNumber, shareNumber: v.shareNumber, secrets: v.secrets ?? [],
          number, numberSource: found.source, numberHash: phoneNumberHash(number, sip!.numberHashKey), sourceUrl: found.sourceUrl, sourceTitle: found.sourceTitle, phonebookEntryId: found.phonebookEntryId ?? null,
        })
        .returning({ id: phoneCalls.id });
      envs.push(...(await insertRealPhoneCallCard(tx, { userId, phoneCallId: phone!.id, taskId, now, warning: await shortMinutesWarning(tx, config.plan, now) })));
      return { id: phone!.id, envs, closed };
    });
    if (!made) return { made: true, text: SAME_CARD_TEXT };
    for (const env of made.envs) await publishEnvelope(deps.redis, userId, env);
    for (const id of made.closed) await changed(deps, userId, id, 'cancelled');
    await changed(deps, userId, made.id, 'awaiting_approval');
    return { made: true, text: night ? PHONE_NIGHT_CARD_TEXT : fromCallId ? REAL_CALL_CARD_TEXT : REAL_CARD_TEXT };
  }

  /** 사용자가 지난 24시간에 채팅에 글로 친 번호인지(음성 전사·메일·웹 글은 아니다). */
  async function typed(deps: FeatureDeps, userId: string, number: string): Promise<boolean> {
    const rows = await deps.db
      .select({ body: messages.body, clientId: messages.clientId })
      .from(messages)
      .where(and(notRewound, eq(messages.userId, userId), eq(messages.role, 'user'), eq(messages.kind, 'text'), gte(messages.createdAt, new Date(deps.now().getTime() - RECENT_MS))))
      .orderBy(desc(messages.seq))
      .limit(200);
    return rows.some((r) => !/^(call|perm|choice):/.test(r.clientId ?? '') && phoneNumbersIn(quotableText(r.body)).includes(number));
  }

  async function startLookup(
    deps: FeatureDeps,
    ctx: { userId: string; userText: string; messageId: string | null },
    v: PhoneRequestValues,
    fromCallId: string | null,
    replace = false,
  ): Promise<string> {
    const { settledLeft, end } = await phoneMinutes(deps.db, config.plan, deps.now());
    if (reserveMinutes(settledLeft) === null) return realPhoneRefusalText({ reason: 'month', until: end }, config.plan.perDay);
    if (!computer) return NO_COMPUTER_TEXT;
    const lookup: PhoneLookup = { request: v, fromCallId, ...(replace ? { replace } : {}) };
    const handoff: Handoff = {
      provider: pickRouter(deps.router, ctx.userId).provider,
      messages: [{ role: 'user', content: [ctx.userText, `「${v.label}」의 전화번호를 찾아 주세요. 용건: ${v.purpose}`].filter(Boolean).join('\n\n') }],
      calls: [],
      phone: lookup,
    };
    const title = `${v.label} 번호 찾기`;
    const task = await deps.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pickle:phone:${ctx.userId}`}))`);
      const [same] = await tx
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.userId, ctx.userId), inArray(tasks.status, ['queued', 'provisioning', 'running', 'awaiting_permission']), sql`${tasks.handoff}->'phone'->'request'->>'label' = ${v.label}`))
        .limit(1);
      if (same) return null;
      const [made] = await tx.insert(tasks).values({ userId: ctx.userId, messageId: ctx.messageId, title, status: 'queued', handoff, fromCallId }).returning({ id: tasks.id });
      return made!;
    });
    if (!task) return LOOKING_TEXT;
    const state: TaskCardState = { title, status: 'queued', currentLabel: null, startedAt: null, finishedAt: null, steps: [] };
    await createTaskCard(deps.db, deps.redis, { userId: ctx.userId, taskId: task.id, state });
    try {
      await deps.queues.computerQueue.enqueue(task.id, ctx.userId);
    } catch (e) {
      logErrorKind('phone_lookup_not_queued', { taskId: task.id }, e);
      const finishedAt = deps.now();
      if (await closeTask(deps.db, deps.redis, 'failed', { userId: ctx.userId, taskId: task.id, errorCode: 'queue_error', finishedAt, ops: [{ op: 'replace', path: '/status', value: 'failed' }, { op: 'replace', path: '/finishedAt', value: finishedAt.toISOString() }] })) {
        await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text: taskFailedText('queue_error'), [SYSTEM_BODY_FLAG]: true }, clientId: `task-failed:${task.id}` });
      }
    }
    return LOOKING_TEXT;
  }

  async function place(deps: FeatureDeps, ctx: ChatToolContext, call: AgentCall, inCall: { callId: string } | null): Promise<ChatToolResult> {
    const say = async (text: string): Promise<ChatToolResult> => {
      // 통화의 말풍선은 음성 에이전트가 저장한다.
      if (!inCall) await postMessage(deps.db, deps.redis, { userId: ctx.userId, role: 'pickle', kind: 'text', body: { text }, clientId: `turn:${ctx.messageId}` });
      return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
    };
    const unsayable = unsayableText(call.input);
    if (unsayable) return say(unsayable);
    const wake = wakeRequest(call.input);
    if (wake) return proposeWake(deps, ctx, call, wake, { real: config, matchKey: phonebookKey, enqueue: (job) => queues.phone.add('call', job, { jobId: `phone-${job.phoneCallId}` }) }, inCall);
    const when = whenOf(call.input);
    if (when === null) return { call, ok: false, text: WHEN_ERROR, fallback: '언제 걸지 다시 말해 주세요.' };
    const checked = checkRealPhoneCall(call.input);
    if ('bad' in checked) {
      console.warn('[worker] phone_call 입력 거절', checked.bad);
      return { call, ok: false, text: rejectionText(checked.bad), fallback: '전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.' };
    }
    const { number, previous, ...rest } = checked.call;
    const picks = await phoneSecrets(deps.db, ctx.userId, deps.now(), call.input);
    if ('error' in picks) return { call, ok: false, text: SECRETS_ERROR, fallback: SECRETS_FALLBACK };
    const asked: PhoneRequestValues = { ...rest, ...(picks.secrets.length > 0 ? { secrets: picks.secrets } : {}) };
    const spokenIn = languageOf(ctx.said ?? ctx.userText, await userLocale(deps.db, ctx.userId));
    const userKorean = spokenIn === 'ko';
    const values = await koreanWords(deps, ctx.userId, asked, userKorean);
    if (!values) return { call, ok: false, text: 'purpose·terms.items·disclose 는 통화에서 말하므로 한국어로 써서 다시 부른다. 사용자의 말로 쓴 용건은 purposeShown 에 넣는다.', fallback: '전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.' };
    if (values !== asked) {
      // 옮긴 말도 상대에게 보낼 말의 검사를 그대로 거친다.
      const unsayableKorean = unsayableText({ purpose: values.purpose, terms: values.terms, disclose: values.disclose });
      if (unsayableKorean) return say(unsayableKorean);
      if ([values.terms.items ?? '', ...values.disclose].some((t) => isSecretFact(t))) return { call, ok: false, text: rejectionText({ field: 'disclose', why: 'secret' }), fallback: '전화를 준비하지 못했어요. 누구에게 어떤 용건인지 다시 말해 주세요.' };
    }
    // 카드에 따로 보일 것은 다른 언어로 말한 사용자의 용건뿐이다.
    if (values.terms.shown && (values.terms.shown === values.purpose || userKorean)) delete values.terms.shown;
    // 모델이 빠뜨렸으면 서버가 옮겨 채운다. 옮기지 못하면 한국어만 보인다.
    if (!values.terms.shown && spokenIn && spokenIn !== 'ko') {
      try {
        const shown = line(await phonePurposeShown(pickRouter(deps.router, ctx.userId).router, values.purpose, spokenIn), LIMITS.purpose);
        if (foreignAnswer(shown)) values.terms = { ...values.terms, shown };
      } catch (e) {
        logErrorKind('phone_card_unshown', { userId: ctx.userId }, e);
      }
    }
    // 통화 언어를 골랐으면 통화에서 할 말을 그 말로도 카드에 보인다. 옮기지 못하면 한국어만 보인다.
    if (values.terms.language) {
      try {
        const spoken = line(await phoneSpokenLine(pickRouter(deps.router, ctx.userId).router, values.purpose, values.terms.language), LIMITS.purpose);
        values.terms = { ...values.terms, spoken };
      } catch (e) {
        logErrorKind('phone_card_unshown', { userId: ctx.userId }, e);
      }
    }
    // 적어 준 번호가 연락처보다 앞선다.
    const input = call.input as { phonebookId?: unknown; numberIndex?: unknown };
    let picked: PickedNumber | null = null;
    if (phonebookKey && input.phonebookId && !number) {
      const got = await pickPhonebookNumber(deps.db, phonebookKey, ctx.userId, input.phonebookId, input.numberIndex);
      if ('missing' in got) return { call, ok: false, text: notInPhonebookText, fallback: NOT_IN_PHONEBOOK_TEXT };
      if ('which' in got) return { call, ok: false, text: whichNumberText(got.which), fallback: WHICH_NUMBER_TEXT };
      // 같은 이름이 둘인데 가리는 말이 없으면 모델이 고른 쪽에 걸지 않는다.
      const same = namesakes(await loadPhonebook(deps.db, phonebookKey, ctx.userId), got.person, ctx.said ?? ctx.userText);
      if (same.length > 0) return { call, ok: false, text: manyInPhonebookText, fallback: whichNamesakeText(same) };
      picked = got;
      values.label = contactName(got.person.name) || values.label;
    }
    // 번호도 식별자도 없으면 웹에서 찾기 전에 연락처에서 상대 이름을 찾는다. 다른 지점·지역은 이름에 함께 와서 맞지 않는다.
    if (phonebookKey && !picked && !number && !previous && [...values.label].length > 1) {
      const matches = searchPhonebook(await loadPhonebook(deps.db, phonebookKey, ctx.userId), values.label);
      if (matches.length > 1) return { call, ok: false, text: manyInPhonebookText, fallback: WHICH_CONTACT_TEXT };
      if (matches[0]) {
        const got = await pickPhonebookNumber(deps.db, phonebookKey, ctx.userId, matches[0].id, input.numberIndex);
        if ('which' in got) return { call, ok: false, text: `연락처에 있다(phonebookId=${got.which.id}). ${whichNumberText(got.which)}`, fallback: WHICH_NUMBER_TEXT };
        if ('number' in got) {
          picked = got;
          values.label = contactName(got.person.name) || values.label;
        }
      }
    }
    if (passedDates(values.terms, values.existing, deps.now()) !== 'none') {
      return { call, ok: false, text: `terms·existing 의 날짜가 지났다. 오늘은 ${phoneToday(deps.now())} 다. 사용자가 말한 때의 가장 가까운 앞날로 다시 부르고, 알 수 없으면 묻는다.`, fallback: PHONE_PAST_DATE_TEXT };
    }
    // 말한 요일·날짜와 다른 날짜의 카드는 올리지 않는다. 변경은 지금 예약과 새 날짜 가운데 하나가 맞으면 된다.
    const asking = [...(values.terms.date ? [values.terms.date] : []), ...(values.terms.dates ?? []), ...(values.terms.slots ?? []).map((s) => s.date)];
    const changing = values.kind === 'change';
    const meant = dateConflict(
      [ctx.said ?? ctx.userText, values.purpose, asked.purpose, values.terms.shown ?? ''],
      changing || asking.length === 0 ? [...asking, ...(values.existing?.date ? [values.existing.date] : [])] : asking,
      phoneToday(deps.now()),
      changing,
    );
    if (meant) {
      return { call, ok: false, text: `카드의 날짜가 말한 요일·날짜와 다르다. 오늘은 ${spokenWhen(phoneToday(deps.now()))} 이고, 말한 때에 맞는 날짜는 ${meant.map((d) => `${d}(${spokenWhen(d)})`).join(', ') || '알 수 없다'} 다. terms·purpose 를 고쳐 다시 부르고, 알 수 없으면 묻는다.`, fallback: DATE_MISMATCH_TEXT };
    }
    if (when) {
      const dates = [...(values.terms.date ? [values.terms.date] : []), ...(values.terms.dates ?? []), ...(values.terms.slots ?? []).map((s) => s.date), ...(values.existing?.date ? [values.existing.date] : [])];
      if (when.every !== 'once' && ((values.kind !== 'ask' && values.kind !== 'tell') || dates.length > 0)) return say(REPEAT_TEXT);
      if (when.every === 'once' && dates.some((d) => d < when.date)) {
        return { call, ok: false, text: '거는 날(when.date)이 예약 날짜보다 뒤다. 언제 걸지와 언제 예약인지 확인해 다시 부른다.', fallback: '거는 날이 예약 날짜보다 뒤예요. 언제 걸지 다시 말해 주세요.' };
      }
    }
    const fromCallId = inCall?.callId ?? null;
    if (values.terms.name || values.kind === 'book') values.terms = await bookingName(deps, ctx.userId, values.label, values.terms);
    const missing = missingTermsQuestion(values);
    if (missing) return say(missing);

    let found: FoundNumber | null = null;
    if (number) {
      const rule = checkPhoneNumber(number, 'user', sip!.number);
      if (!rule.ok) return say(phoneBlockedText(rule.reason, rule.number));
      if (!(await typed(deps, ctx.userId, rule.number))) {
        return { call, ok: false, text: 'number 는 사용자가 채팅에 글로 적은 번호가 아니다. 가게·기관이면 number 를 빼고 다시 부르고, 개인이면 번호를 적어 달라고 한다.', fallback: ASK_NUMBER_TEXT };
      }
      found = { number: rule.number, source: 'user', sourceUrl: null, sourceTitle: null };
    } else if (previous && !picked) {
      const [old] = /^[0-9a-f-]{36}$/i.test(previous)
        ? await deps.db.select().from(phoneCalls).where(and(eq(phoneCalls.id, previous), eq(phoneCalls.userId, ctx.userId), eq(phoneCalls.practice, false))).limit(1)
        : [];
      if (!old) return { call, ok: false, text: 'previous 인 전화가 없다. previous 를 빼고 다시 부른다.', fallback: ASK_NUMBER_TEXT };
      if (old.numberSource === 'phonebook') return say(RETYPE_NUMBER_TEXT);
      // 번호가 지워졌으면 다시 찾는다.
      if (old.number && old.numberSource) found = { number: old.number, source: old.numberSource, sourceUrl: old.sourceUrl, sourceTitle: old.sourceTitle };
    }

    if (picked) {
      const rule = checkPhoneNumber(picked.number, 'phonebook', sip!.number);
      if (!rule.ok) return say(phoneBlockedText(rule.reason, rule.number));
      found = fromPhonebook(picked, rule.number);
    }

    const refused = await contentRefusal(deps, ctx.userId, values);
    if (refused) return say(refused);
    if (when) {
      if (!found && !previous && !computer) return say(NO_COMPUTER_TEXT);
      const text = await scheduleCall(deps, ctx, {
        rule: when,
        label: values.label,
        purpose: values.purpose,
        call: { practice: false, values: { ...values }, ...(picked ? { phonebook: { id: picked.person.id, index: picked.index } } : number && found ? { number: found.number } : previous ? { previous } : {}) },
        button: '걸기',
        post: !inCall,
      });
      return { call, ok: true, noticed: true, endsTurn: true, text: '고정 문구로 알렸다. 더 말하지 않는다.', fallback: text };
    }
    return say(found ? (await card(deps, ctx.userId, values, found, fromCallId)).text : await startLookup(deps, ctx, values, fromCallId));
  }

  /** 정한 때가 된 전화: 같은 확인 카드를 올린다. 번호를 모르면 지금 찾는다. */
  async function fire(deps: FeatureDeps, userId: string, stored: StoredCall): Promise<string> {
    const values = stored.values as unknown as PhoneRequestValues;
    if (passedDates(values.terms, values.existing, deps.now()) !== 'none') return '부탁한 날짜가 지나 카드를 올리지 않았어요';
    let found: FoundNumber | null = stored.number ? { number: stored.number, source: 'user', sourceUrl: null, sourceTitle: null } : null;
    if (stored.previous) {
      const [old] = await deps.db.select().from(phoneCalls).where(and(eq(phoneCalls.id, stored.previous), eq(phoneCalls.userId, userId), eq(phoneCalls.practice, false))).limit(1);
      if (old?.numberSource === 'phonebook') return RETYPE_NUMBER_TEXT;
      if (old?.number && old.numberSource) found = { number: old.number, source: old.numberSource, sourceUrl: old.sourceUrl, sourceTitle: old.sourceTitle };
    }
    if (stored.phonebook) {
      const got = phonebookKey ? await pickPhonebookNumber(deps.db, phonebookKey, userId, stored.phonebook.id, stored.phonebook.index) : null;
      if (!got || !('number' in got)) return NOT_IN_PHONEBOOK_TEXT;
      found = fromPhonebook(got, got.number);
    }
    return found ? (await card(deps, userId, values, found, null, true)).text : startLookup(deps, { userId, userText: '', messageId: null }, values, null, true);
  }

  /** `propose_phone_call`: 읽은 페이지에 있는 번호만 카드가 된다. */
  async function propose(deps: FeatureDeps, userId: string, lookup: PhoneLookup, call: AgentCall, seen: readonly ModelMessage[], taskId: string): Promise<{ ok: boolean; label: string; text: string }> {
    const no = (text: string) => ({ ok: false, label: '카드를 올리지 못했어요', text });
    const i = (call.input ?? {}) as Record<string, unknown>;
    const url = typeof i.source_url === 'string' ? i.source_url.trim() : '';
    const label = contactName(i.contact);
    if (!label || !url || typeof i.number !== 'string') return no('number·source_url·contact 가 필요하다. contact 는 번호·○·짝 없는 괄호 없이 이름만 쓴다.');
    const rule = checkPhoneNumber(i.number, 'web', sip!.number);
    if (!rule.ok) return no(`이 번호는 걸 수 없다. 마지막 답: 「${phoneBlockedText(rule.reason, rule.number)}」`);
    if (!/^https?:\/\//i.test(url) || SEARCH_URL.test(url)) return no('검색 결과 주소는 출처가 아니다. 공식 페이지나 지도·업체 정보 페이지를 읽는다.');
    const page = readPageIn(seen, url);
    if (!page) return no('source_url 은 이 작업에서 browser_read 로 읽은 페이지여야 한다. 그 페이지를 읽고 다시 부른다.');
    if (SIGNED_IN.test(page.text)) return no('로그인한 페이지는 출처가 아니다. 다른 공개 페이지를 읽는다.');
    if (!phoneNumbersIn(page.text).includes(rule.number)) return no('그 페이지의 글에 이 번호가 없다. 번호가 보이는 페이지를 읽는다.');
    let official: boolean;
    try {
      official = await phoneSourceAllowed(pickRouter(deps.router, userId).router, { contact: label, number: rule.number, url, title: page.title, text: page.text.slice(0, 20_000) });
    } catch (e) {
      logErrorKind('phone_source_unchecked', { userId }, e);
      return no(`출처를 확인하지 못해 카드를 올리지 않았다. 마지막 답: 「${PHONE_UNAVAILABLE_TEXT}」`);
    }
    if (!official) return no(`그 사업장·기관의 안내 페이지가 아니다. 다른 공식 페이지가 없으면 마지막 답: 「${NOT_FOUND_TEXT}」`);
    const values = { ...lookup.request, label };
    const result = await card(deps, userId, values, { number: rule.number, source: 'web', sourceUrl: url, sourceTitle: line(page.title, 80) || null }, lookup.fromCallId, lookup.replace, taskId);
    return { ok: result.made, label: result.made ? '전화 카드를 올렸어요' : '카드를 올리지 못했어요', text: `마지막 답은 「${result.text}」만 쓴다.` };
  }

  return {
    config,
    matchKey: phonebookKey,
    fire,
    async chatTools(deps: FeatureDeps, ctx: ChatToolContext, inCall: { callId: string } | null): Promise<ChatTools> {
      return {
        tools: realPhoneCallToolSet({ phonebook: !!phonebookKey }),
        guides: [realGuide(!!phonebookKey)], plain: true,
        connected: { phone: true },
        run: async (requests: AgentCall[]) => {
          const out: ChatToolResult[] = [];
          for (const [n, call] of requests.entries()) {
            out.push(n === 0 ? await place(deps, ctx, call, inCall) : { call, ok: false, text: `${PHONE_CALL} 은 한 번에 한 통이다.` });
          }
          return out;
        },
      };
    },

    async taskTools(deps: FeatureDeps, ctx: { userId: string; taskId: string }): Promise<TaskTools | null> {
      const [task] = await deps.db.select({ handoff: tasks.handoff }).from(tasks).where(and(eq(tasks.id, ctx.taskId), eq(tasks.userId, ctx.userId)));
      const lookup = (task?.handoff as Handoff | null)?.phone;
      if (!lookup) return null;
      return {
        tools: proposePhoneCallToolSet(),
        guides: [LOOKUP_GUIDE], plain: true,
        connected: { phone: true },
        run: async (call, seen = []) =>
          call.name === PROPOSE_PHONE_CALL ? propose(deps, ctx.userId, lookup, call, seen, ctx.taskId) : { ok: false, label: '실행하지 않았어요', text: `알 수 없는 도구: ${call.name}` },
      };
    },
  };
}
