// 메일·일정 연결의 설정·API·카드 상태(명세 06).

export const CONNECT_PROVIDERS = ['google', 'naver'] as const;
export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  gmailUrl: string;
  calendarUrl: string;
  /** `{PUBLIC_BASE_URL}/connect/google/callback`. api 와 worker 가 같은 값을 써야 토큰 교환이 된다. */
  redirectUri: string;
}

export const GOOGLE_MAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
export const GOOGLE_SCOPES = ['openid', 'email', GOOGLE_MAIL_SCOPE, GOOGLE_CALENDAR_SCOPE] as const;

export interface ConnectSettings {
  /** `CONNECTIONS_ENABLED=1` 이고 비밀 보관(`VAULT_GATE_URL`)이 있다. 꺼져 있으면 아무 서비스도 연결할 수 없다. */
  enabled: boolean;
  /** `GOOGLE_CLIENT_ID` 가 없으면 null. */
  google: GoogleSettings | null;
  naverImap: { host: string; port: number };
  /** 읽는 모델이 될 수 있는 공급자(명세 06 §7). */
  personalDataProviders: string[];
}

export function loadConnectSettings(env: Record<string, string | undefined>): ConnectSettings {
  const get = (key: string, fallback = ''): string => env[key]?.trim() || fallback;
  const enabled = get('CONNECTIONS_ENABLED') === '1' && get('VAULT_GATE_URL') !== '';
  const clientId = get('GOOGLE_CLIENT_ID');
  const port = Number(get('NAVER_IMAP_PORT', '993'));
  return {
    enabled,
    google: clientId
      ? {
          clientId,
          clientSecret: get('GOOGLE_CLIENT_SECRET'),
          authUrl: get('GOOGLE_AUTH_URL', 'https://accounts.google.com/o/oauth2/v2/auth'),
          tokenUrl: get('GOOGLE_TOKEN_URL', 'https://oauth2.googleapis.com/token'),
          revokeUrl: get('GOOGLE_REVOKE_URL', 'https://oauth2.googleapis.com/revoke'),
          gmailUrl: get('GMAIL_API_URL', 'https://gmail.googleapis.com'),
          calendarUrl: get('CALENDAR_API_URL', 'https://www.googleapis.com/calendar/v3'),
          redirectUri: `${get('PUBLIC_BASE_URL').replace(/\/+$/, '')}/connect/google/callback`,
        }
      : null,
    naverImap: { host: get('NAVER_IMAP_HOST', 'imap.naver.com'), port: Number.isInteger(port) && port > 0 ? port : 993 },
    personalDataProviders: get('PERSONAL_DATA_PROVIDERS', 'local').split(',').map((s) => s.trim()).filter(Boolean),
  };
}

/** 지금 연결할 수 있는 서비스. 연결하는 길이 생긴 서비스만 넣는다(네이버는 IMAP 연결이 들어올 때). */
export function availableProviders(s: ConnectSettings): ConnectProvider[] {
  if (!s.enabled) return [];
  return s.google ? ['google'] : [];
}

export type ConnectionStatus = 'connected' | 'reconnect' | 'disconnecting';

export interface WireConnection {
  id: string;
  provider: ConnectProvider;
  accountEmail: string;
  mailOn: boolean;
  calendarOn: boolean;
  status: ConnectionStatus;
  /** 첫 읽기 진행. 없으면 null. */
  sync: { status: string; done: number; total: number } | null;
}

/** `GET /v1/connections`. 연결 기능이 꺼져 있으면 둘 다 빈 배열이다. */
export interface ConnectionsResponse {
  available: ConnectProvider[];
  connections: WireConnection[];
}

export type PendingActionKind = 'connect' | 'calendar_add';
export type PendingActionState = 'open' | 'approved' | 'done' | 'failed' | 'dismissed' | 'expired';

/** `connect-card@1` 의 상태. */
export interface ConnectCardState {
  actionId: string;
  version: number;
  provider: ConnectProvider | null;
  title: string;
  body: string;
  buttonLabel: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `calendar-add-card@1` 의 상태. */
export interface CalendarAddCardState {
  actionId: string;
  version: number;
  title: string;
  rows: Array<{ label: string; value: string }>;
  /** 「메일에서 가져온 내용 · 보낸이」. 사용자의 말에서 온 것이면 null. */
  source: string | null;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `briefing-card@1` 의 상태. */
export interface BriefingCardState {
  runId: string;
  title: string;
  sections: Array<{ title: string; lines: string[] }>;
  note: string | null;
}

/** `POST /v1/connections/google/start`. 「다시 연결」이면 연결 id 나 그 연결 카드의 actionId 를 싣는다. */
export interface GoogleStartRequest {
  appChallenge: string;
  connectionId?: string;
  actionId?: string;
}

/** 앱이 Custom Tab 으로 여는 동의 주소. 끝나면 `{PUBLIC_BASE_URL}/app/connect?t=…`(실패면 `?error=…`)로 온다. */
export interface GoogleStartResponse {
  url: string;
}

/** `POST /v1/connections/google/complete` → 202. 결과는 `connection.updated`·`connection.failed`. */
export interface GoogleCompleteRequest {
  ticket: string;
  appVerifier: string;
}

export interface ConnectionPatchRequest {
  mailOn?: boolean;
  calendarOn?: boolean;
}

export type ConnectionFailedReason = 'no_scope' | 'in_use' | 'wrong_account' | 'access_off' | 'failed';
