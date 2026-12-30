// 명세 18 의 API·프로토콜 타입.

/** 답장이 가리키는 말 한 줄. 지웠거나 되돌린 말이면 `deleted`. */
export interface ReplyQuote {
  messageId: string;
  seq?: number;
  text: string;
  deleted?: boolean;
}

/** `GET /v1/features`: 이 서버에 있는 것. */
export interface FeaturesResponse {
  documents: boolean;
  imageGeneration: boolean;
  mediaReading: boolean;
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
  auth: 'oauth' | 'token';
  status: 'none' | 'connected' | 'reconnect';
}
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
