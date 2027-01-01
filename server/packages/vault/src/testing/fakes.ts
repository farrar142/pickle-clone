// 가짜 어댑터. 암호도 네트워크도 없다. 값은 시험용 가짜 문자열만 넣는다.
import { VaultError, type VaultErrorCode } from '../errors.js';
import type { CommandEnvelope, ReleaseField, SignedMessage, VaultNodeInfo, VaultRecord } from '../record.js';
import type { LogFamily, LoginState, LoginStateStore, ReleaseRequest, SecretVault, StoreRequest, UseLogReader } from '../vault.js';

export function fakeRecord(o: { id: string; userId: string; keyId: string; kind?: VaultRecord['kind'] }): VaultRecord {
  return { v: 1, id: o.id, user_id: o.userId, key_id: o.keyId, custody: 'enclave', kind: o.kind ?? 'vault_secret', provider: 'vault', nonce: 'fake-nonce', ct: 'fake-ct' };
}

const fakeSigned = (body: object): SignedMessage => ({ body: Buffer.from(JSON.stringify(body)).toString('base64url'), sig: 'fake-sig' });

type Method = Exclude<keyof SecretVault, 'connected'>;

/**
 * 값은 `put` 으로 (기록 id 또는 맡긴 값 id, field) 에 넣어 둔다. `calls` 에는 값이 남지 않는다.
 * 접근이 꺼진 사용자는 `off` 에 넣는다. 다음 한 번의 실패는 `failNext` 로 정한다.
 */
export class FakeSecretVault implements SecretVault {
  readonly calls: Array<{ method: Method; args: unknown }> = [];
  readonly off = new Set<string>();
  private readonly values = new Map<string, string>();
  private readonly owners = new Map<string, string>();
  private readonly failures = new Map<Method, VaultErrorCode[]>();
  private stored = 0;

  put(userId: string, id: string, field: ReleaseField, value: string): void {
    this.values.set(`${id}/${field}`, value);
    this.owners.set(id, userId);
  }

  failNext(method: Method, code: VaultErrorCode): void {
    this.failures.set(method, [...(this.failures.get(method) ?? []), code]);
  }

  private enter(method: Method, args: unknown): void {
    this.calls.push({ method, args });
    const code = this.failures.get(method)?.shift();
    if (code) throw new VaultError(code);
  }

  async nodes(): Promise<VaultNodeInfo[]> {
    this.enter('nodes', {});
    return [{ v: 4, platform: 'local', node: 'fake-node', release: 'fake', document: 'fake-document' }];
  }

  async challenge(node: string): Promise<{ challenge: string }> {
    this.enter('challenge', { node });
    return { challenge: 'fake-challenge' };
  }

  async command(node: string, o: { userId: string; envelope: CommandEnvelope }): Promise<{ reply: SignedMessage }> {
    this.enter('command', { node, ...o });
    return { reply: fakeSigned({ v: 4, type: 'reply', ok: true, code: '', setting: null, deadline_ms: 0 }) };
  }

  async listLog(request: SignedMessage): Promise<{ statement: SignedMessage }> {
    this.enter('listLog', { request });
    return { statement: fakeSigned({ v: 4, type: 'list', names: [], complete: true }) };
  }

  async release(o: ReleaseRequest): Promise<{ value: string; logItem: string }> {
    this.enter('release', o);
    if (this.off.has(o.userId)) throw new VaultError('delegation_absent');
    const id = 'record' in o.source ? o.source.record.id : o.source.oneTime.id;
    const value = this.values.get(`${id}/${o.field}`);
    if (value === undefined || this.owners.get(id) !== o.userId) throw new VaultError('record' in o.source ? 'record_invalid' : 'one_time_absent');
    return { value, logItem: `fake-log-${this.calls.length}` };
  }

  async store(o: StoreRequest): Promise<{ record: VaultRecord; logItem: string }> {
    this.enter('store', { ...o, value: '(가림)' });
    if (this.off.has(o.userId)) throw new VaultError('delegation_absent');
    const record = fakeRecord({ id: `fake-record-${++this.stored}`, userId: o.userId, keyId: o.keyId });
    this.put(o.userId, record.id, 'value', o.value);
    return { record, logItem: `fake-log-${this.calls.length}` };
  }

  async discard(o: { userId: string; keyId: string; ids: string[]; context: string }): Promise<{ discarded: number }> {
    this.enter('discard', o);
    let discarded = 0;
    for (const id of o.ids) if (this.owners.get(id) === o.userId && this.values.delete(`${id}/value`)) discarded++;
    return { discarded };
  }

  async query(o: { userId: string; keyIds: string[] }) {
    this.enter('query', o);
    return { delegations: o.keyIds.map((keyId) => ({ keyId, present: !this.off.has(o.userId), deadlineMs: this.off.has(o.userId) ? 0 : Date.now() + 30 * 86_400_000 })) };
  }
}

export class FakeLoginStateStore implements LoginStateStore {
  private readonly states = new Map<string, Map<string, LoginState>>();

  async save(o: { userId: string; keyId: string; domain: string; state: LoginState }): Promise<void> {
    const mine = this.states.get(o.userId) ?? new Map<string, LoginState>();
    this.states.set(o.userId, mine.set(o.domain, structuredClone(o.state)));
  }

  async load(o: { userId: string; domain: string }): Promise<LoginState | null> {
    return structuredClone(this.states.get(o.userId)?.get(o.domain) ?? null);
  }

  async domains(userId: string): Promise<string[]> {
    return [...(this.states.get(userId)?.keys() ?? [])];
  }

  async users(): Promise<string[]> {
    return [...this.states.entries()].filter(([, mine]) => mine.size > 0).map(([userId]) => userId);
  }

  async delete(o: { userId: string; domain?: string }): Promise<void> {
    if (o.domain === undefined) this.states.delete(o.userId);
    else this.states.get(o.userId)?.delete(o.domain);
  }
}

export class FakeUseLogReader implements UseLogReader {
  private readonly bodies = new Map<string, Uint8Array>();

  put(keyId: string, family: LogFamily, name: string, body: Uint8Array): void {
    this.bodies.set(`${keyId}/${family}/${name}`, body);
  }

  async read(o: { keyId: string; family: LogFamily; names: string[] }) {
    return o.names.map((name) => ({ name, body: this.bodies.get(`${o.keyId}/${o.family}/${name}`) ?? null }));
  }
}
