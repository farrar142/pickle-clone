// `SecretVault` 의 지금 구현(명세 §13): vault-gate 를 거쳐 노드 한 대에 HTTP.
// 요청·응답 본문과 토큰은 로그에도 오류 글에도 싣지 않는다.
import { randomBytes } from 'node:crypto';
import { VaultError, type VaultErrorCode } from './errors.js';
import { hpkeOpen, x25519PublicOf } from './hpke.js';
import type { CommandEnvelope, SignedMessage, VaultNodeInfo, VaultRecord } from './record.js';
import type { DelegationPresence, ReleaseRequest, SecretVault, StoreRequest } from './vault.js';

export interface EnclaveNodeVaultConfig {
  /** `VAULT_GATE_URL` */
  url: string;
  /** 호출자(api 또는 worker)의 gate 토큰. 토큰마다 쓸 수 있는 경로가 다르다. */
  token: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

// gate 가 노드를 기다리는 30초보다 길게 둔다. 노드의 답이 먼저 온다.
const DEFAULT_TIMEOUT_MS = 35_000;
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
};

/** 실패한 답의 상태와 본문을 `VaultError` 로. gate 의 코드(`node_unreachable` 등)도 여기서 바꾼다. */
export function vaultErrorOf(status: number, body: unknown): VaultError {
  const { code, used } = (body ?? {}) as { code?: unknown; used?: unknown };
  if (typeof code === 'string') {
    if (code === 'node_unreachable') return new VaultError('unreachable');
    if (code === 'body_too_large') return new VaultError('too_large');
    if (Object.hasOwn(NODE_CODES, code)) return new VaultError(code as VaultErrorCode, used === true);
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

export class EnclaveNodeVault implements SecretVault {
  private readonly base: string;

  constructor(private readonly config: EnclaveNodeVaultConfig) {
    this.base = config.url.replace(/\/+$/, '');
  }

  private async call<T>(path: string, body?: object): Promise<T> {
    let status: number;
    let answer: unknown;
    try {
      const res = await (this.config.fetch ?? fetch)(`${this.base}/v4/${path}`, {
        method: body ? 'POST' : 'GET',
        headers: { authorization: `Bearer ${this.config.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
      status = res.status;
      answer = await res.json().catch(() => null);
    } catch {
      // 원래 오류에는 주소·본문 조각이 붙을 수 있어 버린다.
      throw new VaultError('unreachable');
    }
    if (status !== 200) throw vaultErrorOf(status, answer);
    return need(answer as T, typeof answer === 'object' && answer !== null);
  }

  /** 지금은 노드가 한 대라 길이 1. */
  async nodes(): Promise<VaultNodeInfo[]> {
    const info = await this.call<VaultNodeInfo>('attestation');
    text(info.node);
    text(info.document);
    return [{ v: info.v, platform: info.platform, node: info.node, release: info.release, document: info.document }];
  }

  // `node` 는 한 대라 고를 것이 없다. 다른 노드에 봉인한 명령은 노드가 `wrong_node` 로 거절한다.
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async challenge(_node: string): Promise<{ challenge: string }> {
    const { challenge } = await this.call<{ challenge: string }>('challenge', {});
    return { challenge: text(challenge) };
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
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
