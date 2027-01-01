// 어댑터(명세 §13). 구현은 #230, 시험용 가짜는 `@pickle/vault/testing`.
import type { CommandEnvelope, ReleaseField, SignedMessage, VaultNodeInfo, VaultRecord } from './record.js';

export type ReleaseSource = { record: VaultRecord } | { oneTime: { keyId: string; id: string } };

export interface ReleaseRequest {
  userId: string;
  source: ReleaseSource;
  field: ReleaseField;
  /** `https://{host}[:port]` */
  origin: string;
  /** 접근 기록에 「서버가 적은 말」로 남는다. 256자까지. */
  context: string;
}

export interface StoreRequest {
  userId: string;
  keyId: string;
  /** `STATE_…` 같은 노드 이름. 만드는 기록은 `vault_secret` 이다. */
  name: string;
  sites: string[];
  value: string;
  context: string;
}

/** 노드가 제공자 정의를 받는 바이트. 이름은 이 바이트의 해시다. */
export interface Definitions {
  bytes: Buffer;
  sha256: string;
}

export interface OAuthClient {
  clientId: string;
  redirectUri: string;
}

export interface ConnectedCall {
  userId: string;
  definitions: Definitions;
  /** 접근 기록에 「서버가 적은 말」로 남는다. 256자까지. */
  context: string;
}

export interface ConnectedRecord {
  record: VaultRecord;
  /** 정의가 공개하기로 한 토큰 응답의 칸과 ID 토큰의 값. 토큰은 없다. */
  public: Record<string, unknown>;
}

/** 노드의 메일 읽기 하나. `since` 는 `YYYY-MM-DD`. 편지함을 바꾸는 것은 없다. */
export type MailReadRequest =
  | { action: 'folders' }
  | { action: 'search'; mailbox: string; from?: string; subject?: string; since?: string; before_uid?: number; limit?: number }
  | { action: 'read'; mailbox: string; uid: number; uid_validity: number };

/** 메일 서비스의 답. `ok`(보내기는 `accepted`)가 아니면 거절한 까닭이고 `data` 는 비어 있다. */
export interface MailAnswer {
  result: 'ok' | 'accepted' | 'login_refused' | 'sign_in_unavailable' | 'mailbox_not_found' | 'mailbox_changed' | 'message_not_found' | 'command_refused' | 'rejected';
  data: Buffer;
  uidValidity?: number;
  smtpCode?: number;
}

/** 노드가 토큰을 받아 들고, 붙여서 보내는 호출(명세 03 §11). 기록은 보내기 전에 노드가 남긴다. */
export interface ConnectedVault {
  /** 폰이 여는 동의 주소를 정의에 적을 https 주소로 바꾼다. 바꿀 것이 없는 배포는 두지 않는다. */
  definedAuthorizeUrl?(url: string): string;
  oauthBegin(o: Omit<ConnectedCall, 'context'> & { keyId: string; provider: string; client: OAuthClient; params: Record<string, string>; operatorState: string }): Promise<{ authorizationUrl: string; state: string }>;
  oauthComplete(o: ConnectedCall & { state: string; code: string; client: OAuthClient & { clientSecret: string } }): Promise<ConnectedRecord>;
  refresh(o: ConnectedCall & { record: VaultRecord; client: { clientId: string; clientSecret: string } }): Promise<ConnectedRecord>;
  revoke(o: ConnectedCall & { record: VaultRecord; client: { clientId: string; clientSecret: string } }): Promise<void>;
  forward(o: ConnectedCall & { record: VaultRecord; method: string; url: string; headers: Array<[string, string]>; body: Uint8Array; timeoutMs: number }): Promise<{ status: number; headers: Array<[string, string]>; body: Buffer }>;
  /** 메일 서비스(주소는 노드에 고정)에 애플리케이션 비밀번호 기록으로 들어간다. */
  mailVerify(o: MailCall): Promise<MailAnswer>;
  mailRead(o: MailCall & { request: MailReadRequest }): Promise<MailAnswer>;
  /** `message` 는 줄 끝이 CRLF 인 ASCII. */
  mailSubmit(o: MailCall & { recipients: string[]; message: Uint8Array }): Promise<MailAnswer>;
}

export interface MailCall {
  userId: string;
  record: VaultRecord;
  context: string;
}

export interface DelegationPresence {
  keyId: string;
  present: boolean;
  deadlineMs: number;
}

/** 노드 호출. 실패는 `VaultError` 로 던진다. 구현은 요청·응답 본문을 로그에 남기지 않는다. */
export interface SecretVault {
  /** 연결한 앱의 요청을 노드가 보낼 수 있으면 있다. */
  readonly connected?: ConnectedVault;
  nodes(): Promise<VaultNodeInfo[]>;
  challenge(node: string): Promise<{ challenge: string }>;
  command(node: string, o: { userId: string; envelope: CommandEnvelope }): Promise<{ reply: SignedMessage }>;
  listLog(request: SignedMessage): Promise<{ statement: SignedMessage }>;
  /** 봉인은 구현 안에서 푼다. 돌려주는 값은 평문이라 메모리에만 둔다. */
  release(o: ReleaseRequest): Promise<{ value: string; logItem: string }>;
  store(o: StoreRequest): Promise<{ record: VaultRecord; logItem: string }>;
  discard(o: { userId: string; keyId: string; ids: string[]; context: string }): Promise<{ discarded: number }>;
  query(o: { userId: string; keyIds: string[] }): Promise<{ delegations: DelegationPresence[] }>;
}

export type LogFamily = 's' | 'e';

export interface UseLogReader {
  /** 계정 `keyId` 의 접두어는 구현이 붙인다. `names` 는 `log/list` 의 이름 꼬리. 없는 것은 `body: null`. */
  read(o: { keyId: string; family: LogFamily; names: string[] }): Promise<Array<{ name: string; body: Uint8Array | null }>>;
}

/** Playwright `storageState` 의 꼴. 저장한 등록 도메인의 것만 담는다. */
export interface LoginState {
  cookies: Array<{ name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: 'Strict' | 'Lax' | 'None' }>;
  origins: Array<{ origin: string; localStorage: Array<{ name: string; value: string }> }>;
}

export interface LoginStateStore {
  /**
   * 새 데이터 키를 노드 `store` 로 남기고 암호화해 둔다. `signal` 이 끊긴 뒤에는 저장해 둔 것을 덮지 않고 던진다.
   * `onStep` 에는 지금 들어가는 자리의 고정 이름을 알린다.
   */
  save(o: { userId: string; keyId: string; domain: string; state: LoginState; context: string; signal?: AbortSignal; onStep?: (at: 'vault_store' | 'object_put' | 'row_put') => void }): Promise<void>;
  /** 저장한 것이 없으면 `null`. 접근이 꺼져 있으면 `VaultError('delegation_absent')`. */
  load(o: { userId: string; domain: string; context: string }): Promise<LoginState | null>;
  /** 저장해 둔 등록 도메인. 값을 풀지 않는다. */
  domains(userId: string): Promise<string[]>;
  /** 저장해 둔 것이 있는 사용자. 만료 정리에 쓴다. */
  users(): Promise<string[]>;
  /** `domain` 이 없으면 그 사용자의 것 전부. */
  delete(o: { userId: string; domain?: string }): Promise<void>;
}
