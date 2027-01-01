// 실제 전화 확인 카드 `phone-call-card@3` 의 상태와 글(명세 14 §6.4). 기록 상세의 줄도 같은 것을 쓴다.
import { phoneTimeTerm, phoneWhen, type PhoneCallKind, type PhoneCallStatus, type PhoneResult, type PhoneTerms } from './calls.js';
import type { PendingActionState } from './connect.js';
import type { Translated } from './i18n.js';
import { normalizePhoneNumber } from './phoneNumber.js';

export const REAL_PHONE_TITLE = '전화 대행';
export const REAL_PHONE_CARD_TITLE = '전화 걸기';
export const SHARE_NUMBER_LABEL = '내 번호를 알려 줘도 돼요';

/** 카드 버튼의 때. 밤이면 `morning`. */
export type PhoneCallWhen = 'now' | 'morning';
export const PHONE_APPROVE_LABELS: Record<PhoneCallWhen, string> = { now: '걸기', morning: '아침 8시에 걸기' };

export interface PhoneRow {
  label: string;
  value: string;
  /** 서버가 「 · 」로 이어 만든 값. 화면 언어로 마디마다 옮긴다. */
  ours?: boolean;
}

export interface PhoneRealCallCardState {
  actionId: string;
  version: number;
  title: string;
  /** 이 카드로 거는 전화. 앱이 진행을 보이고 끊는 데 쓴다. */
  phoneCallId: string;
  /** 상대 이름. */
  name: string;
  /** 하이픈을 넣은 전체 번호. */
  number: string;
  /** 웹에서 찾은 번호의 출처. 직접 적어 준 번호면 둘 다 null. */
  sourceTitle: string | null;
  sourceUrl: string | null;
  rows: PhoneRow[];
  /** 걸기 전에 알릴 것(남은 시간이 짧음, 전에 걸려 온 전화의 거절). 없으면 null. */
  warning: string | null;
  when: PhoneCallWhen;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
  /** 「내 번호」 스위치의 처음 값. */
  shareDefault: boolean;
  /** 스위치를 꺼 두었을 때 옆에 보이는 말. 확정할 것이 없는 전화는 null. */
  shareHint: string | null;
}

/** 「내 번호를 알려 줘도 돼요」를 처음부터 켜 둘 전화. 바꿀 곳은 여기 하나다. */
export const phoneShareDefault = (kind: PhoneCallKind | null): boolean => isBookingKind(kind);
export const PHONE_SHARE_OFF_HINT = '꺼 두면 가게가 연락할 수 없어요';

/** 승인 요청(`POST /v1/actions/{id}/approve`)의 실제 전화 본문. */
export interface PhoneApproveRequest {
  version: number;
  cardVersion: 3;
  shareNumber: boolean;
  /** 누른 버튼. `nightNow` 는 밤 카드의 「지금 걸기」다. */
  when: PhoneCallWhen | 'nightNow';
  /** `shareNumber` 일 때 카드에 보인 「내 전화번호」. 보내지 않는 옛 앱도 있다. */
  myNumber?: string;
}

const KIND_LABELS: Record<PhoneCallKind, string> = { book: '예약', change: '예약 변경', cancel: '예약 취소', ask: '묻기', tell: '전하기' };

export interface PhoneCardSource {
  kind: PhoneCallKind | null;
  purpose: string;
  terms: PhoneTerms;
  existing: { date?: string; time?: string; name?: string } | null;
  disclose: string[];
  secrets?: ReadonlyArray<Pick<PhoneSecret, 'label'>>;
  /** 내 번호를 남겨 달라는 부탁. */
  leaveNumber?: boolean;
}

/** 카드의 날짜는 요일까지 적는다. 다른 언어 화면은 이 꼴에서 옮긴다. */
export function cardWhen(date?: string, time?: string): string {
  const text = phoneWhen(date, time);
  if (!date) return text;
  const day = phoneWhen(date);
  return `${day} (${'일월화수목금토'[new Date(`${date}T00:00:00Z`).getUTCDay()]})${text.slice(day.length)}`;
}

/** 날짜가 여럿이면 앞의 것이 먼저다. */
const inOrder = ([first, ...rest]: string[]) => (rest.length > 0 ? `${first} 먼저, 안 되면 ${rest.join(' 또는 ')}` : first);

function termsText(t: PhoneTerms): string {
  const range = (from: string, to: string) => `${from}~${to}`;
  const days = (t.dates?.length ? t.dates : t.date ? [t.date] : []).map((d) => cardWhen(d));
  const when = t.slots?.length
    ? inOrder(t.slots.map((s) => `${cardWhen(s.date)} ${phoneTimeTerm(s, range)}`))
    : [inOrder(days), phoneTimeTerm(t, range)].filter(Boolean).join(days.length > 1 ? ' · ' : ' ');
  return [when, t.items, t.people ? `${t.people}명` : '', t.name ? `${t.name} 이름으로` : ''].filter(Boolean).join(' · ');
}

/** 카드의 용건과 통화에서 실제로 할 말의 언어가 다를 때, 할 말의 이름. */
const SPOKEN_LABEL = '통화에서 할 말';
const spokenWords = (v: { purpose: string; terms: PhoneTerms }) => v.terms.spoken || v.purpose;
const spokenApart = (v: { purpose: string; terms: PhoneTerms }) => spokenWords(v) !== (v.terms.shown || v.purpose);
const LANGUAGE_NAMES: Record<Translated, string> = { en: 'English', ja: '日本語', 'zh-Hant': '繁體中文', tr: 'Türkçe' };

/** 전화 기록의 용건 글. 사용자의 말로 보이면 통화에서 할 말을 둘째 줄에 붙인다. */
export const phonePurpose = (v: { purpose: string; terms: PhoneTerms }): string =>
  spokenApart(v) ? `${v.terms.shown || v.purpose}\n${SPOKEN_LABEL}: ${spokenWords(v)}` : v.terms.shown || v.purpose;

/** 용건 · 지금 예약(취소할 예약) · 확정해도 되는 것 · 알려 줄 것. */
/** 통화에서 키패드로 누를, 사이트 없이 맡긴 항목(명세 21 §9). 값은 담지 않는다. */
export interface PhoneSecret {
  id: string;
  label: string;
  /** 이 통화에서 눌렀다(항목마다 한 번). */
  pressedAt?: string;
}

export function phoneSecretRows(secrets: ReadonlyArray<Pick<PhoneSecret, 'label'>> | null | undefined): PhoneRow[] {
  if (!secrets?.length) return [];
  return [
    { label: '키패드로 누를 값', value: secrets.map((s) => s.label).join(' · ') },
    { label: '주의', value: '전화 상대가 이 값을 받아요', ours: true },
  ];
}

export function realPhoneRows(v: PhoneCardSource): PhoneRow[] {
  // 카드에는 사용자의 말로 쓴 용건을 보인다. 통화 언어가 다르면 통화에서 할 말도 함께 보인다.
  const purpose = v.terms.shown || v.purpose;
  const rows: PhoneRow[] = [{ label: '용건', value: v.kind ? `${KIND_LABELS[v.kind]} · ${purpose}` : purpose, ...(v.kind ? { ours: true } : {}) }];
  if (v.terms.language) rows.push({ label: '통화 언어', value: LANGUAGE_NAMES[v.terms.language], ours: true });
  if (spokenApart(v)) rows.push({ label: SPOKEN_LABEL, value: spokenWords(v) });
  if ((v.kind === 'change' || v.kind === 'cancel') && v.existing) {
    const current = [cardWhen(v.existing.date, v.existing.time), v.existing.name && `${v.existing.name} 이름`].filter(Boolean).join(' · ');
    if (current) rows.push({ label: v.kind === 'cancel' ? '취소할 예약' : '지금 예약', value: current, ours: true });
  }
  rows.push({ label: '확정해도 되는 것', value: v.kind === 'cancel' ? KIND_LABELS.cancel : termsText(v.terms) || (v.kind === 'tell' ? '전하기만 해요' : '묻기만 해요'), ours: true });
  const number = v.leaveNumber ? '내 번호(「내 번호를 알려 줘도 돼요」를 켜면 남겨요)' : '';
  rows.push({ label: '알려 줄 것', value: [...v.disclose, number].filter(Boolean).join(' · ') || '없음', ours: true });
  rows.push(...phoneSecretRows(v.secrets));
  return rows;
}

const AGREED_TEXT: Record<PhoneCallKind, string> = { book: '예약했다고 답했어요', change: '바꿔 주겠다고 답했어요', cancel: '취소했다고 답했어요', ask: '답을 들었어요', tell: '전했어요' };

/** 묻는 전화에서 상대가 한 답. 고른 값만 싣고 상대의 말은 옮기지 않는다. 없으면 빈 글. */
export function realPhoneAnswerText(kind: PhoneCallKind | null, r: PhoneResult): string {
  if (kind !== 'ask') return '';
  const yesNo = r.answer === 'yes' ? '그렇대요' : r.answer === 'no' ? '아니래요' : '';
  const price = r.price === undefined ? '' : `${r.price.toLocaleString('ko-KR')}원`;
  const values = [yesNo, phoneWhen(r.date, r.time), price].filter(Boolean).join(' · ');
  return values && `상대 답: ${values}`;
}

const DECLINED_TEXT: Partial<Record<PhoneCallKind, string>> = { book: '그날은 예약이 안 된다고 했어요', change: '바꿀 수 없다고 했어요', cancel: '취소할 수 없다고 했어요' };

/** 상대가 분명히 안 된다고 한 예약·변경·취소. 아니면 빈 글. */
export const realPhoneDeclinedText = (kind: PhoneCallKind | null, r: PhoneResult): string => (r.outcome === 'not_done' && r.agreed === 'no' && kind ? (DECLINED_TEXT[kind] ?? '') : '');

/** 결과에 남긴 상대의 말. 다시 연락해 달라는 말이 대답에 없으면 줄을 더한다. 없으면 빈 글. */
export const realPhoneHeardText = (result: PhoneResult): string =>
  [result.heard, result.callback && !result.heard?.includes(result.callback) ? result.callback : '']
    .filter(Boolean)
    .map((words) => `상대: 「${words}」`)
    .join('\n');

export const NUMBER_ASKED_TEXT = '가게가 연락받을 번호를 물었어요';
/** 확정 문장까지 못 가고 끊긴 예약류에 붙는다. */
export const NOT_CONFIRMED_TEXT = '확정 안 됨';
/** 상대에게 확정할 것이 있는 통화. */
export const isBookingKind = (kind: PhoneCallKind | null): boolean => kind === 'book' || kind === 'change' || kind === 'cancel';

/** 끝난 실제 전화의 결과 한 줄(명세 14 §11). */
export function realPhoneResultText(kind: PhoneCallKind | null, result: PhoneResult): string {
  if (result.unanswered) return '답을 못 들었어요';
  if (result.numberAsked) return NUMBER_ASKED_TEXT;
  if ((result.outcome === 'done' || result.outcome === 'not_done') && realPhoneAnswerText(kind, result)) {
    // 상대의 말을 함께 보이면 고른 값은 덧붙이지 않는다.
    return result.heard ? AGREED_TEXT.ask : `${AGREED_TEXT.ask} · ${realPhoneAnswerText(kind, result)}`;
  }
  const unfinished = kind === 'ask' ? '답을 못 들었어요' : kind === 'tell' ? '전했는지 확인하지 못했어요' : '확정하지 못했어요';
  switch (result.outcome) {
    case 'done':
      if (result.agreed === 'yes') return AGREED_TEXT[kind ?? 'ask'];
      return kind === 'ask' ? AGREED_TEXT.ask : unfinished;
    case 'not_done':
      return realPhoneDeclinedText(kind, result) || unfinished;
    case 'needs_owner':
      return '직접 확인이 필요해요';
    case 'cut': {
      const cut = result.endedBy !== 'other' ? '중간에 끊겼어요' : result.early ? '상대가 바로 끊었어요' : '상대가 먼저 끊었어요';
      return isBookingKind(kind) ? `${cut} · ${NOT_CONFIRMED_TEXT}` : cut;
    }
    case 'refused':
      return 'AI 전화를 원하지 않아 끊었어요';
    case 'identity_required':
      return '본인 확인이 필요해 멈췄어요';
    case 'voicemail':
      return kind === 'tell' ? '음성 사서함으로 넘어가 말을 전하지 못했어요' : '음성 사서함으로 넘어갔어요';
    case 'ars_failed':
      return '자동 안내를 넘지 못했어요';
    case 'wrong_number':
      return '그 번호가 아니라고 해요';
    case 'no_speech':
      return '말이 없어 끊었어요';
  }
}

/** 전화 기록 목록의 짧은 결과. 말할 것이 없으면 null. */
export function phoneResultLabel(p: { kind: PhoneCallKind | null; status: PhoneCallStatus; result: PhoneResult | null; answered: boolean; busy?: boolean }): string | null {
  if (p.status === 'no_answer') return '응답 없음';
  if (p.status === 'declined') return p.busy ? '통화 중이라 못 받음' : '안 받음';
  if (p.status === 'cancelled') return '취소';
  if (p.status === 'failed') return p.answered ? '중간에 끊김' : null;
  if (p.status !== 'completed' || !p.result) return null;
  const { outcome, agreed, numberAsked } = p.result;
  if (numberAsked) return '확정 못 함';
  if (outcome === 'voicemail') return '음성사서함';
  if (outcome === 'refused') return '거절';
  if (outcome === 'cut' || outcome === 'no_speech') return '중간에 끊김';
  if (outcome === 'not_done' && agreed === 'unclear' && (p.result.answer ?? 'unclear') === 'unclear' && !p.result.endedBy) {
    return p.kind === 'ask' ? '답 못 들음' : p.kind === 'tell' ? '전달 확인 못 함' : '확정 못 함';
  }
  // 묻기·전하기는 예약의 말을 쓰지 않는다.
  if ((outcome !== 'done' && outcome !== 'not_done') || p.kind === 'ask' || p.kind === 'tell') return null;
  if (outcome === 'not_done' || agreed === 'no') return '안 된대요';
  if (agreed !== 'yes') return null;
  return p.kind === 'cancel' ? '취소' : '예약됨';
}

/** 「내 전화번호」로 받는 번호(010 11자리). 숫자만 돌려주고 아니면 null. */
export function ownMobileNumber(raw: string): string | null {
  const number = normalizePhoneNumber(raw);
  return number && /^010\d{8}$/.test(number) ? number : null;
}

/** 국가 번호를 고른 휴대폰 번호의 저장 꼴. 한국은 `010…`, 다른 나라는 `+국가번호…`. */
export function mobileNumberOf(raw: string, country: string): string | null {
  if (country === '82') return ownMobileNumber(raw);
  const digits = raw.replace(/[\s()-]/g, '');
  const local = digits.replace(/^0/, '');
  return /^\d+$/.test(digits) && /^\d{6,14}$/.test(local) ? `+${country}${local}` : null;
}

/** 숫자만 있는 번호에 하이픈을 넣는다(`normalizePhoneNumber` 의 결과). */
export function formatPhoneNumber(number: string): string {
  if (/^1\d{7}$/.test(number)) return `${number.slice(0, 4)}-${number.slice(4)}`;
  const head = number.startsWith('02') ? 2 : number.startsWith('050') ? 4 : 3;
  if (number.length < head + 7) return number;
  return `${number.slice(0, head)}-${number.slice(head, -4)}-${number.slice(-4)}`;
}
