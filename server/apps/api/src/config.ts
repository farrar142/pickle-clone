import { TAKEOVER_DEFAULTS } from '@pickle/protocol';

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
  /** `/join` 페이지의 APK 받는 곳. */
  appDownloadUrl: string;
  redisUrl: string;
  /** 브라우저 직접 조작(넷째 조각). `null` 이면 꺼진다. */
  live: LiveConfig | null;
  /** 셀프 서버의 접속 코드 로그인(명세 08 §16). `null` 이면 꺼지고 OAuth 로그인을 쓴다. */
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
 * `SELF_LOGIN` 은 정확히 `1` 일 때만 켜진다. OAuth 설정이 하나라도 있으면 시작하지 않는다 —
 * OAuth 를 쓰는 배포(운영·스테이징)에서 잘못 켜면 누구든 접속 코드로 들어오는 길이 생긴다.
 */
function loadSelfLogin(env: NodeJS.ProcessEnv): Config['selfLogin'] {
  if (env.SELF_LOGIN !== '1') return null;
  const oauth = OAUTH_KEYS.filter((k) => env[k]);
  if (oauth.length > 0) throw new Error(`SELF_LOGIN 은 OAuth 설정과 함께 켤 수 없다: ${oauth.join(', ')}`);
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
  const selfLogin = loadSelfLogin(env);
  const oauth = (key: string) => (selfLogin ? '' : required(env, key));
  return {
    selfLogin,
    publicBaseUrl: selfLogin ? SELF_PUBLIC_BASE_URL : required(env, 'PUBLIC_BASE_URL').replace(/\/+$/, ''),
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
    androidPackage: selfLogin ? env.ANDROID_PACKAGE || SELF_ANDROID_PACKAGE : required(env, 'ANDROID_PACKAGE'),
    appDownloadUrl: env.APP_DOWNLOAD_URL || 'https://github.com/farrar142/pickle-clone/releases/latest',
    redisUrl: required(env, 'REDIS_URL'),
    live: loadLive(env),
    pcUserIds: list(env.PC_USER_IDS),
    pcMinAgentVersion: env.PC_MIN_AGENT_VERSION?.trim() ?? '',
  };
}
