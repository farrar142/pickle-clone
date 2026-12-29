// 전화 방식과 회선 환경값(명세 14 §12·§15).
import type { PhoneLineMode } from './calls.js';
import { normalizePhoneNumber } from './phoneNumber.js';

export type PhoneCarrierName = 'koreaaitel' | 'fake';

export interface PhoneSipSettings {
  carrier: PhoneCarrierName;
  host: string;
  port: number;
  username: string;
  password: string;
  /** 발신번호(자기 070). 숫자만. */
  number: string;
  publicIp: string;
  /** 걸어 온 전화를 받을 업체 신호 대역. */
  allowedAddresses: string[];
  mediaAddresses: string[];
  /** 인증서가 둘 다 있을 때만. 없으면 발신만 한다. */
  inboundTls: { cert: string; key: string } | null;
  rtpPorts: string;
  numberHashKey: string;
}

export interface PhonePlanSettings {
  monthlyMinutes: number;
  perDay: number;
  planName: string | null;
  /** 업체 구독 시작 시각. 없으면 기간은 매월 1일 0시(`Asia/Seoul`)부터다. */
  billingAnchor: Date | null;
  /** 서버 전체에서 동시에 쓰는 회선 수. 거는 전화와 걸어 온 전화가 하나씩 쓴다. */
  lines: number;
}

export interface PhoneSettings {
  phoneLine: PhoneLineMode;
  phoneSip: PhoneSipSettings | null;
  phonePlan: PhonePlanSettings;
  phoneInvalid: string[];
}

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

/** `callsOn` 이 아니면 방식과 상관없이 `off`. */
export function loadPhoneSettings(env: Record<string, string | undefined>, callsOn: boolean): PhoneSettings {
  const get = (key: string): string => env[key]?.trim() ?? '';
  const invalid: string[] = [];
  const required = (key: string): string => {
    const v = get(key);
    if (!v) invalid.push(key);
    return v;
  };
  const integer = (key: string, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number => {
    const v = get(key);
    if (!v) return fallback;
    const n = Number(v);
    if (/^\d+$/.test(v) && n >= min && n <= max) return n;
    invalid.push(key);
    return fallback;
  };
  const list = (v: string): string[] => v.split(',').map((s) => s.trim()).filter(Boolean);

  const anchor = get('PHONE_BILLING_ANCHOR');
  const billingAnchor = ISO_WITH_ZONE.test(anchor) && !Number.isNaN(Date.parse(anchor)) ? new Date(anchor) : null;
  if (anchor && !billingAnchor) invalid.push('PHONE_BILLING_ANCHOR');
  const phonePlan: PhonePlanSettings = {
    monthlyMinutes: integer('PHONE_MONTHLY_MINUTES', 50, 0),
    perDay: integer('PHONE_PER_DAY', 3, 0),
    planName: get('PHONE_PLAN_NAME') || null,
    // 체험 요금제의 동시 통화 수. 유료 개인 요금제는 5다.
    lines: integer('PHONE_MAX_CONCURRENT', 2, 1),
    billingAnchor,
  };

  const line = get('PHONE_LINE');
  const off: PhoneSettings = { phoneLine: 'off', phoneSip: null, phonePlan, phoneInvalid: [] };
  if (!callsOn) return off;
  if (line === 'practice' || line === 'stub') return { ...off, phoneLine: line };
  if (line !== 'sip') return off;

  const carrier = get('PHONE_CARRIER');
  // 가짜 상대는 시험에서만. 운영 compose 는 `PHONE_FAKE_ALLOW` 를 비운다.
  if (carrier !== 'koreaaitel' && !(carrier === 'fake' && get('PHONE_FAKE_ALLOW') === '1')) invalid.push('PHONE_CARRIER');
  const number = normalizePhoneNumber(get('PHONE_SIP_NUMBER')) ?? '';
  if (!/^070\d{8}$/.test(number)) invalid.push('PHONE_SIP_NUMBER');
  const allowedAddresses = list(get('PHONE_SIP_ALLOWED_ADDRESSES'));
  if (allowedAddresses.length === 0) invalid.push('PHONE_SIP_ALLOWED_ADDRESSES');
  const cert = get('PHONE_SIP_TLS_CERT');
  const key = get('PHONE_SIP_TLS_KEY');
  const phoneSip: PhoneSipSettings = {
    carrier: carrier as PhoneCarrierName,
    host: required('PHONE_SIP_HOST'),
    port: integer('PHONE_SIP_PORT', 5061, 1, 65535),
    username: required('PHONE_SIP_USERNAME'),
    password: required('PHONE_SIP_PASSWORD'),
    number,
    publicIp: required('PHONE_SIP_PUBLIC_IP'),
    allowedAddresses,
    mediaAddresses: list(get('PHONE_SIP_MEDIA_ADDRESSES')),
    inboundTls: cert && key ? { cert, key } : null,
    rtpPorts: get('PHONE_SIP_RTP_PORTS') || '10000-10100',
    numberHashKey: required('PHONE_NUMBER_HASH_KEY'),
  };
  if (invalid.length > 0) return { ...off, phoneInvalid: invalid };
  return { ...off, phoneLine: 'sip', phoneSip };
}
