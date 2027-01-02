import type { PhoneAccessKind } from './deviceData.js';
import type { PeerShare } from './remaining.js';
import type { AppPlatform } from './auth.js';
// 메일·일정 연결의 설정·API·카드 상태(명세 06).

export const CONNECT_PROVIDERS = ['google', 'microsoft', 'naver'] as const;
export type ConnectProvider = (typeof CONNECT_PROVIDERS)[number];
/** 동의 화면으로 연결하고 메일·캘린더를 API 로 쓰는 서비스. */
export const OAUTH_PROVIDERS = ['google', 'microsoft'] as const;
export type OAuthProvider = (typeof OAUTH_PROVIDERS)[number];
export const isOAuthProvider = (p: string): p is OAuthProvider => (OAUTH_PROVIDERS as readonly string[]).includes(p);

export interface MicrosoftSettings {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  /** Microsoft Graph 의 `/v1.0` 까지. */
  graphUrl: string;
  /** `{PUBLIC_BASE_URL}/connect/microsoft/callback`. */
  redirectUri: string;
}

const GRAPH = 'https://graph.microsoft.com/';
export const MICROSOFT_MAIL_SCOPES = ['Mail.ReadWrite', 'Mail.Send'] as const;
export const MICROSOFT_CALENDAR_SCOPE = 'Calendars.ReadWrite';
/** 라벨(범주)을 만들고 지우는 데에 `MailboxSettings.ReadWrite` 가 든다. */
export const MICROSOFT_SCOPES = ['openid', 'email', 'profile', 'offline_access', ...[...MICROSOFT_MAIL_SCOPES, MICROSOFT_CALENDAR_SCOPE, 'MailboxSettings.ReadWrite'].map((s) => `${GRAPH}${s}`)];
/** 받은 scope 는 주소를 붙여 오기도, 이름만 오기도 한다. */
export const hasMicrosoftScope = (scopes: string[], name: string): boolean => scopes.some((s) => s === name || s === `${GRAPH}${name}`);

export interface GoogleSettings {
  clientId: string;
  clientSecret: string;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  gmailUrl: string;
  calendarUrl: string;
  /** 드라이브(명세 21 §16.35). `GOOGLE_DRIVE_ENABLED=1` 일 때만 있다. */
  driveUrl?: string;
  /** `{PUBLIC_BASE_URL}/connect/google/callback`. api 와 worker 가 같은 값을 써야 토큰 교환이 된다. */
  redirectUri: string;
}

/** 읽기만 하던 때의 scope. 이것으로 동의한 연결도 메일은 계속 읽는다. */
export const GOOGLE_MAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
/** 읽기·보내기·라벨·휴지통(명세 21 §7). 새 동의는 이것을 요청한다. */
export const GOOGLE_MAIL_WRITE_SCOPE = 'https://www.googleapis.com/auth/gmail.modify';
export const GOOGLE_CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events.owned';
/** 공유·구독 캘린더의 일정 읽기(명세 21 §7). 없이 동의한 연결은 기본 캘린더만 읽는다. */
export const GOOGLE_SHARED_CALENDAR_SCOPES = ['https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/calendar.events.readonly'] as const;
export const GOOGLE_SCOPES = ['openid', 'email', GOOGLE_MAIL_WRITE_SCOPE, GOOGLE_CALENDAR_SCOPE, ...GOOGLE_SHARED_CALENDAR_SCOPES] as const;
/** 드라이브의 파일 찾기·읽기·올리기·고치기(명세 21 §16.35). 드라이브를 켠 배포만 요청하고, 거절해도 연결은 된다. */
export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
export const googleScopes = (google: Pick<GoogleSettings, 'driveUrl'>): string[] => [...GOOGLE_SCOPES, ...(google.driveUrl ? [GOOGLE_DRIVE_SCOPE] : [])];

const NAVER_IMAP_DEFAULT_HOST = 'imap.naver.com';
const NAVER_SMTP_DEFAULT_HOST = 'smtp.naver.com';
/** 노드는 네이버의 주소로만 붙는다. 다른 주소(개발용 가짜)면 노드를 거치지 않는다. */
export const realNaver = (naverImap: { host: string }): boolean => naverImap.host === NAVER_IMAP_DEFAULT_HOST;
/** 네이버 연결 정보 기록의 `sites`. 앱이 `bind` 를 서명할 때도 이 값이다. */
export const NAVER_SITE = 'naver.com';

/** 연결한 계정을 읽는 건수 상한. */
export interface ReadLimits {
  /** 첫 읽기의 받은 메일·보낸 메일·일정. */
  inbox: number;
  sent: number;
  events: number;
  /** 밀린 읽기 한 번의 메일. */
  catchup: number;
  /** 읽기 한 번에 모델을 부르는 수. 위를 늘려도 이것을 넘는 몫은 읽지 않는다. */
  firstCalls: number;
  catchupCalls: number;
  /** 물어서 찾아볼 때의 메일·일정. */
  lookUpMails: number;
  lookUpEvents: number;
}

export function loadReadLimits(env: Record<string, string | undefined>): ReadLimits {
  const count = (key: string, fallback: number): number => {
    const n = Number(env[key]?.trim() || fallback);
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };
  return {
    inbox: count('CONNECT_READ_INBOX', 2000),
    sent: count('CONNECT_READ_SENT', 500),
    events: count('CONNECT_READ_EVENTS', 2000),
    catchup: count('CONNECT_READ_CATCHUP', 500),
    firstCalls: count('CONNECT_READ_CALLS', 400),
    catchupCalls: count('CONNECT_READ_CATCHUP_CALLS', 60),
    lookUpMails: count('CONNECT_LOOKUP_MAILS', 30),
    lookUpEvents: count('CONNECT_LOOKUP_EVENTS', 200),
  };
}

export interface ConnectSettings {
  read: ReadLimits;
  /** 휴대폰의 답을 기다리는 시간. 시험만 바꾼다. */
  deviceWaitMs?: number;
  /** `CONNECTIONS_ENABLED=1` 이고 비밀 보관(`VAULT_GATE_URL`)이 있다. 꺼져 있으면 아무 서비스도 연결할 수 없다. */
  enabled: boolean;
  /** `GOOGLE_CLIENT_ID` 가 없으면 null. */
  google: GoogleSettings | null;
  /** `MICROSOFT_CLIENT_ID` 가 없으면 없다. */
  microsoft?: MicrosoftSettings | null;
  /** `plain` 은 가짜 IMAP 전용: `DEV_IMAP_ALLOW=1` 이고 네이버 주소가 아닐 때만 TLS 없이 붙는다. */
  naverImap: { host: string; port: number; plain: boolean };
  /** 처음부터 TLS(465). `plain` 은 가짜 SMTP 전용이고 조건은 IMAP 과 같다. */
  naverSmtp: { host: string; port: number; plain: boolean };
  /** 「피클에게 설정 맡기기」(명세 21 §10). `NAVER_SETUP_ENABLED=1` 일 때만 있다. */
  naverSetup?: { mailSettingsUrl: string; securityUrl: string };
  /** 읽는 모델이 될 수 있는 공급자(명세 06 §7). */
  personalDataProviders: string[];
}

export function loadConnectSettings(env: Record<string, string | undefined>): ConnectSettings {
  const get = (key: string, fallback = ''): string => env[key]?.trim() || fallback;
  const enabled = get('CONNECTIONS_ENABLED') === '1' && get('VAULT_GATE_URL') !== '';
  const clientId = get('GOOGLE_CLIENT_ID');
  const port = Number(get('NAVER_IMAP_PORT', '993'));
  const host = get('NAVER_IMAP_HOST', NAVER_IMAP_DEFAULT_HOST);
  const smtpPort = Number(get('NAVER_SMTP_PORT', '465'));
  const smtpHost = get('NAVER_SMTP_HOST', NAVER_SMTP_DEFAULT_HOST);
  return {
    read: loadReadLimits(env),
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
          ...(get('GOOGLE_DRIVE_ENABLED') === '1' ? { driveUrl: get('DRIVE_API_URL', 'https://www.googleapis.com') } : {}),
          redirectUri: `${get('PUBLIC_BASE_URL').replace(/\/+$/, '')}/connect/google/callback`,
        }
      : null,
    microsoft: get('MICROSOFT_CLIENT_ID')
      ? {
          clientId: get('MICROSOFT_CLIENT_ID'),
          clientSecret: get('MICROSOFT_CLIENT_SECRET'),
          authUrl: get('MICROSOFT_AUTH_URL', 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'),
          tokenUrl: get('MICROSOFT_TOKEN_URL', 'https://login.microsoftonline.com/common/oauth2/v2.0/token'),
          graphUrl: get('GRAPH_API_URL', 'https://graph.microsoft.com/v1.0').replace(/\/+$/, ''),
          redirectUri: `${get('PUBLIC_BASE_URL').replace(/\/+$/, '')}/connect/microsoft/callback`,
        }
      : null,
    naverImap: {
      host,
      port: Number.isInteger(port) && port > 0 ? port : 993,
      plain: get('DEV_IMAP_ALLOW') === '1' && host !== NAVER_IMAP_DEFAULT_HOST,
    },
    naverSmtp: {
      host: smtpHost,
      port: Number.isInteger(smtpPort) && smtpPort > 0 ? smtpPort : 465,
      plain: get('DEV_IMAP_ALLOW') === '1' && smtpHost !== NAVER_SMTP_DEFAULT_HOST,
    },
    ...(get('NAVER_SETUP_ENABLED') === '1'
      ? {
          naverSetup: {
            mailSettingsUrl: get('NAVER_SETUP_MAIL_URL', 'https://mail.naver.com/v2/settings/smtp/imap'),
            securityUrl: get('NAVER_SETUP_SECURITY_URL', 'https://nid.naver.com/user2/help/myInfoV2?lang=ko_KR'),
          },
        }
      : {}),
    personalDataProviders: [
      ...get('PERSONAL_DATA_PROVIDERS', 'local').split(',').map((s) => s.trim()).filter(Boolean),
      // 가짜 모델 서버(개발·스테이징)를 쓰면 기본 공급자에게 간 것이 밖으로 나가지 않는다.
      ...(get('DEV_LLM_ALLOW') === '1' && get('ANTHROPIC_BASE_URL').startsWith('http://') ? ['anthropic'] : []),
    ],
  };
}

/** 지금 연결할 수 있는 서비스. */
export function availableProviders(s: ConnectSettings): ConnectProvider[] {
  if (!s.enabled) return [];
  return [...(s.google ? (['google'] as const) : []), ...(s.microsoft ? (['microsoft'] as const) : []), 'naver'];
}

export type ConnectionStatus = 'connected' | 'reconnect' | 'disconnecting';

export interface WireConnection {
  id: string;
  provider: ConnectProvider;
  accountEmail: string;
  mailOn: boolean;
  calendarOn: boolean;
  driveOn: boolean;
  status: ConnectionStatus;
  /** 동의 때 허락받은 쪽. */
  /** `drive` 는 드라이브를 켠 서버의 구글 연결에만 있다. */
  granted: { mail: boolean; calendar: boolean; mailWrite?: boolean; drive?: boolean };
  /** 첫 읽기 진행. 없으면 null. */
  sync: { status: string; done: number; total: number } | null;
  peerShare?: PeerShare;
  actions?: ActionModes;
}

/** 그 사용자의 메일·일정 원문을 읽는 모델. 「연결 전 안내」가 이 값으로 어디로 보내는지 말한다. */
export type ReaderModel = 'stub' | 'local' | 'gemini' | 'anthropic' | 'bridge';

/** `GET /v1/connections`. 연결 기능이 꺼져 있으면 둘 다 빈 배열이다. */
export interface ConnectionsResponse {
  available: ConnectProvider[];
  connections: WireConnection[];
  reader?: ReaderModel;
  /** 네이버 비밀번호를 보안 서버가 드는 서버다. 앱은 `app_password` 기록을 만든다. */
  naverNode?: boolean;
  /** 네이버 메일 설정을 맡길 수 있다. `taskId` 는 지금 도는 설정 작업(그만두기에 쓴다). */
  naverSetup?: { taskId: string | null };
  /** 휴대폰 캘린더의 동작별 설정. */
  phoneActions?: ActionModes;
}

/** 연결(과 휴대폰 캘린더)의 동작별 「허용」「먼저 묻기」(명세 21 §7). 저장에 없는 열쇠는 처음 값이다. */
export const ACTION_DEFAULTS = { eventAdd: 'allow', eventChange: 'allow', eventDelete: 'allow', inviteReply: 'ask', mailOrganize: 'allow', mailTrash: 'ask', driveUpload: 'ask', driveEdit: 'ask' } as const satisfies Record<string, ActionMode>;
export type ActionMode = 'allow' | 'ask';
export type ActionKey = keyof typeof ACTION_DEFAULTS;
export type ActionModes = Record<ActionKey, ActionMode>;
export const actionModes = (saved: unknown): ActionModes =>
  Object.fromEntries(Object.entries(ACTION_DEFAULTS).map(([k, d]) => [k, (saved as Partial<ActionModes> | null)?.[k as ActionKey] ?? d])) as ActionModes;
/** PATCH 의 `actions`: 아는 열쇠와 값만. 아니면 null. */
export function parseActionModes(v: unknown): Partial<ActionModes> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const entries = Object.entries(v);
  return entries.length > 0 && entries.every(([k, m]) => k in ACTION_DEFAULTS && (m === 'allow' || m === 'ask')) ? (v as Partial<ActionModes>) : null;
}

export type PendingActionState = 'open' | 'approved' | 'done' | 'failed' | 'dismissed' | 'expired';

/** 연결 카드가 여는 곳: 서버의 연결이거나 그 휴대폰의 캘린더. */
export type ConnectTarget = ConnectProvider | 'device-calendar' | 'phonebook' | `phone:${PhoneAccessKind}`;

/** `connect-card@1` 의 상태. */
export interface ConnectCardState {
  actionId: string;
  version: number;
  provider: ConnectTarget | null;
  title: string;
  body: string;
  /** 연결하면 무엇을 읽는지 한 줄. */
  scopeText?: string | null;
  buttonLabel: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `mcp-add-card@1` 의 상태(명세 19 §4). 연결은 `serverId` 가 있다. */
export interface McpAddCardState {
  actionId: string;
  version: number;
  name: string;
  /** 쿼리까지 그대로 보인다. */
  url: string;
  host: string;
  serverId: string | null;
  /** 이미 연결돼 정상인 주소다. 화면의 단추는 「다시 연결」이다. */
  connected?: boolean;
  /** 키를 넣는 칸과 저장한 비밀 정보 고르기를 연 채로 보인다(명세 23 §5). */
  key?: boolean;
  /** 고른 채로 보일 저장한 비밀 정보(명세 23 §5). */
  secretId?: string;
  /** 찾은 주소의 출처: 레지스트리 또는 페이지 호스트(명세 23 §3). */
  source?: string;
  /** 이 카드를 낸 연결 작업(명세 23 §6). */
  taskId?: string;
  /** 서버 브라우저로 마치지 못해 휴대폰에서 로그인한다. 단추는 「휴대폰에서 로그인」이다. */
  phone?: boolean;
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
  /** `source` 아래 묶어 보이는 바깥에서 온 글(일정 제목). */
  quote?: string | null;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
  /** 카드 없이 한 일의 「되돌리기」 카드다. 「넣지 않기」 단추를 두지 않는다. */
  undo?: boolean;
}

/** `change_mail` 이 하는 일. */
export const MAIL_ACTIONS = ['archive', 'unarchive', 'label_add', 'label_remove', 'label_create', 'read', 'unread', 'star', 'unstar', 'important', 'unimportant', 'trash', 'untrash'] as const;
export type MailAction = (typeof MAIL_ACTIONS)[number];

/** `mail-change-card@1` 의 상태. 앱이 이 값으로 직접 그린다. */
export interface MailChangeCardState {
  actionId: string;
  version: number;
  title: string;
  /** 대상 메일. `key` 는 빼고 누를 때 싣는 값이다. */
  items: Array<{ key: string; from: string; subject: string; when: string }>;
  /** 줄을 빼고 누를 수 있다. */
  removable: boolean;
  label: string | null;
  account: string | null;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
  /** 카드 없이 한 일의 「되돌리기」 카드다. 「하지 않기」 단추를 두지 않는다. */
  undo?: boolean;
}

/** `mail-send-card@1` 의 상태. 앱이 이 값으로 직접 그린다. */
export interface MailSendCardState {
  actionId: string;
  version: number;
  title: string;
  /** 보내는 계정. */
  account: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** 본문. 이름이 `body` 면 화면 언어로 옮기는 글이 된다. */
  content: string;
  attachments: Array<{ name: string; size: number }>;
  /** 회신 주소가 보낸이와 다를 때의 한 줄. */
  notice: string | null;
  /** 이름에 맞는 주소가 여럿인 칸. 하나를 골라야 보낸다. */
  choice: { field: 'to' | 'cc' | 'bcc'; options: string[] } | null;
  approveLabel: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `suggestion-card@1` 의 상태. */
export interface SuggestionCardState {
  actionId: string;
  version: number;
  approveLabel: string;
  canDismiss: boolean;
  status: PendingActionState;
  statusText: string | null;
}

export const SUGGESTION_CARD_REF = 'suggestion-card@1';

/** `offer-card@1` 의 상태. 끝난 카드에는 `requestId`(= `actionId`)가 더해진다. */
export interface OfferCardState {
  actionId: string;
  version: number;
  text: string;
  status: PendingActionState;
  statusText: string | null;
}

/** `briefing-card@1` 의 상태. */
export interface BriefingCardState {
  runId: string;
  title: string;
  /** `external` 이면 줄이 바깥에서 온 글이다. */
  sections: Array<{ title: string; lines: string[]; external?: boolean }>;
  note: string | null;
}

/** `POST /v1/connections/google/start`. 「다시 연결」이면 연결 id 나 그 연결 카드의 actionId 를 싣는다. */
export interface GoogleStartRequest {
  appChallenge: string;
  connectionId?: string;
  actionId?: string;
  platform?: AppPlatform;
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

/**
 * `POST /v1/connections/naver` → 202. 결과는 `connection.updated`·`connection.failed`.
 * `record` 는 애플리케이션 비밀번호를 봉한 `vault_secret` 기록(이름 `CONN_{8자}`, sites `[NAVER_SITE]`),
 * `bind` 는 `(userId, [record.id], [NAVER_SITE], false)` 의 항목 서명이다.
 */
export interface NaverConnectRequest {
  /** 네이버 아이디나 `…@naver.com`. */
  email: string;
  record: object;
  bind: string;
  /** 「다시 연결」이면 연결 id 나 그 연결 카드의 actionId. */
  connectionId?: string;
  actionId?: string;
  /** 설정 맡기기로 받은 비밀번호를 보낼 때 그 작업 id. 받았다고 보고 잠긴 글을 지운다. */
  setupTaskId?: string;
}

/** 네이버 연결 흐름 행(`connect_flows`)의 표시(`app_challenge`)와 담는 것(`code`). 동의 화면이 없어 api 가 worker 에 넘기는 데만 쓴다. */
export const NAVER_FLOW = 'naver';
export interface NaverFlowPayload {
  email: string;
  record: object;
  bind: string;
  /** 설정 맡기기로 만든 비밀번호. 실패하면 네이버에 남은 것을 지우라고 알린다. */
  setup?: true;
}

/** 설정 맡기기 작업의 넘겨받은 호출 이름(`tasks.handoff`). 모델의 도구가 아니다. */
export const NAVER_SETUP = 'naver_setup';

/** 잠긴 앱 비밀번호를 서버에 두는 시간. */
export const NAVER_SETUP_TTL_SECONDS = 600;
/** HPKE 의 `info`. 덧붙이는 값(AAD)은 `userId\ntaskId` 다. */
export const NAVER_SETUP_SEAL_INFO = 'pickle.naver.setup.v1';

/** `publicKey` 는 그 작업이 비밀번호를 잠그는 키다. 다른 값이면 앞서 부탁한 휴대폰이 받는다. */
export interface NaverSetupResponse {
  taskId: string;
  publicKey: string;
}

/** `GET /v1/connections/naver/setup/{taskId}`. `email` 은 화면에서 못 읽었으면 null 이고 휴대폰에서 적는다. */
export interface NaverSetupSealed {
  email: string | null;
  enc: string;
  ct: string;
  connectionId: string | null;
}

/** 입력한 아이디나 주소를 `…@naver.com` 으로. 네이버 주소가 아니면 null. */
export function naverEmail(input: string): string | null {
  const [id, domain = 'naver.com', ...rest] = input.trim().toLowerCase().split('@');
  return rest.length === 0 && domain === 'naver.com' && /^[a-z0-9][a-z0-9._-]{0,49}$/.test(id!) ? `${id}@${domain}` : null;
}

export interface ConnectionPatchRequest {
  mailOn?: boolean;
  calendarOn?: boolean;
  driveOn?: boolean;
}

/** `auth` 는 네이버 로그인 실패(2단계 인증·IMAP 사용·비밀번호 확인). */
export type ConnectionFailedReason = 'no_scope' | 'in_use' | 'wrong_account' | 'access_off' | 'auth' | 'failed';

/** 메일·일정의 몫. */
export interface ReadScopes {
  mail: boolean;
  calendar: boolean;
}

/**
 * 첫 읽기를 끝낸 몫(`connections.cursors.read`). 그 칸이 없는 옛 행은 메일은 새 메일 위치가 있으면,
 * 일정은 첫 읽기를 끝내 위치 칸이 생겼고 그때 허락(`granted`)이 있었으면 읽은 것으로 본다.
 */
export function readScopes(cursors: unknown, granted: unknown): ReadScopes {
  const c = (cursors ?? {}) as { mail?: unknown; read?: ReadScopes };
  return c.read ?? { mail: typeof c.mail === 'string', calendar: 'mail' in c && (granted as Partial<ReadScopes> | null)?.calendar === true };
}

/** 켜져 있는데 첫 읽기를 한 적이 없는 몫. */
export function unreadScopes(row: { cursors: unknown; granted: unknown; mailOn: boolean; calendarOn: boolean }): ReadScopes {
  const read = readScopes(row.cursors, row.granted);
  return { mail: row.mailOn && !read.mail, calendar: row.calendarOn && !read.calendar };
}
