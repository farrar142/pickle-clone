import { loadMailConfig, type MailConfig } from './mail/config.js';
import { LOGIN_METHODS, TAKEOVER_DEFAULTS, type LoginMethod } from '@pickle/protocol';
import { parseFirebaseClients, type FirebaseClient } from './firebaseApp.js';

export interface Config {
  publicBaseUrl: string;
  authIssuer: string;
  authClientId: string;
  authClientSecret: string;
  authRedirectUri: string;
  sessionJwtSecret: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  /** 직전 갱신 토큰을 한 번 더 받아 주는 시간(동시 갱신 대비). */
  refreshGraceSeconds: number;
  /** 사용자당 1분에 보낼 수 있는 `message.send` 수. */
  chatRatePerMinute: number;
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
  /** `self` 앱이 실행 중에 받는 Firebase 값. 서버가 FCM 으로 보낼 수 있을 때만 채운다. */
  firebaseClients: FirebaseClient[];
  /** `/join` 페이지의 APK 받는 곳. */
  appDownloadUrl: string;
  redisUrl: string;
  /** 브라우저 직접 조작(넷째 조각). `null` 이면 꺼진다. */
  live: LiveConfig | null;
  /** 켠 로그인 방식(명세 09 §3). */
  loginMethods: LoginMethod[];
  /** 자체 로그인(명세 09 §5). `password` 를 끄면 `null`. */
  password: { inviteRequired: boolean; mail: MailConfig } | null;
  /** 접속 코드 로그인(명세 08 §16). `code` 를 끄면 `null`. */
  selfLogin: { accessCode: string } | null;
  /** 내 PC(명세 08 §17)를 쓰는 사용자 id. `*` 는 모두, 비면 꺼짐(PC API 는 404). */
  pcUserIds: string[];
  /** 이보다 낮은 PC 프로그램은 받지 않는다. 비면 다 받는다. */
  pcMinAgentVersion: string;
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

const list = (raw: string | undefined): string[] => (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const OAUTH_KEYS = ['PICKLE_AUTH_ISSUER', 'PICKLE_AUTH_CLIENT_ID', 'PICKLE_AUTH_CLIENT_SECRET', 'PICKLE_AUTH_REDIRECT_URI'];
/** 셀프 로그인에는 브라우저 주소가 없다. 링크를 만드는 코드가 빈 값을 받지 않게 두는 자리값. */
export const SELF_PUBLIC_BASE_URL = 'https://self.invalid';

/** 셀프 서버는 App Link 를 쓰지 않는다. */
const SELF_ANDROID_PACKAGE = 'app.pickleclone.android';

/** 접속 코드는 빈칸·줄표·대소문자를 가리지 않는다. */
export const normalizeAccessCode = (raw: string): string => raw.replace(/[\s-]/g, '').toUpperCase();

/**
 * `LOGIN_METHODS` 를 비우면 `SELF_LOGIN=1` 인 서버는 `code`, 아니면 `oidc` 다(명세 09 §3). `SELF_LOGIN` 만 둔 서버에
 * OAuth 설정이 하나라도 있으면 시작하지 않는다 — 운영·스테이징에서 잘못 켜면 누구든 접속 코드로 들어오는 길이 생긴다.
 * `code` 를 다른 방식과 함께 켜려면 `LOGIN_METHODS` 에 직접 적는다.
 */
function loadLoginMethods(env: NodeJS.ProcessEnv): LoginMethod[] {
  const named = list(env.LOGIN_METHODS);
  const unknown = named.filter((m) => !(LOGIN_METHODS as readonly string[]).includes(m));
  if (unknown.length > 0) throw new Error(`LOGIN_METHODS 는 ${LOGIN_METHODS.join(',')} 가운데서 고른다: ${unknown.join(', ')}`);
  if (named.length > 0) return LOGIN_METHODS.filter((m) => named.includes(m));
  if (env.SELF_LOGIN !== '1') return ['oidc'];
  const oauth = OAUTH_KEYS.filter((k) => env[k]);
  if (oauth.length > 0) throw new Error(`SELF_LOGIN 은 OAuth 설정과 함께 켤 수 없다: ${oauth.join(', ')}`);
  return ['code'];
}

function loadSelfLogin(env: NodeJS.ProcessEnv): NonNullable<Config['selfLogin']> {
  const accessCode = normalizeAccessCode(required(env, 'SELF_ACCESS_CODE'));
  if (accessCode.length < 16) throw new Error('SELF_ACCESS_CODE 는 16자 이상이어야 한다');
  return { accessCode };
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

export const isPcUser = (config: Config, userId: string): boolean => config.pcUserIds.includes('*') || config.pcUserIds.includes(userId);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const extra = (env.ASSETLINKS_EXTRA_SHA256 ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  const loginMethods = loadLoginMethods(env);
  const hasOidc = loginMethods.includes('oidc');
  const oauth = (key: string) => (hasOidc ? required(env, key) : '');
  // `oidc` 가 없으면 주소는 필수가 아니다. 방식을 적지 않은 셀프 서버는 전처럼 자리값만 쓴다.
  const optionalBaseUrl = env.LOGIN_METHODS ? env.PUBLIC_BASE_URL : undefined;
  return {
    loginMethods,
    password: loginMethods.includes('password') ? { inviteRequired: env.PASSWORD_SIGNUP_INVITE !== 'off', mail: loadMailConfig(env) } : null,
    selfLogin: loginMethods.includes('code') ? loadSelfLogin(env) : null,
    publicBaseUrl: (hasOidc ? required(env, 'PUBLIC_BASE_URL') : optionalBaseUrl || SELF_PUBLIC_BASE_URL).replace(/\/+$/, ''),
    authIssuer: oauth('PICKLE_AUTH_ISSUER').replace(/\/+$/, ''),
    authClientId: oauth('PICKLE_AUTH_CLIENT_ID'),
    authClientSecret: oauth('PICKLE_AUTH_CLIENT_SECRET'),
    authRedirectUri: oauth('PICKLE_AUTH_REDIRECT_URI'),
    sessionJwtSecret: required(env, 'SESSION_JWT_SECRET'),
    accessTokenTtlSeconds: int(env, 'ACCESS_TOKEN_TTL_SECONDS', 900),
    refreshTokenTtlSeconds: int(env, 'REFRESH_TOKEN_TTL_SECONDS', 2592000),
    refreshGraceSeconds: int(env, 'REFRESH_GRACE_SECONDS', 10),
    chatRatePerMinute: int(env, 'CHAT_RATE_PER_MINUTE', 20),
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
    androidPackage: hasOidc ? required(env, 'ANDROID_PACKAGE') : env.ANDROID_PACKAGE || SELF_ANDROID_PACKAGE,
    firebaseClients: env.FCM_SERVICE_ACCOUNT_JSON?.trim() ? parseFirebaseClients(env.FIREBASE_APP_CONFIG_JSON) : [],
    appDownloadUrl: env.APP_DOWNLOAD_URL || 'https://github.com/farrar142/pickle-clone/releases/latest',
    redisUrl: required(env, 'REDIS_URL'),
    live: loadLive(env),
    pcUserIds: list(env.PC_USER_IDS),
    pcMinAgentVersion: env.PC_MIN_AGENT_VERSION?.trim() ?? '',
  };
}
