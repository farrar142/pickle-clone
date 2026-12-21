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
  authTicketTtlSeconds: number;
  /** 로그인 중개 진행 값(state 등)의 수명. */
  authFlowTtlSeconds: number;
  inviteTokenTtlSeconds: number;
  inviteCheckMaxAttempts: number;
  inviteCheckWindowSeconds: number;
  /** assetlinks.json 에 넣을 앱 서명 인증서 SHA-256 지문들(릴리스 + 선택으로 디버그). */
  assetlinksFingerprints: string[];
  androidPackage: string;
  redisUrl: string;
}

// 릴리스 서명 키(pickle-release)의 공개 지문. 디버그 빌드는 ASSETLINKS_EXTRA_SHA256 으로 더한다.
export const RELEASE_SHA256 = '90:69:6B:51:85:8F:DC:0D:7E:3C:E6:E0:C4:57:11:AD:B2:B5:DA:35:19:77:E9:98:73:7B:4D:20:0F:05:88:AB';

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

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const extra = (env.ASSETLINKS_EXTRA_SHA256 ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  return {
    publicBaseUrl: required(env, 'PUBLIC_BASE_URL').replace(/\/+$/, ''),
    authIssuer: required(env, 'PICKLE_AUTH_ISSUER').replace(/\/+$/, ''),
    authClientId: required(env, 'PICKLE_AUTH_CLIENT_ID'),
    authClientSecret: required(env, 'PICKLE_AUTH_CLIENT_SECRET'),
    authRedirectUri: required(env, 'PICKLE_AUTH_REDIRECT_URI'),
    sessionJwtSecret: required(env, 'SESSION_JWT_SECRET'),
    accessTokenTtlSeconds: int(env, 'ACCESS_TOKEN_TTL_SECONDS', 900),
    refreshTokenTtlSeconds: int(env, 'REFRESH_TOKEN_TTL_SECONDS', 2592000),
    refreshGraceSeconds: int(env, 'REFRESH_GRACE_SECONDS', 10),
    authTicketTtlSeconds: int(env, 'AUTH_TICKET_TTL_SECONDS', 60),
    authFlowTtlSeconds: int(env, 'AUTH_FLOW_TTL_SECONDS', 600),
    inviteTokenTtlSeconds: int(env, 'INVITE_TOKEN_TTL_SECONDS', 600),
    inviteCheckMaxAttempts: int(env, 'INVITE_CHECK_MAX_ATTEMPTS', 10),
    inviteCheckWindowSeconds: int(env, 'INVITE_CHECK_WINDOW_SECONDS', 600),
    assetlinksFingerprints: [RELEASE_SHA256, ...extra],
    androidPackage: env.ANDROID_PACKAGE || 'kr.co.sandcorp.pickle',
    redisUrl: required(env, 'REDIS_URL'),
  };
}
