// 번호 인증과 번호로 알아보기(명세 17)의 API 타입.

/** `SMS_PROVIDER` 에 쓸 수 있는 값. `stub` 은 문자를 보내지 않고 api 로그에 남긴다. */
export const SMS_PROVIDERS = ['stub'] as const;

/** `SMS_PROVIDER` 와 `PHONEBOOK_KEY` 가 둘 다 있는 서버에서만 켠다. 꺼진 서버는 아래 API 가 404 다. */
export const phoneIdentityOn = (env: Record<string, string | undefined>): boolean => (SMS_PROVIDERS as readonly string[]).includes(env.SMS_PROVIDER?.trim() ?? '') && !!env.PHONEBOOK_KEY?.trim();

/** 문자를 받는 나라를 안 정한 서버의 값. */
export const DEFAULT_SMS_COUNTRIES = ['82'];

/** `GET /v1/me/verified-phone`, `verify`·`PATCH` 의 답. `number` 는 `01012345678` 꼴이고 인증 전에는 null 이다. */
export interface VerifiedPhoneResponse {
  number: string | null;
  discoverable: boolean;
  /** `log` 는 문자를 보내지 않는 서버다. */
  delivery: 'sms' | 'log';
  countries: string[];
}

/** `POST /v1/me/verified-phone/codes` */
export interface PhoneCodeRequest {
  number: string;
  discoverable: boolean;
}

/** 초 단위다. */
export interface PhoneCodeResponse {
  codeId: string;
  expiresIn: number;
  resendIn: number;
}

/** `POST /v1/me/verified-phone/verify` */
export interface PhoneVerifyRequest {
  codeId: string;
  code: string;
}

/** `PATCH /v1/me/verified-phone` */
export interface PhoneDiscoverableRequest {
  discoverable: boolean;
}

export const PHONE_CODE_LENGTH = 6;

/** `rate_limited` 는 `retryAfterSeconds` 를 함께 준다. `verification_required` 는 옛 `/v1/me/phone` 의 답이다. */
export type PhoneIdentityErrorCode = 'invalid_number' | 'reauth_required' | 'rate_limited' | 'code_wrong' | 'code_expired' | 'number_in_use' | 'sms_unavailable' | 'verification_required' | 'country_unsupported' | 'number_device_new' | 'number_other_login' | 'number_is_login';

/** `POST /v1/phonebook/links/:id` */
export interface PhonebookLinkRequest {
  accept: boolean;
}

/** 확인받는 연결. `other_account`: 그 항목이 이미 다른 계정과 이어져 있다. `seen_before`: 용건을 주고받은 적이 있다. */
export interface PhonebookAskDto {
  id: string;
  /** 주소록 이름. */
  name: string;
  kind: 'other_account' | 'seen_before';
}

/** 연락처에 이어진 주소록 항목. 여러 항목은 번호를 합친 한 줄이다. */
export interface LinkedPhonebookDto {
  name: string;
  numbers: { number: string; label: 'mobile' | 'work' | 'home' }[];
  entryIds: string[];
}
