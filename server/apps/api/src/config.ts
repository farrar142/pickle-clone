import { loadAttachmentLimits, type AttachmentLimits } from './attachments/limits.js';
import { loadMailConfig, type MailConfig } from './mail/config.js';
import { loadSmsConfig, type SmsConfig, INVITE_LINK_MAX_DEFAULT } from '@pickle/events';
import { PLACEHOLDER_BASE_URL } from './placeholderUrl.js';
import { LOGIN_METHODS, parseFeedbackEmail, TAKEOVER_DEFAULTS, type LoginMethod, waitlistKeepDays } from '@pickle/protocol';
import { INTEGRITY_PROVIDERS, type IntegrityProvider } from './login/integrity.js';
import { loadOidcProviders, type OidcProvider } from './oidcConfig.js';
import { pcEnabledOf } from '@pickle/core/base/config.js';

export interface Config {
  publicBaseUrl: string;
  /** 외부 OIDC 발급자들. `oidc` 를 끄면 비어 있다. */
  oidc: OidcProvider[];
  sessionJwtSecret: string;
  /** 번호 연락처를 잠그는 키. 없으면 번호 연락처를 켜지 않는다(명세 15 §6). */
  phonebookKey: string | null;
  /** 번호 인증(명세 17). `SMS_PROVIDER` 나 `PHONEBOOK_KEY` 가 비면 null. */
  sms?: SmsConfig | null;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  /** 직전 갱신 토큰을 한 번 더 받아 주는 시간(동시 갱신 대비). */
  refreshGraceSeconds: number;
  /** 계정 하나가 함께 로그인할 수 있는 기기 수. 넘으면 가장 오래 쓰지 않은 기기를 로그아웃한다. */
  maxDevices: number;
  /** 앱이 본인 확인을 다시 묻는 주기(일). */
  unlockCheckDays: number;
  /** 이만큼 쓰지 않은 계정은 번호 로그인에서 한 번 더 확인한다. */
  phoneLoginDormantDays: number;
  /** 사용자당 1분에 보낼 수 있는 `message.send` 수. */
  chatRatePerMinute: number;
  /** 초대 링크를 함께 둘 수 있는 수(`INVITE_LINK_MAX`). */
  inviteLinkMax: number;
  /** 초대 링크의 만료(일). null 이면 만료가 없다. */
  inviteLinkTtlDays: number | null;
  /** 제안 새로 고침의 하루 횟수. null 이면 막지 않는다. */
  exploreRefreshesPerDay: number | null;
  /** 문제 신고의 하루 건수. null 이면 막지 않는다. */
  reportsPerDay: number | null;
  /** 사용자당 1분에 보낼 수 있는 `permission.answer` 수. */
  permissionAnswerRatePerMinute: number;
  /** 새 말의 판정이 안 끝났을 때 버튼 답을 잡아 두는 최장 시간(ms). 넘으면 버튼 답을 그대로 확정한다. */
  judgeHoldMs: number;
  authTicketTtlSeconds: number;
  /** 로그인 중개 진행 값(state 등)의 수명. */
  authFlowTtlSeconds: number;
  inviteTokenTtlSeconds: number;
  inviteCheckMaxAttempts: number;
  inviteCheckWindowSeconds: number;
  /** assetlinks.json 에 넣을 앱 서명 인증서 SHA-256 지문들(릴리스 + 선택으로 디버그). */
  assetlinksFingerprints: string[];
  /** 이 주소에서 온 연결만 프록시로 믿어 X-Forwarded-For 를 따른다(쉼표 목록, loopback·uniquelocal 같은 이름 가능). */
  trustedProxies: string[];
  androidPackage: string;
  /** 아이폰 앱의 `<팀 ID>.<번들 ID>`. 둘 가운데 하나라도 비면 null 이고 `apple-app-site-association` 이 없다. */
  iosAppId: string | null;
  /** 개발용 앱 스킴. null 이면 꺼짐(기본). */
  iosDevAppScheme: string | null;
  /** `/join` 페이지의 APK 받는 곳. */
  appDownloadUrl: string;
  /** 이 판보다 낮은 앱은 업데이트를 요구한다. null 이면 꺼짐(기본). */
  minAppVersion: { android: string | null; ios: string | null };
  /** iOS 앱을 업데이트하는 곳. null 이면 업데이트 단추가 없다. */
  iosAppDownloadUrl: string | null;
  redisUrl: string;
  /** 브라우저 직접 조작(넷째 조각). `null` 이면 꺼진다. */
  live: LiveConfig | null;
  /** 켠 로그인 방식(명세 09 §3). */
  loginMethods: LoginMethod[];
  /** 로그인 때 기기·설치 확인(명세 21 §16.27). 안 켰으면 null. */
  integrity?: IntegrityProvider | null;
  /** 자체 로그인(명세 09 §5). `password` 를 끄면 `null`. */
  password: { inviteRequired: boolean; mail: MailConfig } | null;
  /** 가입을 받는 나라. 비었으면 가리지 않는다. */
  signupCountries: string[];
  waitlistKeepDays: number;
  /** 패스키(명세 21 §16.25). `PASSKEY_ORIGINS` 가 비면 null 이고 패스키 길이 없다. */
  passkey: { rpId: string; origins: string[] } | null;
  /** 내 PC(명세 08 §17)와 화면 조작(명세 10). `PC_ENABLED=0` 이면 false(PC API 는 404). */
  pcEnabled: boolean;
  /** 이보다 낮은 PC 프로그램은 받지 않는다. 비면 다 받는다. */
  pcMinAgentVersion: string;
  /** 앱의 「의견 보내기」가 메일을 보낼 주소(명세 16 §10). 비면 그 줄이 없다. */
  feedbackEmail?: string | null;
  /** 열람·정정·삭제 요청을 받는 메일과 개인정보 처리방침 웹 주소(명세 21 §16.23). 없으면 앱이 그 줄을 숨긴다. */
  privacyEmail?: string | null;
  privacyPolicyUrl?: string | null;
  /** 관리자 계정의 id(명세 24). 없으면 `/admin` 이 열리지 않는다. */
  admins?: ReadonlySet<string>;
  /** 계정 삭제를 켰다(명세 16 §7). 되돌릴 수 없어 기본은 끈다. */
  accountDeletion?: boolean;
  /** 앱 장터의 평가 창을 띄워도 되는 서버인가(기본 꺼짐). */
  storeReview?: boolean;
  /** 첨부 한도(명세 15 §3.2). */
  attachments: AttachmentLimits;
}

export interface LiveConfig {
  publicUrl: string;
  /** live → api 내부 API 의 공유 비밀. */
  internalToken: string;
  turnUrls: string[];
  turnSecret: string;
  /** 넘겨받은 뒤 마지막 조작부터의 시간. */
  driveSeconds: number;
}

// 릴리스 서명 키(pickle-release)의 공개 지문. 다른 지문은 ASSETLINKS_EXTRA_SHA256 으로 더한다.
export const RELEASE_SHA256 = '90:69:6B:51:85:8F:DC:0D:7E:3C:E6:E0:C4:57:11:AD:B2:B5:DA:35:19:77:E9:98:73:7B:4D:20:0F:05:88:AB';

// 저장소에 둔 고정 debug 키(android/app/pickle-debug.keystore, 공개 값)의 지문. 릴리스 키가 등록되기 전 APK 가 이 키로 서명된다.
export const DEBUG_SHA256 = '92:E2:23:C8:2F:8C:7D:0C:35:D9:63:77:7C:92:FD:BD:45:3E:94:E1:65:84:49:2D:E6:17:BF:E5:71:D9:75:EC';

function required(env: NodeJS.ProcessEnv, key: string): string {
  const v = env[key];
  if (!v) throw new Error(`환경 변수 ${key} 가 비어 있다 — .env 에 채운다`);
  return v;
}

function int(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`환경 변수 ${key} 는 양의 정수여야 한다: ${raw}`);
  return n;
}

function optionalInt(env: NodeJS.ProcessEnv, key: string): number | null {
  return env[key] ? int(env, key, 0) : null;
}

/** `apksigner` 가 찍는 콜론 없는 지문도 assetlinks 의 `AA:BB:…` 꼴로 바꾼다. */
const fingerprint = (raw: string): string => {
  const hex = raw.toUpperCase();
  return /^[0-9A-F]{64}$/.test(hex) ? hex.match(/../g)!.join(':') : hex;
};

const list = (raw: string | undefined): string[] => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export { PLACEHOLDER_BASE_URL };

function loadIntegrity(env: NodeJS.ProcessEnv): IntegrityProvider | null {
  const named = env.INTEGRITY_CHECK?.trim();
  if (!named) return null;
  if (!(INTEGRITY_PROVIDERS as readonly string[]).includes(named)) throw new Error(`INTEGRITY_CHECK 는 ${INTEGRITY_PROVIDERS.join(',')} 가운데서 고른다`);
  return named as IntegrityProvider;
}

/** `oidc` 가 없는 서버는 App Link 를 쓰지 않을 수 있다. */
const DEFAULT_ANDROID_PACKAGE = 'app.pickleclone.android';

/** `LOGIN_METHODS` 를 비우면 `oidc` 다(명세 09 §3). */
function loadLoginMethods(env: NodeJS.ProcessEnv): LoginMethod[] {
  const named = list(env.LOGIN_METHODS);
  const unknown = named.filter((m) => !(LOGIN_METHODS as readonly string[]).includes(m));
  if (unknown.length > 0) throw new Error(`LOGIN_METHODS 는 ${LOGIN_METHODS.join(',')} 가운데서 고른다: ${unknown.join(', ')}`);
  return named.length > 0 ? LOGIN_METHODS.filter((m) => named.includes(m)) : ['oidc'];
}

function loadLive(env: NodeJS.ProcessEnv): LiveConfig | null {
  if (!env.LIVE_PUBLIC_URL) return null;
  const turnUrls = list(env.LIVE_TURN_URLS);
  const missing = [!env.LIVE_INTERNAL_TOKEN && 'LIVE_INTERNAL_TOKEN', turnUrls.length === 0 && 'LIVE_TURN_URLS', !env.LIVE_TURN_SECRET && 'LIVE_TURN_SECRET'].filter(Boolean);
  if (missing.length > 0) {
    console.warn(`[api] 직접 조작을 끈다 — 빠진 키: ${missing.join(', ')}`);
    return null;
  }
  return {
    publicUrl: env.LIVE_PUBLIC_URL.replace(/\/+$/, ''),
    internalToken: env.LIVE_INTERNAL_TOKEN!,
    turnUrls,
    turnSecret: env.LIVE_TURN_SECRET!,
    driveSeconds: int(env, 'TAKEOVER_DRIVE_SECONDS', TAKEOVER_DEFAULTS.driveSeconds),
  };
}

function loadIosAppId(env: NodeJS.ProcessEnv): string | null {
  const [team, bundle] = [env.IOS_TEAM_ID?.trim(), env.IOS_BUNDLE_ID?.trim()];
  if (team && bundle) return `${team}.${bundle}`;
  if (team || bundle) console.warn(`[api] apple-app-site-association 을 끈다 — 빠진 키: ${team ? 'IOS_BUNDLE_ID' : 'IOS_TEAM_ID'}`);
  return null;
}

function loadIosDevAppScheme(env: NodeJS.ProcessEnv): string | null {
  const scheme = env.IOS_DEV_APP_SCHEME?.trim();
  if (!scheme) return null;
  if (!/^[a-z][a-z0-9+.-]*-dev$/.test(scheme)) throw new Error(`환경 변수 IOS_DEV_APP_SCHEME 은 -dev 로 끝나는 앱 전용 스킴이어야 한다: ${scheme}`);
  console.warn(`[api] 경고: 개발용 앱 스킴 콜백이 켜져 있다(IOS_DEV_APP_SCHEME=${scheme}). 운영에서는 비운다.`);
  return scheme;
}

export function loadFeedbackEmail(env: NodeJS.ProcessEnv): string | null {
  const raw = env.FEEDBACK_EMAIL?.trim();
  if (!raw) return null;
  const email = parseFeedbackEmail(raw);
  if (!email) console.warn('[api] 「의견 보내기」를 끈다 — FEEDBACK_EMAIL 이 메일 주소가 아니다');
  return email;
}

function loadPrivacy(env: NodeJS.ProcessEnv): { privacyEmail: string | null; privacyPolicyUrl: string | null } {
  const email = env.PRIVACY_EMAIL?.trim();
  const url = env.PRIVACY_POLICY_URL?.trim();
  const privacyEmail = email ? parseFeedbackEmail(email) : null;
  const privacyPolicyUrl = url && URL.canParse(url) && new URL(url).protocol === 'https:' ? url : null;
  if (email && !privacyEmail) console.warn('[api] PRIVACY_EMAIL 이 메일 주소가 아니라 쓰지 않는다');
  if (url && !privacyPolicyUrl) console.warn('[api] PRIVACY_POLICY_URL 이 https 주소가 아니라 쓰지 않는다');
  return { privacyEmail, privacyPolicyUrl };
}

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `ADMIN_USERS=계정 id,…`. 꼴이 틀리거나 관리자가 들어올 로그인이 없으면 뜨지 않는다. */
function loadAdmins(env: NodeJS.ProcessEnv, methods: LoginMethod[]): Set<string> | undefined {
  // 옛 직원 설정(명세 21 §16.24). 값은 적지 않는다.
  if (env.STAFF_ACCESS_KEYS?.trim()) console.warn('[api] STAFF_ACCESS_KEYS 는 ADMIN_USERS 로 바뀌었다 — 쓰지 않는다');
  const ids = list(env.ADMIN_USERS).map((id) => id.toLowerCase());
  if (ids.length === 0) return undefined;
  if (!ids.every((id) => ACCOUNT_ID.test(id))) throw new Error('환경 변수 ADMIN_USERS 는 계정 id 를 쉼표로 적는다');
  if (!methods.includes('oidc') && !methods.includes('password')) throw new Error('ADMIN_USERS 가 있는데 외부 로그인(oidc)과 비밀번호 로그인(password)이 모두 꺼져 있다 — LOGIN_METHODS 에 하나는 켠다');
  return new Set(ids);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const extra = list(env.ASSETLINKS_EXTRA_SHA256).map(fingerprint);
  const sms = loadSmsConfig(env);
  let loginMethods = loadLoginMethods(env);
  // 문자 업체가 없는 서버는 전화번호 로그인을 보이지 않는다(명세 21 §16.27).
  if (loginMethods.includes('phone') && (!sms || !env.PHONEBOOK_KEY?.trim())) {
    console.warn('[api] 전화번호 로그인을 끈다 — SMS_PROVIDER 와 PHONEBOOK_KEY 가 필요하다');
    loginMethods = loginMethods.filter((m) => m !== 'phone');
    if (loginMethods.length === 0) loginMethods = ['oidc'];
  }
  const hasOidc = loginMethods.includes('oidc');
  const publicBaseUrl = (hasOidc ? required(env, 'PUBLIC_BASE_URL') : env.PUBLIC_BASE_URL || PLACEHOLDER_BASE_URL).replace(/\/+$/, '');
  return {
    loginMethods,
    passkey: list(env.PASSKEY_ORIGINS).length > 0 ? { rpId: env.PASSKEY_RP_ID?.trim() || new URL(required(env, 'PUBLIC_BASE_URL')).hostname, origins: list(env.PASSKEY_ORIGINS) } : null,
    waitlistKeepDays: waitlistKeepDays(env),
    signupCountries: (env.SIGNUP_COUNTRIES ?? '').split(',').map((v) => v.trim().toUpperCase()).filter((v) => /^[A-Z]{2}$/.test(v)),
    password: loginMethods.includes('password') ? { inviteRequired: env.PASSWORD_SIGNUP_INVITE !== 'off', mail: loadMailConfig(env) } : null,
    publicBaseUrl,
    oidc: hasOidc ? loadOidcProviders(env, publicBaseUrl) : [],
    sessionJwtSecret: required(env, 'SESSION_JWT_SECRET'),
    phonebookKey: env.PHONEBOOK_KEY?.trim() || null,
    sms,
    integrity: loadIntegrity(env),
    accessTokenTtlSeconds: int(env, 'ACCESS_TOKEN_TTL_SECONDS', 900),
    refreshTokenTtlSeconds: int(env, 'REFRESH_TOKEN_TTL_SECONDS', 2592000),
    refreshGraceSeconds: int(env, 'REFRESH_GRACE_SECONDS', 10),
    maxDevices: int(env, 'MAX_DEVICES', 10),
    unlockCheckDays: int(env, 'UNLOCK_CHECK_DAYS', 30),
    phoneLoginDormantDays: int(env, 'PHONE_LOGIN_DORMANT_DAYS', 90),
    chatRatePerMinute: int(env, 'CHAT_RATE_PER_MINUTE', 20),
    inviteLinkMax: int(env, 'INVITE_LINK_MAX', INVITE_LINK_MAX_DEFAULT),
    inviteLinkTtlDays: optionalInt(env, 'INVITE_LINK_TTL_DAYS'),
    exploreRefreshesPerDay: optionalInt(env, 'EXPLORE_REFRESHES_PER_DAY'),
    reportsPerDay: optionalInt(env, 'REPORTS_PER_DAY'),
    permissionAnswerRatePerMinute: int(env, 'PERMISSION_ANSWER_RATE_PER_MINUTE', 30),
    judgeHoldMs: int(env, 'JUDGE_HOLD_MS', 60_000),
    // 티켓은 브라우저에서 「앱에서 열기」를 누를 때까지 살아야 한다. 짧게 적힌 환경 값은 올린다.
    authTicketTtlSeconds: Math.max(int(env, 'AUTH_TICKET_TTL_SECONDS', 300), 300),
    authFlowTtlSeconds: int(env, 'AUTH_FLOW_TTL_SECONDS', 600),
    inviteTokenTtlSeconds: int(env, 'INVITE_TOKEN_TTL_SECONDS', 600),
    inviteCheckMaxAttempts: int(env, 'INVITE_CHECK_MAX_ATTEMPTS', 10),
    inviteCheckWindowSeconds: int(env, 'INVITE_CHECK_WINDOW_SECONDS', 600),
    assetlinksFingerprints: [...new Set([RELEASE_SHA256, DEBUG_SHA256, ...extra])],
    trustedProxies: (env.TRUSTED_PROXIES || 'loopback,uniquelocal').split(',').map((s) => s.trim()).filter(Boolean),
    // App Link(assetlinks·intent)가 가리키는 앱. 틀린 값으로 뜨면 로그인 복귀가 조용히 깨지므로 OAuth 배포에서는 꼭 받는다.
    androidPackage: hasOidc ? required(env, 'ANDROID_PACKAGE') : env.ANDROID_PACKAGE || DEFAULT_ANDROID_PACKAGE,
    iosAppId: loadIosAppId(env),
    iosDevAppScheme: loadIosDevAppScheme(env),
    appDownloadUrl: env.APP_DOWNLOAD_URL || 'https://github.com/farrar142/pickle-clone/releases/latest',
    minAppVersion: { android: env.MIN_APP_VERSION_ANDROID || null, ios: env.MIN_APP_VERSION_IOS || null },
    iosAppDownloadUrl: env.IOS_APP_DOWNLOAD_URL || null,
    redisUrl: required(env, 'REDIS_URL'),
    live: loadLive(env),
    pcEnabled: pcEnabledOf(env),
    pcMinAgentVersion: env.PC_MIN_AGENT_VERSION?.trim() ?? '',
    feedbackEmail: loadFeedbackEmail(env),
    ...loadPrivacy(env),
    admins: loadAdmins(env, loginMethods),
    accountDeletion: env.ACCOUNT_DELETION_ENABLED === '1',
    storeReview: env.STORE_REVIEW_PROMPT === '1',
    attachments: loadAttachmentLimits(env),
  };
}
