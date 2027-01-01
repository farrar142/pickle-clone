// `/v1/vault/*` 요청·응답(명세 §10). 값 평문을 받는 필드는 없다.
import type { CommandEnvelope, SignedMessage, VaultNodeInfo, VaultRecord } from './record.js';
import type { LogFamily } from './vault.js';

export type VaultItemKind = 'login' | 'card' | 'secret' | 'info';

export interface VaultKeyView {
  keyId: string;
  signPk: string;
  logPk: string;
  createdAt: string;
  /** 지금 키를 가져간 마지막 기기(명세 13). 없으면 null. */
  takenBy: { model: string; at: string } | null;
}

export interface CardPublic {
  last4: string;
  exp: string;
  holder: string;
  /** 선택 칸. 없으면 싣지 않는다. */
  zip?: string;
}

export interface VaultItemView {
  id: string;
  keyId: string;
  kind: VaultItemKind;
  site: string | null;
  username: string | null;
  label: string | null;
  sites: string[] | null;
  allowPlain: boolean;
  card: CardPublic | null;
  hasTotp: boolean;
  /** 앱이 「보기」·사이트 바꾸기에서 직접 푼다. */
  record: VaultRecord;
  totpRecord: VaultRecord | null;
  updatedAt: string;
}

/** `GET /v1/vault` */
export interface VaultOverview {
  key: VaultKeyView | null;
  access: { until: string | null };
  items: VaultItemView[];
  nodes: VaultNodeInfo[];
}

/** `POST /v1/vault/key/challenge` */
export interface KeyChallengeResponse {
  challenge: string;
}

/** `POST /v1/vault/key` */
export interface RegisterKeyRequest {
  signPk: string;
  logPk: string;
  challenge: string;
  /** `keyProofBytes` 의 서명 */
  proof: string;
  idToken?: string;
}
export interface RegisterKeyResponse {
  keyId: string;
}

/** `POST /v1/vault/items`, `PUT /v1/vault/items/{id}`. `DELETE` 는 본문이 없다. */
export interface SaveItemRequest {
  kind: VaultItemKind;
  record: VaultRecord;
  totpRecord?: VaultRecord;
  /** `itemBindBytes` 의 서명. 로그인·비밀 정보는 필수. */
  bind?: string;
  site?: string;
  username?: string;
  label?: string;
  sites?: string[];
  allowPlain?: boolean;
  card?: CardPublic;
}
export interface SaveItemResponse {
  id: string;
}

/** `POST /v1/vault/requests/{id}/complete`: 양식에 따라 항목, 맡긴 값, 접근(`{}`), 넣는 곳의 확인(`{ bind }`). */
export type CompleteRequest = SaveItemRequest | { oneTimeId: string } | { bind: string } | Record<string, never>;

export interface CompleteResponse {
  saved: true;
  /** `closed`: 카드가 이미 닫혀 작업은 이어지지 않는다(항목은 저장됐다). */
  request: 'answered' | 'closed';
  itemId?: string;
}

/** `POST /v1/vault/requests/{id}/dismiss` */
export interface DismissRequest {
  reason: 'closed' | 'forgot';
  /** `forgot` 에만. 없으면 비밀번호를 모른다. */
  what?: 'username';
}

/** `GET /v1/vault/nodes` */
export interface NodesResponse {
  nodes: VaultNodeInfo[];
}
/** `POST /v1/vault/nodes/{node}/challenge` */
export interface NodeChallengeResponse {
  challenge: string;
}
/** `POST /v1/vault/nodes/{node}/commands` */
export interface NodeCommandRequest {
  envelope: CommandEnvelope;
}
export interface NodeCommandResponse {
  reply: SignedMessage;
}
/** `POST /v1/vault/log/list` */
export interface LogListRequest {
  request: SignedMessage;
}
export interface LogListResponse {
  statement: SignedMessage;
}
/** `POST /v1/vault/log/records`. `names` 는 100개까지. */
export interface LogRecordsRequest {
  family: LogFamily;
  names: string[];
}
export interface LogRecordsResponse {
  /** `body` 는 b64u. 없는 것은 `null`. */
  records: Array<{ name: string; body: string | null }>;
}

/** 오류 응답 `{error:{code,message}}` 의 `code`. 노드의 거절은 `VaultErrorCode` 를 그대로 쓴다. */
export type VaultApiErrorCode =
  /** 404: `VAULT_GATE_URL` 이 없는 배포 */
  | 'vault_unavailable'
  | 'key_required'
  | 'key_mismatch'
  | 'bad_proof'
  | 'reauth_required'
  | 'item_not_found'
  | 'request_not_found'
  | 'invalid_request'
  | 'bad_bind'
  | 'rate_limited';

export const VAULT_LIMITS = {
  commandsPerMinute: 60,
  savesPerMinute: 30,
  logNamesPerRequest: 100,
  storedValueBytes: 12_000,
  oneTimeValueBytes: 1_024,
  secretSites: 8,
  inputRequestsPerTask: 6,
} as const;
