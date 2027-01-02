// 명세 18 의 API·프로토콜 타입.

/** 답장이 가리키는 말 한 줄. 지웠거나 되돌린 말이면 `deleted`. */
export interface ReplyQuote {
  messageId: string;
  seq?: number;
  text: string;
  deleted?: boolean;
  /** 답장이 가리키는 말을 한 쪽. 지운 말에는 없다. */
  role?: 'user' | 'pickle';
}

/** `PUT /v1/messages/{id}/reactions`: 이모지 반응 하나를 달거나(`on`) 뗀다. 말의 `body.reactions` 에 남는다. */
export interface ReactionRequest {
  emoji: string;
  on: boolean;
}

/** 한 말에 달 수 있는 반응 가짓수. */
export const REACTIONS_MAX = 12;

/** 이모지 한 글자(국기·살색·이어 붙인 것 포함)인가. */
export function isEmoji(value: string): boolean {
  return value.length <= 32 && [...new Intl.Segmenter().segment(value)].length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(value);
}

/** `GET /v1/features`: 이 서버에 있는 것. */
export interface FeaturesResponse {
  documents: boolean;
  imageGeneration: boolean;
  mediaReading: boolean;
  /** 모습 바꾸기(명세 19 §2). */
  pickleLook: boolean;
  /** 작업 진행 알림(명세 20 §3). */
  taskProgress: boolean;
  /** 로그인 카드의 「아이디를 모르겠어요」. */
  vaultForgotId: boolean;
  /** 내 MCP 서버 직접 추가(명세 19 §4). */
  mcpUserServers: boolean;
  /** MCP 로그인 화면을 서버 브라우저에서 지날 수 있다(명세 23 §6). */
  mcpServerBrowser: boolean;
  /** 목록에 없는 서비스의 연결을 부탁받는다. */
  connectRequests: boolean;
  /** 연결 화면의 갈래별 서비스 목록이 있다(명세 25). */
  connectCatalog: boolean;
}

/** 연결에서 기억한 것을 상대에게 말할지(`PATCH /v1/connections/{id}`). */
export const PEER_SHARES = ['never', 'by_level'] as const;
export type PeerShare = (typeof PEER_SHARES)[number];
export interface ConnectionPatch {
  peerShare: PeerShare;
}

/** `GET /v1/mcp/servers` 의 한 줄. */
export interface McpServerView {
  id: string;
  name: string;
  auth: 'oauth' | 'token' | 'device' | 'none';
  status: 'none' | 'connected' | 'reconnect';
  /** 연결한 서버만: 피클끼리 대화에서 말해도 되는지. */
  peerShare?: PeerShare;
  /** 아래는 내가 더한 서버(명세 19 §4). */
  user?: boolean;
  host?: string;
  readTools?: McpReadTool[];
  /** 읽기라고 알리지 않아 매번 묻는 도구. */
  askTools?: Array<{ name: string; title: string; description: string }>;
  /** 한도에 걸려 뺀 도구의 수. */
  skippedTools?: number;
}
/** 「묻지 않고 쓸 도구」 후보. */
export interface McpReadTool {
  name: string;
  title: string;
  description: string;
  hash: string;
  allowed: boolean;
}
/** `PUT /v1/mcp/user-servers/{id}/allowed`. 빈 배열은 끄기. */
export interface McpAllowedRequest {
  tools: Array<{ name: string; hash: string }>;
}
/** `POST /v1/mcp/user-servers`. 주소는 `mcp_add` 카드에서만 온다. */
export interface McpUserServerRequest {
  actionId: string;
  appChallenge?: string;
  token?: string;
  /** 키 대신 쓸 저장한 비밀 정보(명세 23 §5). */
  secretId?: string;
}
/** `POST /v1/mcp/user-servers` 와 내 서버의 `POST /v1/mcp/{serverId}/connect`. */
export type McpUserConnectResponse =
  | { kind: 'connected'; serverId: string }
  | { kind: 'oauth'; serverId: string; url: string; authHost?: string }
  | { kind: 'device'; serverId: string; userCode: string; verificationUri: string; expiresAt: string; authHost?: string }
  | { kind: 'token'; serverId: string }
  /** 서버 브라우저에서 로그인하는 연결 작업(명세 23 §6). */
  | { kind: 'task'; serverId: string; taskId: string }
  /** 저장한 키를 worker 가 확인하는 중이다. 결과는 카드에 온다. */
  | { kind: 'pending'; serverId: string };
export const MCP_USER_ERRORS = ['mcp_address_blocked', 'mcp_unreachable', 'mcp_not_mcp', 'mcp_auth_unsupported'] as const;
export interface McpServersResponse {
  servers: McpServerView[];
}
/** `POST /v1/mcp/{serverId}/connect`. `auth` 가 `oauth` 면 `appChallenge`, `token` 이면 `token`. */
export interface McpConnectRequest {
  appChallenge?: string;
  token?: string;
}
/** `url` 이 있으면 브라우저로 연다. 없으면 바로 연결됐다. */
export interface McpConnectResponse {
  url?: string;
}
export interface McpCompleteRequest {
  ticket: string;
  appVerifier: string;
}
