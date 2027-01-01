// 휴대폰 데이터와 알람(명세 21 §16.31). 앱의 `DeviceData.kt` 와 같은 꼴이다.

/** 휴대폰에서 읽는 것. */
export const PHONE_READ_KINDS = ['reminders', 'photos', 'music', 'steps', 'screen_time'] as const;
export type PhoneReadKind = (typeof PHONE_READ_KINDS)[number];
/** 위치(명세 21 §16.29). `location_background` 는 앱을 닫아 둔 동안의 위치다. */
export const PHONE_LOCATION = 'location';
export const PHONE_LOCATION_BACKGROUND = 'location_background';
/** 기기마다 켜는 것. `alarm` 은 알람·타이머다. */
export const PHONE_KINDS = ['alarm', ...PHONE_READ_KINDS, PHONE_LOCATION, PHONE_LOCATION_BACKGROUND] as const;
export type PhoneKind = (typeof PHONE_KINDS)[number];
/** 대화에서 허용을 부탁하는 것. 백그라운드 위치는 설정에서만 켠다. */
export type PhoneAccessKind = Exclude<PhoneKind, typeof PHONE_LOCATION_BACKGROUND>;
/** 남에게 말해도 되는지를 정하는 것. 일정은 캘린더를 켠 기기에서 읽는다. */
export const PHONE_SHARE_KINDS = ['calendar', ...PHONE_READ_KINDS] as const;
export type PhoneShareKind = (typeof PHONE_SHARE_KINDS)[number];

export const PHONE_READ = 'phone.read';
export const PHONE_CLOCK = 'phone.clock';
/** 고른 사진을 보관함에 올려 달라는 요청. */
export const PHONE_PHOTOS = 'phone.photos';
export const PHONE_ITEM_LIMIT = 100;
/** 한 번에 채팅으로 가져오는 사진. 서버 설정 `PHONE_PHOTO_LIMIT` 이 바꾼다. */
export const PHONE_PHOTO_LIMIT = 5;
/** 말하는 대로 찾아 읽는 모델에 주는 것. 사진은 따로 고른다. */
export const PHONE_LOOK_KINDS = ['reminders', 'music', 'steps', 'screen_time'] as const;
export type PhoneLookKind = (typeof PHONE_LOOK_KINDS)[number];

export interface PhoneItem {
  /** 사진을 골라 가져올 때 쓴다. */
  id?: string;
  title: string;
  detail?: string;
  /** ISO 순간이거나 `YYYY-MM-DD`. */
  at?: string;
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** 앱이 읽어 온 것. 꼴이 아니면 null. */
export function parsePhoneItems(result: Record<string, unknown>): { items: PhoneItem[]; truncated: boolean } | null {
  if (!Array.isArray(result.items)) return null;
  const items: PhoneItem[] = [];
  for (const raw of result.items.slice(0, PHONE_ITEM_LIMIT)) {
    const i = (raw ?? {}) as Record<string, unknown>;
    const title = text(i.title, 200);
    if (!title) continue;
    const detail = text(i.detail, 200);
    const at = text(i.at, 40);
    const id = text(i.id, 200);
    items.push({ ...(id ? { id } : {}), title, ...(detail ? { detail } : {}), ...(at && !Number.isNaN(Date.parse(at)) ? { at } : {}) });
  }
  return { items, truncated: result.truncated === true || result.items.length > PHONE_ITEM_LIMIT };
}

export interface PhoneLocation {
  lat: number;
  lng: number;
  /** 미터. */
  accuracy?: number;
}

/** 앱이 보낸 좌표. 지구 위의 값이 아니면 null. */
export function parsePhoneLocation(result: Record<string, unknown>): PhoneLocation | null {
  const { lat, lng, accuracy } = result;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return null;
  return { lat, lng, ...(typeof accuracy === 'number' && accuracy >= 0 ? { accuracy: Math.min(accuracy, 1e6) } : {}) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** 앱이 올린 사진의 첨부 id. */
export const parseUploaded = (result: Record<string, unknown>): string[] => (Array.isArray(result.artifactIds) ? result.artifactIds.filter((v): v is string => typeof v === 'string' && UUID.test(v)) : []);

export type ClockAsk =
  | { action: 'set_alarm'; hour: number; minute: number; label?: string }
  | { action: 'cancel_alarm'; hour?: number; minute?: number; label?: string }
  | { action: 'start_timer'; seconds: number; label?: string };

/** 타이머는 하루까지. */
const TIMER_MAX_S = 24 * 60 * 60;

/** 모델이 고른 것. 시각·길이가 맞지 않으면 null. */
export function parseClockAsk(input: unknown): ClockAsk | null {
  const i = (input ?? {}) as Record<string, unknown>;
  const label = text(i.label, 50);
  const named = label ? { label } : {};
  const time = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(text(i.time, 5));
  const at = time ? { hour: Number(time[1]), minute: Number(time[2]) } : null;
  if (i.action === 'set_alarm') return at ? { action: 'set_alarm', ...at, ...named } : null;
  if (i.action === 'cancel_alarm') return { action: 'cancel_alarm', ...at, ...named };
  if (i.action !== 'start_timer') return null;
  const seconds = Math.round((Number(i.minutes) || 0) * 60 + (Number(i.seconds) || 0));
  return seconds > 0 && seconds <= TIMER_MAX_S ? { action: 'start_timer', seconds, ...named } : null;
}

export interface PhoneDataView {
  /** 이 요청을 낸 휴대폰. */
  deviceId: string | null;
  devices: Array<{ id: string; model: string | null; kinds: PhoneKind[] }>;
  /** 「공개 범위에 따라」로 둔 것. */
  shared: PhoneShareKind[];
}

/** 백그라운드 위치를 켠 휴대폰이 알리는 일. */
export const LOCATION_EVENTS = ['arrive', 'leave', 'move'] as const;
export type LocationEvent = (typeof LOCATION_EVENTS)[number];
