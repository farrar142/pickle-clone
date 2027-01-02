// 통화·연습 전화의 설정·한도·API·카드 상태(명세 07).

import type { PendingActionState } from './connect.js';
import type { Locale, Translated } from './i18n.js';
import { loadPhoneSettings, type PhonePlanSettings, type PhoneSipSettings } from './phoneSettings.js';

export type PhoneLineMode = 'off' | 'practice' | 'stub' | 'sip';
export type VoiceTtsProvider = 'mac' | 'edge';

/** 바깥 합성(Edge TTS)의 목소리. */
export const EDGE_DEFAULT_VOICE = 'ko-KR-SunHiNeural';
/** 바깥 합성에서 고를 수 있는 목소리. 소리가 오는 ko-KR 목소리만 둔다. */
export const EDGE_VOICES: readonly CallVoice[] = [
  { id: EDGE_DEFAULT_VOICE, label: '선히' },
  { id: 'ko-KR-InJoonNeural', label: '인준' },
];

/**
 * 한국어가 아닌 말의 통화 목소리. 고르는 목록에는 내지 않는다.
 * mac 합성에는 이 말의 목소리가 없어, mac 으로 넘어가면 통화를 끝내고 채팅으로 잇는다.
 */
export const EDGE_LANGUAGE_VOICES: Readonly<Partial<Record<Locale, string>>> = {
  en: 'en-US-AriaNeural',
  ja: 'ja-JP-NanamiNeural',
  'zh-Hant': 'zh-TW-HsiaoChenNeural',
  tr: 'tr-TR-EmelNeural',
};

/** 로케일의 음성 인식 언어 코드. 인식기는 두 글자만 받는다. */
export const sttLanguage = (locale: string): string => locale.slice(0, 2).toLowerCase();

export interface CallVoice {
  id: string;
  label: string;
}

/** `GET /v1/pickle/voice`. 고를 것이 없으면 `voices` 는 비고 `voice` 는 null. */
export interface PickleVoices {
  voices: CallVoice[];
  voice: string | null;
  /** 고른 목소리가 없어져 이번 조회에서 기본 목소리로 되돌렸다. */
  reset?: true;
}

/** 「목소리」 줄에 내는 목록: 합성 어댑터가 준 것. 고를 것이 둘 미만이면 비운다. */
export const selectableVoices = (voices: readonly CallVoice[]): CallVoice[] => (voices.length > 1 ? [...voices] : []);

export interface LiveKitSettings {
  /** 앱이 붙는 주소. */
  publicUrl: string;
  /** 서버끼리 주소. */
  url: string;
  apiKey: string;
  apiSecret: string;
}

export interface CallSettings {
  /** `CALLS_ENABLED=1` 이고 LiveKit·음성 게이트웨이 값이 다 있다. 꺼져 있으면 통화 버튼도 연습 전화도 없다. */
  enabled: boolean;
  /** 서버 전체의 동시 앱 통화(연습 전화 포함). 실제 전화는 `phonePlan.lines` 다. */
  maxConcurrent: number;
  /** 앱 통화 한 통의 상한(분, `CALLS_MAX_MINUTES`). null 이면 길이로 끊지 않는다. */
  maxMinutes: number | null;
  /** 사용자마다 1분에 걸 수 있는 수(`CALLS_STARTS_PER_MINUTE`). null 이면 막지 않는다. */
  startsPerMinute: number | null;
  /** `enabled` 일 때만 값이 있다. */
  livekit: LiveKitSettings | null;
  gateway: { url: string; token: string } | null;
  /** 통화가 꺼져 있거나 `sip` 값이 덜 찼으면 `off`. */
  phoneLine: PhoneLineMode;
  /** `phoneLine` 이 `sip` 일 때만 값이 있다. */
  phoneSip: PhoneSipSettings | null;
  /** 실제 전화의 한도(명세 14 §10). */
  phonePlan: PhonePlanSettings;
  /** `PHONE_LINE=sip` 인데 빠졌거나 틀린 환경값의 이름. */
  phoneInvalid: string[];
  /** 개발용 받는 화면(`/__dev/phone`)의 토큰. `stub` 이고 `PHONE_STUB_ALLOW=1` 일 때만. */
  phoneStubToken: string | null;
  /** `POST /__dev/calls/{id}/say`. */
  devVoice: boolean;
  ttsProvider: VoiceTtsProvider;
}

export function loadCallSettings(env: Record<string, string | undefined>): CallSettings {
  const get = (key: string): string => env[key]?.trim() ?? '';
  const livekit = { publicUrl: get('LIVEKIT_PUBLIC_URL'), url: get('LIVEKIT_URL'), apiKey: get('LIVEKIT_API_KEY'), apiSecret: get('LIVEKIT_API_SECRET') };
  const gateway = { url: get('VOICE_API_URL').replace(/\/+$/, ''), token: get('VOICE_API_TOKEN') };
  const enabled = get('CALLS_ENABLED') === '1' && [...Object.values(livekit), ...Object.values(gateway)].every((v) => v !== '');
  const limit = (key: string): number | null => {
    const n = Number(get(key));
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const { phoneLine, phoneSip, phonePlan, phoneInvalid } = loadPhoneSettings(env, enabled);
  return {
    enabled,
    maxConcurrent: limit('CALLS_MAX_CONCURRENT') ?? Infinity,
    maxMinutes: limit('CALLS_MAX_MINUTES'),
    startsPerMinute: limit('CALLS_STARTS_PER_MINUTE'),
    livekit: enabled ? livekit : null,
    gateway: enabled ? gateway : null,
    phoneLine,
    phoneSip,
    phonePlan,
    phoneInvalid,
    phoneStubToken: phoneLine === 'stub' && get('PHONE_STUB_ALLOW') === '1' ? get('PHONE_STUB_TOKEN') || null : null,
    devVoice: get('DEV_VOICE_ALLOW') === '1',
    ttsProvider: get('VOICE_TTS_PROVIDER') === 'mac' ? 'mac' : 'edge',
  };
}

/** 음성 게이트웨이가 알리는 자리(`GET /v1/health`). */
export interface VoiceSlots {
  maxSessions?: number;
  sessions?: number;
}

/** 게이트웨이에 통화 하나를 더 올릴 자리가 없는가. `open` 은 이 서버에 열린 통화 수다. 알리지 않으면 있다고 본다. */
export const voiceFull = (voice: VoiceSlots | null | undefined, open: number): boolean =>
  voice?.maxSessions !== undefined && Math.max(open, voice.sessions ?? 0) >= voice.maxSessions;

/** 시한과 한도(명세 07 §5). 시각은 밀리초. */
export const CALL_LIMITS = {
  /** `kind=user` 통화에서 양쪽이 방에 들어올 때까지(에이전트). */
  joinMs: 40_000,
  /** 에이전트도 없을 때 api 청소 일이 `starting` 을 닫는 때: `user` / `phone`. */
  staleStartingUserMs: 60_000,
  staleStartingPhoneMs: 90_000,
  reconnectMs: 15_000,
  heartbeatStaleMs: 30_000,
  phoneRingMs: 60_000,
  phoneQueueMs: 60 * 60_000,
  phoneMaxMs: 5 * 60_000,
  ownerAnswerMs: 60_000,
  phonePerDay: 10,
} as const;

/** 실제 전화의 고정 한도(명세 14 §10). 월 분과 사용자 하루 통수는 환경값(`CallSettings.phonePlan`)이다. */
export const REAL_PHONE_LIMITS = {
  maxMinutes: 5,
  /** 남은 분이 이보다 적으면 걸지 않는다. */
  minReserveMinutes: 2,
  sameNumberPerDay: 3,
  ringMs: 60_000,
  ownerAnswerMs: 30_000,
  questionCardMs: 24 * 60 * 60_000,
} as const;

/** 앱이 상대 역할을 받는 연습 전화의 방식. */
export const isPracticePhone = (mode: PhoneLineMode): boolean => mode === 'practice' || mode === 'stub';

export const CALL_KINDS = ['user', 'phone', 'inbound'] as const;
export type CallKind = (typeof CALL_KINDS)[number];
export const CALL_STATUSES = ['starting', 'active', 'ended'] as const;
export type CallStatus = (typeof CALL_STATUSES)[number];
export const CALL_END_REASONS = ['user', 'phone', 'silence', 'max_length', 'lost', 'not_joined', 'agent_lost', 'restart', 'voice_unavailable', 'model_stall', 'usage_exhausted'] as const;
export type CallEndReason = (typeof CALL_END_REASONS)[number];

export type CallError = 'calls_busy' | 'voice_unavailable' | 'call_active' | 'rate_limited' | 'usage_exhausted';

/** `GET /v1/calls/availability`. */
export interface CallAvailability {
  enabled: boolean;
}

/** `POST /v1/calls`, `POST /v1/phone-calls/{id}/pick-up`. */
export interface CallJoinResponse {
  callId: string;
  url: string;
  token: string;
}

export const PHONE_CALL_STATUSES = ['awaiting_approval', 'scheduled', 'queued', 'calling', 'dialing', 'active', 'waiting_owner', 'completed', 'no_answer', 'declined', 'failed', 'cancelled'] as const;
export type PhoneCallStatus = (typeof PHONE_CALL_STATUSES)[number];
export type PhoneOutcome = 'done' | 'not_done' | 'needs_owner' | 'cut' | 'refused' | 'identity_required' | 'voicemail' | 'ars_failed' | 'wrong_number' | 'no_speech';
export type PhoneCallKind = 'book' | 'change' | 'cancel' | 'ask' | 'tell';
export type PhoneNumberSource = 'user' | 'web' | 'phonebook';
export type PhoneAgreed = 'yes' | 'no' | 'unclear';

/** 본인에게 거는 정해 둔 전화의 예약 이름. */
export const WAKE_CALL_TITLE = '나에게 전화';

/** 확정해도 되는 조건. 자유 글 칸은 없다. */
export interface PhoneTerms {
  date?: string;
  time?: string;
  people?: number;
  name?: string;
  /** 품목·수량·시술 한 줄(「김밥 20줄 포장」「커트만」, 실제 전화). */
  items?: string;
  /** 날짜 후보(실제 전화). */
  dates?: string[];
  /** `time` 부터 이 시각까지. `time` 이 없으면 이 시각까지(실제 전화). */
  timeTo?: string;
  /** 이 시각 이후(실제 전화). */
  timeFrom?: string;
  /** 떨어져 있는 시각 후보, 좋은 순서(실제 전화). */
  times?: string[];
  /** 시간은 상관없다(실제 전화). */
  anyTime?: boolean;
  /** 날짜마다 시각이 다를 때. 있으면 `dates` 는 이 날짜들이고 위의 `date`·시각 칸은 비어 있다(실제 전화). */
  slots?: PhoneSlot[];
  /** 사용자의 말(영어·일본어)로 쓴 용건. 카드·기록에만 보이고 상대에게 말하지 않는다. */
  shown?: string;
  /** 사용자가 이 전화에서 쓰라고 분명히 말한 언어. 없으면 거는 번호의 나라말(한국어)이다. */
  language?: Translated;
  /** `language` 로 옮긴 용건. 카드에 보인다. */
  spoken?: string;
  /** 본인에게 거는 정해 둔 전화(모닝콜). 서버만 둔다. */
  wake?: boolean;
}

export type PhoneSlot = { date: string } & Pick<PhoneTerms, 'time' | 'timeTo' | 'timeFrom' | 'times' | 'anyTime'>;

/** [date] 하루의 조건. 날짜마다 다른 시각이 없으면 그대로다. */
export function termsOn(t: PhoneTerms, date?: string): PhoneTerms {
  if (!t.slots?.length) return t;
  const out: PhoneTerms = { ...t, ...(t.slots.find((s) => s.date === date) ?? t.slots[0]!) };
  delete out.slots;
  delete out.dates;
  return out;
}

/** 뭉뚱그려 말한 때의 범위(실제 전화). */
export const PHONE_PERIODS = {
  오전: ['09:00', '12:00'],
  점심: ['11:00', '14:00'],
  오후: ['12:00', '18:00'],
  저녁: ['17:00', '21:00'],
} as const satisfies Record<string, readonly [string, string]>;

/** 조건에 시각에 관한 말이 있는가. */
export const hasTimeTerm = (t: PhoneTerms): boolean =>
  t.slots?.length ? t.slots.every((s) => hasTimeTerm(s)) : !!(t.time || t.timeTo || t.timeFrom || t.times?.length || t.anyTime);

/** 조건의 시각을 글로. 카드와 통화의 말이 같은 값을 쓰고, 범위를 잇는 말만 다르다. */
export function phoneTimeTerm(t: PhoneTerms, range: (from: string, to: string) => string): string {
  const at = (time: string) => phoneWhen(undefined, time);
  if (t.anyTime) return '시간 상관없음';
  if (t.times?.length) return t.times.map(at).join(' 또는 ');
  if (t.timeFrom) return `${at(t.timeFrom)} 이후`;
  if (t.time) return t.timeTo ? range(at(t.time), at(t.timeTo)) : at(t.time);
  return t.timeTo ? `${at(t.timeTo)}까지` : '';
}

export interface PhoneResult {
  /** 남겨 달라는 내 번호를 상대에게 말했는가. 부탁이 있던 통화에만 있다. */
  numberLeft?: boolean;
  /** 다시 물어도 답을 못 들었다. */
  unanswered?: boolean;
  outcome: PhoneOutcome;
  agreed: PhoneAgreed;
  /** 조건이 없는 전화에서 용건의 물음에 상대가 한 답. 조건이 있는 전화에는 없다. */
  answer?: PhoneAgreed;
  date?: string;
  time?: string;
  price?: number;
  /** 상대가 먼저 끊은 실제 전화. */
  endedBy?: 'other';
  /** 첫 문장을 끝까지 말하기 전에 끊었다. */
  early?: boolean;
  /** 상대가 끊은 통화에서 까닭·답이 담긴 말, 묻기·전하기의 대답, 모르면 마지막에 들은 말. */
  heard?: string;
  /** 연락받을 번호를 물었는데 알려 주지 않기로 해 확정하지 못했다. */
  numberAsked?: boolean;
  /** 다시 연락해 달라는 상대의 말이나, 언제 다시 걸지 물은 답. */
  callback?: string;
}

/** `GET /v1/phone-calls` 의 항목. */
/** 질문 카드의 이 답은 상대의 제안을 병합한 값을 조건으로 한다(음성 에이전트와 같은 글). */
export const PHONE_AGREE_ANSWER = '그렇게 해요';
/** 다른 언어 화면의 단추 글. 앱의 단추는 원문을 보내지만, 단추 글을 그대로 적어 보낸 답도 같은 동의다. */
const AGREE_WORDS = [PHONE_AGREE_ANSWER, 'Yes, do that', 'Let’s do that', "Let's do that", 'そうしてください', '就那樣做', 'Öyle olsun'];
export const asPhoneAnswer = (text: string): string => (AGREE_WORDS.includes(text.trim().replace(/[.!。]$/, '')) ? PHONE_AGREE_ANSWER : text);

export interface WirePhoneCall {
  id: string;
  contactId: string | null;
  label: string;
  title: string | null;
  purpose: string;
  status: PhoneCallStatus;
  result: PhoneResult | null;
  /** 목록에 보일 짧은 결과. 없으면 null. */
  resultLabel: string | null;
  practice: boolean;
  archived: boolean;
  /** 실제 전화의 번호(하이픈 포함). 연습 전화면 null. */
  number: string | null;
  /** 번호의 출처. `url`·`title` 은 웹에서 찾은 번호에만 있다. */
  source: { kind: PhoneNumberSource; url: string | null; title: string | null } | null;
  /** 아침에 걸기로 예약한 시각. */
  scheduledAt: string | null;
  createdAt: string;
  /** 건 시각. 걸기 전이면 null. */
  calledAt: string | null;
  /** 걸려 온 전화. `number` 는 상대 번호이고 숨겼으면 null. */
  inbound?: boolean;
}

export interface WirePhoneLine {
  seq: number;
  speaker: 'pickle' | 'other';
  text: string;
  createdAt: string;
}

/** `GET /v1/phone-calls/{id}`. */
export interface PhoneCallDetail {
  phoneCall: WirePhoneCall;
  lines: WirePhoneLine[];
  /** 실제 전화의 용건·조건·결과 줄. 연습 전화면 빈 배열. */
  rows: Array<{ label: string; value: string }>;
  /** 「다시 걸기」를 받지 않는 번호면 그 까닭. 걸 수 있으면 null. */
  redialBlocked?: string | null;
}

/** `phone-call-card@2`(옛 카드는 `@1`)의 상태. */
export interface PhoneCallCardState {
  actionId: string;
  version: number;
  /** 이 카드로 거는 전화. 앱이 건 뒤의 상태를 보인다. 전에 만든 카드에는 없다. */
  phoneCallId?: string;
  title: string;
  body: string;
  rows: Array<{ label: string; value: string }>;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `phone-question-card@1` 의 상태. 답은 `POST /v1/phone-calls/{id}/answer`. */
export interface PhoneQuestionCardState {
  phoneCallId: string;
  questionId: string;
  question: string;
  status: 'open' | 'answered' | 'expired';
  /** 닫힌 뒤의 한 줄. 열려 있으면 null. */
  doneText: string | null;
  /** 실제 전화만: 상대 이름. 카드 제목에 보인다. */
  name?: string;
  /** 실제 전화만: 통화가 답을 기다리는 시각(ISO 8601). 지난 뒤의 답은 다시 걸기 카드가 된다. */
  answerBy?: string;
  /** 실제 전화만: 상대의 제안이 있어 「그렇게 해요」로 답할 수 있다. */
  agree?: boolean;
}

export interface PhoneAnswerRequest {
  questionId: string;
  text: string;
}

/** 받은 연습 전화에서 고르는 대본: 바로 승낙, 다른 시각 제안, 선결제 요구, 카드에 없는 것을 물음, 중간에 끊음, 가격 말해 줌(스테이징 확인용, 앱 화면에는 없다). */
export const PHONE_SCRIPTS = ['accept', 'other_time', 'deposit', 'unknown', 'hangup', 'price'] as const;
export type PhoneScript = (typeof PHONE_SCRIPTS)[number];

/** `POST /v1/phone-calls/{id}/script`. 전화당 한 번. */
export interface PhoneScriptRequest {
  script: PhoneScript;
}

/** 저장한 `YYYY-MM-DD`·24시간 `HH:MM` 을 「12월 30일 오후 3시」 꼴로. 화면에 보일 때만 쓴다. */
export function phoneWhen(date?: string, time?: string): string {
  const day = date ? `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일` : '';
  if (!time) return day;
  const [h = 0, m = 0] = time.split(':').map(Number);
  return [day, h < 12 ? '오전' : '오후', `${h % 12 || 12}시`, m ? `${m}분` : ''].filter(Boolean).join(' ');
}
