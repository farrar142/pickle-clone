// 브라우저 직접 조작의 경계(넷째 조각 명세 `docs/spec/04-live-view.md`). api·worker·live·앱이 같은 이름과 꼴을 쓴다.
// 원격 화면 서버(neko)의 말·SDP 는 여기 두지 않는다. 그것은 구현(`LiveStream`·live 의 신호 중계) 안쪽이다.

// ── §11 env 키 ──
export const LIVE_ENV = {
  publicUrl: 'LIVE_PUBLIC_URL',
  internalToken: 'LIVE_INTERNAL_TOKEN',
  apiUrl: 'LIVE_API_URL',
  redisUrl: 'LIVE_REDIS_URL',
  turnUrls: 'LIVE_TURN_URLS',
  turnSecret: 'LIVE_TURN_SECRET',
  holdSeconds: 'TAKEOVER_HOLD_SECONDS',
  driveSeconds: 'TAKEOVER_DRIVE_SECONDS',
  cpus: 'TAKEOVER_CPUS',
  liveContainer: 'LAUNCHER_LIVE_CONTAINER',
} as const;

/** 넘겨받기 시간을 정하지 않았을 때의 값. 컨테이너의 남은 나이(`capAt`)가 먼저 온다. */
export const TAKEOVER_UNLIMITED_SECONDS = 86_400;

export const TAKEOVER_DEFAULTS = { holdSeconds: TAKEOVER_UNLIMITED_SECONDS, driveSeconds: TAKEOVER_UNLIMITED_SECONDS, cpus: 2 } as const;

// ── §4 Redis 키·채널 ──
/** 채널(api → 대기 중인 worker job). 메시지는 `TAKEOVER_PREPARE`. */
export const takeoverChannel = (requestId: string): string => `takeover:${requestId}`;
export const TAKEOVER_PREPARE = 'prepare';
/** 일하는 동안 보기(api → worker). 누가 화면에 붙었다 · 보던 사람이 없어졌다. */
export const TAKEOVER_VIEWING = 'viewing';
export const TAKEOVER_IDLE = 'idle';
/** 키(api → worker). 일하는 동안 사용자가 직접 조작하겠다고 했다. worker 가 안전한 자리에서 넘기고 지운다. */
export const liveAskKey = (taskId: string): string => `live:ask:${taskId}`;
export const LIVE_ASK_TTL_SECONDS = 3600;
/** 값이 이것이면 직접 조작의 자리가 다 차서 기다리는 중이다. */
export const LIVE_ASK_FULL = 'full';
/** 키(worker → api). 값은 `LiveConnValue` 의 JSON, TTL 은 `capAt` 까지. 끝나면 지운다. */
export const liveConnKey = (requestId: string): string => `live:conn:${requestId}`;
/** 키(api → api). 일회용 토큰의 sha256(hex)로 찾는다. 값은 `LiveTokenValue` 의 JSON. */
export const liveTokenKey = (tokenHash: string): string => `live:token:${tokenHash}`;
/** 키(worker → live). 있는 동안만 세션이 산다. */
export const liveLeaseKey = (requestId: string): string => `live:lease:${requestId}`;
/** 키이자 채널(worker → live). 값·메시지는 앞에 보이는 문서의 호스트, 알 수 없으면 `LIVE_UNKNOWN_HOST`. */
export const liveHostKey = (requestId: string): string => `live:host:${requestId}`;
export const LIVE_UNKNOWN_HOST = '';
/** 채널(api·worker → live). 메시지는 requestId. */
export const LIVE_KILL_CHANNEL = 'live:kill';
/** 키(api). 일하는 동안 보기의 세션 번호. 보기는 작업 id 를 요청 id 자리에 쓴다. */
export const liveViewSeqKey = (taskId: string): string => `live:view:seq:${taskId}`;

export const LIVE_TOKEN_BYTES = 32;
export const LIVE_TOKEN_TTL_SECONDS = 60;
export const LIVE_LEASE_TTL_SECONDS = 10;
export const LIVE_LEASE_RENEW_MS = 3_000;

/** 컨테이너의 원격 화면 서버에 붙는 정보. live 밖(앱)으로 나가지 않는다. */
export interface LiveConnection {
  host: string;
  port: number;
  credentials: { admin: string; user: string };
}

export type LiveConnValue =
  | { state: 'preparing' }
  | { state: 'ready'; connection: LiveConnection }
  | { state: 'error'; error: string };

export interface LiveTokenValue {
  requestId: string;
  userId: string;
}

// ── §4 중계 ──
export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/** ICE 서버 목록과 시한부 자격(api). `expiresAt` 은 `capAt` 이다. */
export interface MediaRelay {
  issue(o: { userId: string; requestId: string; expiresAt: Date }): Promise<IceServer[]>;
}

// ── §8 공개 API ──
export type LiveViewStatus = 'ready' | 'preparing' | 'not_pending' | 'browser_gone' | 'error';

/** `GET /v1/requests/{id}/live-view`. `url` 은 `ready` 일 때만 있다. */
export interface LiveViewResponse {
  status: LiveViewStatus;
  error: string | null;
  url: string | null;
  /** 거짓이면 넘겨받을 수 없는 화면이다(MCP 연결 작업, 명세 23 §7): 앱은 「직접 조작」 단추를 두지 않는다. */
  takeover?: false;
}

/** `POST /v1/requests/{id}/takeover/done`·`…/dismiss`. 이미 닫혔으면 `closed`(200). */
export interface TakeoverAnswerResponse {
  request: 'answered' | 'closed';
}

/** `POST`·`GET /v1/tasks/{id}/takeover`. `requestId` 는 열린 직접 조작 요청이다. */
export interface TaskTakeoverResponse {
  asked: boolean;
  requestId: string | null;
  /** 자리가 다 차서 기다리는 중. */
  full?: true;
}

export const LIVE_PAGE_PATH = '/s/';
export const LIVE_SOCKET_PATH = '/s/ws';

/** 토큰은 조각(`#`)에 둔다: 접속 기록에 남지 않는다. */
export const liveViewUrl = (publicUrl: string, token: string): string => `${publicUrl.replace(/\/+$/, '')}${LIVE_PAGE_PATH}#${token}`;

// ── §8 내부 API(live → api). `authorization: Bearer <LIVE_INTERNAL_TOKEN>` ──
export const LIVE_SESSIONS_PATH = '/internal/live/sessions';
export const LIVE_ACTIVITY_PATH = '/internal/live/activity';
/** 일하는 동안 보던 연결이 끊겼다. */
export const LIVE_LEFT_PATH = '/internal/live/left';
/** 토큰·세션이 더는 유효하지 않다(0행). live 는 세션을 끊는다. 그 밖의 실패는 다시 보낸다. */
export const LIVE_GONE_STATUS = 410;

export interface LiveDeadline {
  remainingMs: number;
  /** `capAt` 에 닿아 더 늘지 않는다. */
  capped: boolean;
}

export interface LiveSessionRequest {
  token: string;
}

export interface LiveSessionResponse extends LiveDeadline {
  requestId: string;
  /** 다시 붙을 때마다 올라간다. 나중 세션이 이긴다. */
  session: number;
  connection: LiveConnection;
  ice: IceServer[];
  /** 일하는 동안 보기. live 가 조작을 모두 버린다. */
  viewOnly?: boolean;
  /** 조작을 묶어 알리는 창. */
  reportEveryMs: number;
  /** 조작이 늘리는 시간과 `capAt` 까지 남은 시간. live 가 알리기 전에 표시를 먼저 늘리는 데 쓴다. */
  extension?: { driveMs: number; capInMs: number };
}

export interface LiveActivityRequest {
  requestId: string;
  session: number;
  /** 마지막 조작 뒤 지난 시간. */
  idleMs: number;
}

/** live 가 api 에 하는 호출. `null` 은 `LIVE_GONE_STATUS`. */
export interface LiveInternalApi {
  openSession(req: LiveSessionRequest): Promise<LiveSessionResponse | null>;
  activity(req: LiveActivityRequest): Promise<LiveDeadline | null>;
  left(req: { requestId: string }): Promise<void>;
}

/** `min(30초, TAKEOVER_DRIVE_SECONDS/10)` */
export const reportEveryMs = (driveSeconds: number): number => Math.min(30_000, driveSeconds * 100);

// ── §9 화면 페이지 ↔ 앱 ──
export type LivePointerMode = 'direct' | 'trackpad';

/**
 * 앱(네이티브 손짓)이 부르는 `window.pickleLive`. 좌표·거리는 WebView 화면의 CSS px 이고 영상 좌표 변환은 페이지가 한다.
 */
export interface PickleLivePage {
  setMode(mode: LivePointerMode): void;
  /** 왼쪽 누르기. 트랙패드 모드는 좌표를 버리고 커서 자리를 누른다. */
  tap(x: number, y: number): void;
  rightTap(x: number, y: number): void;
  /** 단추를 누른 채 이동(길게 누르고 끌기). */
  dragStart(x: number, y: number): void;
  dragMove(x: number, y: number): void;
  dragEnd(): void;
  /** 두 손가락 쓸기. 확대했으면 보이는 곳을 먼저 옮기고 남은 거리만 스크롤한다. */
  swipe(x: number, y: number, dx: number, dy: number): void;
  scroll(x: number, y: number, dx: number, dy: number): void;
  /** 트랙패드 모드의 커서 이동. */
  moveCursor(dx: number, dy: number): void;
  /** 화면 확대·옮기기·가운데로(컨테이너에 보내지 않는다). */
  zoom(factor: number, x: number, y: number): void;
  pan(dx: number, dy: number): void;
  center(): void;
  keyboard(open: boolean): void;
  paste(text: string): void;
}

export const PICKLE_LIVE_FUNCTIONS = [
  'setMode', 'tap', 'rightTap', 'dragStart', 'dragMove', 'dragEnd', 'scroll', 'swipe', 'moveCursor', 'zoom', 'pan', 'center', 'keyboard', 'paste',
] as const satisfies readonly (keyof PickleLivePage)[];

export type LiveScreenState = 'ready' | 'stalled' | 'closed' | 'replaced';

/** 페이지가 앱에 알리는 `PickleLiveNative`(WebView 의 JavaScript 인터페이스). */
export interface PickleLiveNative {
  state(state: LiveScreenState): void;
  /** 남은 초. 앱은 여기서부터 센다(폰 시계에 기대지 않는다). */
  deadline(remainingSec: number, capped: boolean): void;
  /** 지금 앞에 있는 문서의 호스트. 빈 문자열은 알 수 없는 화면이다. */
  host(host: string): void;
}
