// 가짜 어댑터. 암호도 네트워크도 없다. 값은 시험용 가짜 문자열만 넣는다.
import { VaultError, type VaultErrorCode } from '../errors.js';
import type { CommandEnvelope, ReleaseField, SignedMessage, VaultNodeInfo, VaultRecord } from '../record.js';
import type { ConnectedVault, LogFamily, LoginState, LoginStateStore, ReleaseRequest, SecretVault, StoreRequest, UseLogReader, MailAnswer, MailReadRequest } from '../vault.js';

export function fakeRecord(o: { id: string; userId: string; keyId: string; kind?: VaultRecord['kind'] }): VaultRecord {
  return { v: 1, id: o.id, user_id: o.userId, key_id: o.keyId, custody: 'enclave', kind: o.kind ?? 'vault_secret', provider: o.kind === 'app_password' ? 'naver_mail' : 'vault', nonce: 'fake-nonce', ct: 'fake-ct' };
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

export interface FakeProviderRequest {
  method: string;
  url: string;
  headers: Array<[string, string]>;
  body: string;
  context: string;
  recordId: string;
}

/**
 * 노드가 토큰을 드는 흉내. 승인 코드는 `grants` 에 둔 계정이 되고, 전달한 요청은 `serve` 가 답한다.
 * 접근이 꺼진 사용자(`off`)의 호출은 거절한다. `calls` 에는 `connected` 의 호출이 남지 않고 `nodeCalls` 에 남는다.
 */
export class FakeConnectedVault extends FakeSecretVault {
  readonly nodeCalls: Array<'oauthBegin' | 'oauthComplete' | 'refresh' | 'revoke' | 'forward' | 'mailVerify' | 'mailRead' | 'mailSubmit'> = [];
  readonly grants = new Map<string, { sub: string; email: string; scope: string; lasting?: boolean }>();
  readonly forwarded: FakeProviderRequest[] = [];
  readonly revoked: string[] = [];
  /** 다음 갱신이 이 말로 거절된다. */
  refuseRefresh: string | null = null;
  serve: (request: FakeProviderRequest) => { status: number; body?: string } = () => ({ status: 200, body: '{}' });
  private readonly begun = new Map<string, { userId: string; keyId: string }>();
  private made = 0;
  /** 네이버 편지함 흉내. `folder` 는 `INBOX` 나 `Sent Messages`, `raw` 는 RFC822. */
  mailbox: Array<{ folder: string; uid: number; raw: string }> = [];
  /** 로그인이 되는 계정 주소. null 이면 비밀번호를 거절한다. */
  mailIdentity: string | null = 'user@naver.com';
  readonly mailRequests: MailReadRequest[] = [];
  readonly submitted: Array<{ recipients: string[]; message: string }> = [];

  private mailAnswer(data: unknown = {}, extra: Partial<MailAnswer> = {}): MailAnswer {
    if (!this.mailIdentity) return { result: 'login_refused', data: Buffer.alloc(0) };
    return { result: 'ok', data: Buffer.isBuffer(data) ? data : Buffer.from(JSON.stringify(data)), ...extra };
  }

  private mailSearch(q: Extract<MailReadRequest, { action: 'search' }>): MailAnswer {
    const header = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'im').exec(raw)?.[1]?.trim() ?? '';
    const has = (raw: string, name: string, word?: string) => !word || header(raw, name).toLowerCase().includes(word.toLowerCase());
    const found = this.mailbox
      .filter((m) => m.folder === (q.mailbox ?? 'INBOX') && (!q.before_uid || m.uid < q.before_uid))
      .filter((m) => has(m.raw, 'From', q.from) && has(m.raw, 'Subject', q.subject) && (!q.since || new Date(header(m.raw, 'Date')).toISOString().slice(0, 10) >= q.since))
      .sort((a, b) => b.uid - a.uid);
    const page = found.slice(0, q.limit ?? 20);
    const messages = page.map((m) => ({ uid: m.uid, size: m.raw.length, headers: Buffer.from(`${m.raw.split('\r\n\r\n')[0]}\r\n\r\n`).toString('base64url') }));
    return this.mailAnswer({ uid_validity: 1, messages, next_uid: found.length > page.length ? page.at(-1)!.uid : null });
  }

  private allow(call: FakeConnectedVault['nodeCalls'][number], userId: string): void {
    this.nodeCalls.push(call);
    if (this.off.has(userId)) throw new VaultError('delegation_absent');
  }

  private oauth(userId: string, keyId: string): VaultRecord {
    return fakeRecord({ id: `fake-oauth-${++this.made}`, userId, keyId, kind: 'oauth' });
  }

  readonly connected: ConnectedVault = {
    oauthBegin: async (o) => {
      this.nodeCalls.push('oauthBegin');
      const state = `fake-node.${o.operatorState}`;
      this.begun.set(state, { userId: o.userId, keyId: o.keyId });
      const url = new URL('https://provider.example/consent');
      url.search = new URLSearchParams({ ...o.params, client_id: o.client.clientId, redirect_uri: o.client.redirectUri, state }).toString();
      return { authorizationUrl: url.toString(), state };
    },
    oauthComplete: async (o) => {
      this.allow('oauthComplete', o.userId);
      const flow = this.begun.get(o.state);
      const grant = this.grants.get(o.code);
      this.begun.delete(o.state);
      if (!flow || flow.userId !== o.userId) throw new VaultError('state_unknown');
      if (!grant) throw new VaultError('exchange_failed', true);
      const { sub, email, scope, lasting = true } = grant;
      return { record: this.oauth(o.userId, flow.keyId), public: { token: { scope }, id_token_claims: { sub, email }, has_refresh_token: lasting } };
    },
    refresh: async (o) => {
      this.allow('refresh', o.userId);
      const said = this.refuseRefresh;
      this.refuseRefresh = null;
      if (said) throw new VaultError('refresh_failed', true, said);
      return { record: this.oauth(o.userId, o.record.key_id), public: {} };
    },
    revoke: async (o) => {
      this.allow('revoke', o.userId);
      this.revoked.push(o.record.id);
    },
    forward: async (o) => {
      this.allow('forward', o.userId);
      const request = { method: o.method, url: o.url, headers: o.headers, body: Buffer.from(o.body).toString(), context: o.context, recordId: o.record.id };
      this.forwarded.push(request);
      const answer = this.serve(request);
      return { status: answer.status, headers: [['content-type', 'application/json']], body: Buffer.from(answer.body ?? '') };
    },
    mailVerify: async (o) => {
      this.allow('mailVerify', o.userId);
      return this.mailAnswer({ identity: this.mailIdentity });
    },
    mailRead: async (o) => {
      this.allow('mailRead', o.userId);
      this.mailRequests.push(o.request);
      if (!this.mailIdentity) return this.mailAnswer();
      const r = o.request;
      if (r.action === 'folders') return this.mailAnswer({ folders: [{ name: 'INBOX' }, { name: 'Sent Messages' }] });
      if (r.action === 'search') return this.mailSearch(r);
      const found = this.mailbox.find((m) => m.folder === r.mailbox && m.uid === r.uid);
      return found ? this.mailAnswer(Buffer.from(found.raw)) : { result: 'message_not_found', data: Buffer.alloc(0) };
    },
    mailSubmit: async (o) => {
      this.allow('mailSubmit', o.userId);
      this.submitted.push({ recipients: o.recipients, message: Buffer.from(o.message).toString() });
      return this.mailAnswer({}, { result: this.mailIdentity ? 'accepted' : 'login_refused', smtpCode: 250 });
    },
  };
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
