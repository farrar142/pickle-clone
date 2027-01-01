/** 로그인 방식(명세 09 §3). `GET /v1/auth/methods` 가 켜진 것만 이 순서로 낸다. */
export const LOGIN_METHODS = ['oidc', 'password', 'phone'] as const;
export type LoginMethod = (typeof LOGIN_METHODS)[number];

/** 앱이 도는 곳(명세 13). `/auth/start?platform=` 과 연결 시작에 싣는다. 없으면 안드로이드다. */
export const APP_PLATFORMS = ['android', 'ios'] as const;
export type AppPlatform = (typeof APP_PLATFORMS)[number];

export interface LoginButton {
  /** `GET /auth/start?provider=<id>` 에 그대로 넣는다. */
  id: string;
  label: string;
}

export type AuthMethodInfo =
  | { type: 'oidc'; buttons: LoginButton[] }
  | { type: 'password'; signup: boolean; inviteRequired: boolean }
  /** `countries` 는 문자를 받을 수 있는 국가 번호(`82`). */
  | { type: 'phone'; countries: string[] };

/** `GET /v1/auth/methods` 의 응답. 로그인 없이 부른다. */
export interface AuthMethodsResponse {
  methods: AuthMethodInfo[];
  /** 패스키로 로그인할 수 있는 서버. */
  passkey?: boolean;
  /** 가입 대기 신청(`/v1/waitlist`)을 받는 서버. */
  waitlist?: boolean;
  /** 가입을 받는 나라(ISO 3166-1). 없으면 가리지 않는다. */
  signupCountries?: string[];
  /** 대기 신청을 두는 날 수. */
  waitlistDays?: number;
}

/** 자체 로그인(`/v1/auth/password/…`, 명세 09 §5·§10). `device` 는 티켓 교환과 같은 꼴이다. */
export interface LoginDevice {
  id: string;
  model?: string;
  appVersion?: string;
}

export interface SignupStartRequest {
  email: string;
  /** 초대가 필요한 서버에서만. `/v1/invites/check` 가 준다. */
  inviteToken?: string;
  device: LoginDevice;
}
export interface CodeFlowResponse {
  flowId: string;
}
export interface SignupVerifyRequest {
  flowId: string;
  code: string;
  device: LoginDevice;
}
export interface SignupVerifyResponse {
  signupToken: string;
}
export interface SignupCompleteRequest {
  signupToken: string;
  password: string;
  device: LoginDevice;
}

export interface PasswordLoginRequest {
  email: string;
  password: string;
  device: LoginDevice;
  /** 이 서버에서 전에 받은 믿는 기기 토큰. */
  trustToken?: string;
}
/** 새 기기다. `mail` 이 false 면 코드를 보내지 못했다(복구 코드는 쓸 수 있다). */
export interface DeviceCodeRequired {
  status: 'device_code_required';
  flowId: string;
  mail: boolean;
  /** 보내기 한도에 걸렸을 때 다시 보낼 수 있기까지의 초. */
  retryAfterSeconds?: number;
}
/** `code`(메일)와 `recoveryCode` 가운데 하나. */
export interface LoginVerifyRequest {
  flowId: string;
  code?: string;
  recoveryCode?: string;
  device: LoginDevice;
}

/** 재설정 시작. 답은 \`CodeFlowResponse\` 이고 주소가 있든 없든 같다. */
export interface ResetStartRequest {
  email: string;
  device: LoginDevice;
}

/** 메일 코드(\`flowId\`,\`code\`) 또는 복구 코드(\`recoveryCode\`). 답은 세션과 \`trustToken\`. */
export interface ResetCompleteRequest {
  email: string;
  password: string;
  flowId?: string;
  code?: string;
  recoveryCode?: string;
  device: LoginDevice;
}

/** 로그인한 계정의 이메일 로그인. \`email\` 이 null 이면 아직 없다. */
export interface PasswordStatusResponse {
  email: string | null;
  recoveryCodesLeft: number;
}

/** \`add\` 뒤. 답은 \`recoveryCodes\` 와 \`trustToken\`. */
export interface AddVerifyRequest {
  flowId: string;
  code: string;
  password: string;
  device: LoginDevice;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  password: string;
}

/** 2단계 인증 수단(명세 21 §16.25). 복구 코드와 다른 기기의 승인은 기본 방식 후보가 아니다. */
export type MfaMethod = 'totp' | 'sms';

/** 로그인 답: 2단계가 남았다. `token` 은 이 로그인에만 쓰고 10분 산다. */
export interface MfaRequired {
  status: 'mfa_required';
  mfa: { token: string; methods: MfaMethod[]; defaultMethod: MfaMethod };
}

/** `GET /v1/mfa`. */
export interface MfaStatusResponse {
  totp: boolean;
  sms: boolean;
  /** 이 서버가 문자를 보낼 수 있고 인증한 번호가 있다. */
  smsAvailable: boolean;
  defaultMethod: MfaMethod | null;
  backupCodesLeft: number;
  /** 패스키를 쓰는 서버가 아니면 null. */
  passkeys: Array<{ id: string; name: string; createdAt: string }> | null;
}

/** 로그인한 기기에 온 로그인 요청. */
export interface LoginRequestInfo {
  id: string;
  device: string | null;
  requestedAt: string;
}

/** 대기 신청을 두는 날 수(`WAITLIST_KEEP_DAYS`). 비우거나 1 이상의 정수가 아니면 180. */
export function waitlistKeepDays(env: Record<string, string | undefined>): number {
  const days = Number(env.WAITLIST_KEEP_DAYS);
  return Number.isInteger(days) && days > 0 ? days : 180;
}
