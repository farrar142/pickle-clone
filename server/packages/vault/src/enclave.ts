// `SecretVault` 의 지금 구현(명세 §13): vault-gate 를 거쳐 노드 한 대에 HTTP.
// 요청·응답 본문과 토큰은 로그에도 오류 글에도 싣지 않는다.
import { randomBytes } from 'node:crypto';
import { VaultError, type VaultErrorCode } from './errors.js';
import { hpkeOpen, x25519PublicOf } from './hpke.js';
import type { CommandEnvelope, SignedMessage, VaultNodeApproval, VaultNodeInfo, VaultRecord } from './record.js';
import type { ConnectedRecord, ConnectedVault, Definitions, DelegationPresence, MailAnswer, MailCall, ReleaseRequest, SecretVault, StoreRequest } from './vault.js';

export interface EnclaveNodeVaultConfig {
  /** [정의에 적는 출처, 폰이 여는 출처]. */
  authorizeOpen?: Array<[string, string]>;
  /** `VAULT_NODE_APPROVAL`. 봉인 실행 환경 노드에만 붙인다. */
  approval?: VaultNodeApproval;
  /** `VAULT_GATE_URL` */
  url: string;
  /** 호출자(api 또는 worker)의 gate 토큰. 토큰마다 쓸 수 있는 경로가 다르다. */
  token: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

// gate 가 노드를 기다리는 30초보다 길게 둔다. 노드의 답이 먼저 온다.
const DEFAULT_TIMEOUT_MS = 35_000;
/** 큰 본문은 노드(120초)와 gate(150초)의 제한보다 먼저 끊지 않는다. */
const LARGE_BODY_BYTES = 1024 * 1024;
const LARGE_TIMEOUT_MS = 160_000;
const CONTEXT_CHARS = 256;

// 노드의 코드 가운데 `VaultErrorCode` 에 있는 것. 그 밖(프로토콜의 연결 앱 코드 등)은 `internal`.
const NODE_CODES: Record<Exclude<VaultErrorCode, 'unreachable'>, true> = {
  invalid_request: true,
  unsupported_version: true,
  bad_challenge: true,
  bad_signature: true,
  user_mismatch: true,
  wrong_node: true,
  open_failed: true,
  bad_period: true,
  not_allowed: true,
  delegation_absent: true,
  key_mismatch: true,
  setting_changed: true,
  one_time_absent: true,
  too_large: true,
  record_invalid: true,
  account_limit: true,
  internal: true,
  timeout: true,
  not_booted: true,
  closing: true,
  log_store_unavailable: true,
  capacity_unavailable: true,
  definitions_unknown: true,
  provider_unknown: true,
  state_unknown: true,
  exchange_failed: true,
  refresh_failed: true,
  provider_unreachable: true,
  response_withheld: true,
  outcome_unknown: true,
};

/** 실패한 답의 상태와 본문을 `VaultError` 로. gate 의 코드(`node_unreachable` 등)도 여기서 바꾼다. */
export function vaultErrorOf(status: number, body: unknown): VaultError {
  const { code, used, provider_error: said } = (body ?? {}) as { code?: unknown; used?: unknown; provider_error?: unknown };
  if (typeof code === 'string') {
    if (code === 'node_unreachable') return new VaultError('unreachable');
    if (code === 'body_too_large') return new VaultError('too_large');
    if (Object.hasOwn(NODE_CODES, code)) return new VaultError(code as VaultErrorCode, used === true, typeof said === 'string' && said ? said : null);
    return new VaultError('internal', used === true);
  }
  return new VaultError(status === 502 || status === 503 || status === 504 ? 'unreachable' : 'internal');
}

const contextText = (text: string): string => [...text.replace(/\p{Cc}+/gu, ' ')].slice(0, CONTEXT_CHARS).join('');

const need = <T>(value: T, ok: boolean): T => {
  if (!ok) throw new VaultError('internal');
  return value;
};
const text = (value: unknown): string => need(value as string, typeof value === 'string');

/** 노드의 프레임: meta 길이(u32 BE), meta JSON, 나머지. */
const frameOf = (meta: object, payload: Uint8Array): Buffer => {
  const json = Buffer.from(JSON.stringify(meta));
  const length = Buffer.alloc(4);
  length.writeUInt32BE(json.length);
  return Buffer.concat([length, json, payload]);
};

export class EnclaveNodeVault implements SecretVault {
  private readonly base: string;

  constructor(private readonly config: EnclaveNodeVaultConfig) {
    this.base = config.url.replace(/\/+$/, '');
  }

  /** 앞부분(출처나 경로)이 `authorizeOpen` 의 `from` 쪽이면 다른 쪽으로 바꾼다. */
  private moved(url: string, from: 0 | 1): string {
    const pair = this.config.authorizeOpen?.find((p) => url === p[from] || url.startsWith(`${p[from]}/`) || url.startsWith(`${p[from]}?`));
    return pair ? `${pair[1 - from]}${url.slice(pair[from].length)}` : url;
  }

  private async send(path: string, body?: string | Buffer): Promise<Response> {
    const timeoutMs = this.config.timeoutMs ?? (body && body.length > LARGE_BODY_BYTES ? LARGE_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
    try {
      return await (this.config.fetch ?? fetch)(`${this.base}/v4/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${this.config.token}`, ...(body === undefined ? {} : { 'content-type': typeof body === 'string' ? 'application/json' : 'application/vnd.pickle.frame' }) },
        body: typeof body === 'string' || body === undefined ? body : new Uint8Array(body),
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // 원래 오류에는 주소·본문 조각이 붙을 수 있어 버린다.
      throw new VaultError('unreachable');
    }
  }

  private async call<T>(path: string, body?: object): Promise<T> {
    const res = await this.send(path, body && JSON.stringify(body));
    const answer: unknown = await res.json().catch(() => null);
    if (res.status !== 200) throw vaultErrorOf(res.status, answer);
    return need(answer as T, typeof answer === 'object' && answer !== null);
  }

  /** 노드는 정의를 메모리에만 둔다. 모른다고 하면 다시 주고 한 번 더 부른다. */
  private async defined<T>(definitions: Definitions, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof VaultError) || e.code !== 'definitions_unknown') throw e;
      await this.call('definitions', { definitions: definitions.bytes.toString('base64url') });
      return run();
    }
  }

  private async tokens(path: string, body: object): Promise<ConnectedRecord> {
    const answer = await this.call<ConnectedRecord>(path, body);
    return { record: need(answer.record, typeof answer.record?.id === 'string'), public: answer.public ?? {} };
  }

  readonly connected: ConnectedVault = {
    definedAuthorizeUrl: (url) => this.moved(url, 1),
    oauthBegin: (o) =>
      this.defined(o.definitions, async () => {
        const answer = await this.call<{ authorization_url: string; state: string }>('oauth/begin', {
          user_id: o.userId,
          key_id: o.keyId,
          definitions_sha256: o.definitions.sha256,
          provider: o.provider,
          client: { client_id: o.client.clientId, redirect_uri: o.client.redirectUri, publishable_key: '' },
          params: o.params,
          operator_state: o.operatorState,
        });
        return { authorizationUrl: this.moved(text(answer.authorization_url), 0), state: text(answer.state) };
      }),
    oauthComplete: (o) =>
      this.defined(o.definitions, () =>
        this.tokens('oauth/complete', {
          user_id: o.userId,
          state: o.state,
          code: o.code,
          client: { client_id: o.client.clientId, client_secret: o.client.clientSecret, redirect_uri: o.client.redirectUri, publishable_key: '' },
          context: contextText(o.context),
        }),
      ),
    refresh: (o) =>
      this.defined(o.definitions, () =>
        this.tokens('refresh', {
          user_id: o.userId,
          record: o.record,
          definitions_sha256: o.definitions.sha256,
          client: { client_id: o.client.clientId, client_secret: o.client.clientSecret, publishable_key: '' },
          context: contextText(o.context),
        }),
      ),
    revoke: (o) =>
      this.defined(o.definitions, async () => {
        await this.call('revoke', {
          user_id: o.userId,
          record: o.record,
          definitions_sha256: o.definitions.sha256,
          client: { client_id: o.client.clientId, client_secret: o.client.clientSecret, publishable_key: '' },
          context: contextText(o.context),
        });
      }),
    forward: (o) =>
      this.defined(o.definitions, async () => {
        const meta = { user_id: o.userId, record: o.record, definitions_sha256: o.definitions.sha256, method: o.method, url: o.url, headers: o.headers, context: contextText(o.context), timeout_ms: o.timeoutMs, stream: false };
        const { answer, payload } = await this.framed<{ status: number; headers: Array<[string, string]> }>('forward', meta, o.body);
        return { status: answer.status, headers: answer.headers, body: payload };
      }),
    mailVerify: (o) => this.mail('mail/verify', o, undefined),
    mailRead: (o) => this.mail('mail/read', o, o.request),
    mailSubmit: (o) => this.mail('mail/submit', o, { recipients: o.recipients }, o.message),
  };

  private async mail(path: string, o: MailCall, request: object | undefined, body: Uint8Array = new Uint8Array()): Promise<MailAnswer> {
    const meta = { user_id: o.userId, record: o.record, context: contextText(o.context), ...(request ? { request } : {}) };
    const { answer, payload } = await this.framed<{ result: MailAnswer['result']; uid_validity?: number; smtp_code?: number }>(path, meta, body);
    return { result: answer.result, data: payload, ...(answer.uid_validity === undefined ? {} : { uidValidity: answer.uid_validity }), ...(answer.smtp_code === undefined ? {} : { smtpCode: answer.smtp_code }) };
  }

  /** 앞말(JSON)과 본문을 한 덩어리로 보내고 같은 꼴로 받는다. */
  private async framed<T>(path: string, meta: object, body: Uint8Array): Promise<{ answer: T; payload: Buffer }> {
    const res = await this.send(path, frameOf(meta, body));
    if (res.status !== 200) throw vaultErrorOf(res.status, await res.json().catch(() => null));
    const raw = Buffer.from(await res.arrayBuffer().catch(() => new ArrayBuffer(0)));
    const end = raw.length >= 4 ? 4 + raw.readUInt32BE(0) : Infinity;
    // 여기부터의 실패는 요청이 이미 나간 뒤다.
    if (end > raw.length) throw new VaultError('internal', true);
    return { answer: JSON.parse(raw.subarray(4, end).toString()) as T, payload: raw.subarray(end) };
  }

  /** 지금은 노드가 한 대라 길이 1. */
  async nodes(): Promise<VaultNodeInfo[]> {
    const info = await this.call<VaultNodeInfo>('attestation');
    text(info.node);
    text(info.document);
    const node = { v: info.v, platform: info.platform, node: info.node, release: info.release, document: info.document };
    return [info.platform === 'nitro' ? { ...node, ...this.config.approval } : node];
  }

  // `node` 는 한 대라 고를 것이 없다. 다른 노드에 봉인한 명령은 노드가 `wrong_node` 로 거절한다.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async challenge(_node: string): Promise<{ challenge: string }> {
    const { challenge } = await this.call<{ challenge: string }>('challenge', {});
    return { challenge: text(challenge) };
  }

  async command(_node: string, o: { userId: string; envelope: CommandEnvelope }): Promise<{ reply: SignedMessage }> {
    const { reply } = await this.call<{ reply: SignedMessage }>('commands', { user_id: o.userId, envelope: o.envelope });
    return { reply: need(reply, typeof reply?.body === 'string' && typeof reply.sig === 'string') };
  }

  async listLog(request: SignedMessage): Promise<{ statement: SignedMessage }> {
    const { statement } = await this.call<{ statement: SignedMessage }>('log/list', { request });
    return { statement: need(statement, typeof statement?.body === 'string' && typeof statement.sig === 'string') };
  }

  async release(o: ReleaseRequest): Promise<{ value: string; logItem: string }> {
    const sealKey = randomBytes(32);
    const source = 'record' in o.source ? { record: o.source.record } : { one_time: { key_id: o.source.oneTime.keyId, id: o.source.oneTime.id } };
    const id = 'record' in o.source ? o.source.record.id : o.source.oneTime.id;
    const answer = await this.call<{ sealed: { enc: string; ct: string }; log_item: string }>('vault/release', {
      user_id: o.userId,
      ...source,
      field: o.field,
      origin: o.origin,
      seal_to: x25519PublicOf(sealKey).toString('base64url'),
      context: contextText(o.context),
    });
    const logItem = text(answer.log_item);
    try {
      const value = hpkeOpen(
        sealKey,
        Buffer.from(answer.sealed.enc, 'base64url'),
        'pickle.secure.v4.vault-release',
        `${o.userId}\n${id}\n${o.field}\n${o.origin}`,
        Buffer.from(answer.sealed.ct, 'base64url'),
      ).toString('utf8');
      return { value, logItem };
    } catch {
      throw new VaultError('internal', true);
    }
  }

  async store(o: StoreRequest): Promise<{ record: VaultRecord; logItem: string }> {
    const answer = await this.call<{ record: VaultRecord; log_item: string }>('store', {
      user_id: o.userId,
      key_id: o.keyId,
      kind: 'vault_secret',
      name: o.name,
      sites: o.sites,
      value: o.value,
      context: contextText(o.context),
    });
    return { record: need(answer.record, typeof answer.record?.id === 'string'), logItem: text(answer.log_item) };
  }

  async discard(o: { userId: string; keyId: string; ids: string[]; context: string }): Promise<{ discarded: number }> {
    if (o.ids.length === 0) return { discarded: 0 };
    const { discarded } = await this.call<{ discarded: number }>('vault/discard', {
      user_id: o.userId,
      key_id: o.keyId,
      ids: o.ids,
      context: contextText(o.context),
    });
    return { discarded: need(discarded, typeof discarded === 'number') };
  }

  async query(o: { userId: string; keyIds: string[] }): Promise<{ delegations: DelegationPresence[] }> {
    const { delegations } = await this.call<{ delegations: Array<{ key_id: string; present: boolean; deadline_ms: number }> }>('delegations/query', {
      user_id: o.userId,
      key_ids: o.keyIds,
    });
    need(delegations, Array.isArray(delegations));
    return { delegations: delegations.map((d) => ({ keyId: d.key_id, present: d.present, deadlineMs: d.deadline_ms })) };
  }
}
