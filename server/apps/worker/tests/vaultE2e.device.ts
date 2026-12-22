/** e2e 의 시험용 기기: 앱이 하는 호출만 api 에 보낸다(명세 §4·§8). 받은 답과 WS 프레임을 모두 남긴다. */
import { randomBytes, randomUUID } from 'node:crypto';
import { cardSiteBindBytes, itemBindBytes, keyProofBytes, type CommandEnvelope, type VaultNodeInfo } from '@pickle/vault';
import { b64u, commandEnvelope, deviceKeys, openSigned, sealRecord, secretPlaintext, signed, unb64u, type NodeIdentity, type Signed } from '@pickle/vault/testing';
import type { Stack } from './vaultE2e.stack.js';

export interface Frame {
  type: string;
  payload: Record<string, unknown>;
}

type VaultForm = 'login' | 'access' | 'card' | 'code' | 'secret' | 'card_site';
interface CardState {
  requestId: string;
  form: VaultForm;
  site: string | null;
  recordId?: string;
  chain?: string[];
  cardLast4?: string;
  purchase?: { title: string; lines: string[] } | null;
}

export async function createDevice(stack: Stack) {
  const { userId, token } = await stack.newUser();
  const keys = deviceKeys(randomBytes(32));
  /** api 에서 받은 것 전부. */
  const received: string[] = [];

  async function call<T>(method: 'GET' | 'POST', path: string, payload?: object): Promise<T> {
    const res = await fetch(`${stack.apiUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    });
    const text = await res.text();
    received.push(text);
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
    return JSON.parse(text) as T;
  }

  // Node 의 WebSocket 은 둘째 인자로 헤더를 받는다(타입에는 없다).
  const Socket = WebSocket as unknown as new (url: string, o: object) => WebSocket;
  const ws = new Socket(`${stack.apiUrl.replace('http', 'ws')}/v1/ws?after=0`, { headers: { authorization: `Bearer ${token}` } });
  const frames: Frame[] = [];
  let wake = () => {};
  ws.addEventListener('message', (e) => {
    const text = String(e.data);
    received.push(text);
    frames.push(JSON.parse(text) as Frame);
    wake();
  });

  /** `from` 번째 뒤의 프레임에서 맞는 것이 올 때까지 사건으로 기다린다. */
  async function frame(from: number, match: (f: Frame) => boolean): Promise<Frame> {
    for (;;) {
      const found = frames.slice(from).find(match);
      if (found) return found;
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  }
  await frame(0, (f) => f.type === 'hello');

  async function node(): Promise<NodeIdentity> {
    const { nodes } = await call<{ nodes: VaultNodeInfo[] }>('GET', '/v1/vault/nodes');
    const info = nodes[0]!;
    const document = JSON.parse(unb64u(info.document).toString()) as { platform: string; binding: string };
    const binding = JSON.parse(unb64u(document.binding).toString()) as { sign: string; seal: string };
    if (binding.sign !== info.node) throw new Error('증명 문서의 노드가 다르다');
    return { node: binding.sign, sealPk: unb64u(binding.seal) };
  }

  /** 노드가 마지막으로 답한 지금 설정. 앱처럼 다음 `set` 의 `seen` 에 붙인다. */
  let setting: unknown = null;

  /** 노드에 서명한 명령을 보내고, 그 노드가 서명한 답을 확인한다. */
  async function command(fields: Record<string, unknown>) {
    const to = await node();
    const { challenge } = await call<{ challenge: string }>('POST', `/v1/vault/nodes/${to.node}/challenge`, {});
    const envelope = commandEnvelope(keys, to, { v: 4, user_id: userId, node: to.node, challenge, nonce: b64u(randomBytes(16)), sign_pk: b64u(keys.signPk), ...fields }) as CommandEnvelope;
    const { reply } = await call<{ reply: Signed }>('POST', `/v1/vault/nodes/${to.node}/commands`, { envelope });
    const said = openSigned<{ ok: boolean; code: string; setting: unknown }>(unb64u(to.node), 'pickle.secure.v4.reply\n', reply);
    if (!said.ok) throw new Error(`노드가 거절했다: ${said.code}`);
    setting = said.setting;
  }

  const sign = (bytes: Uint8Array) => signed(keys, '', bytes).sig;

  async function cardState(from: number, form: VaultForm): Promise<CardState> {
    const f = await frame(from, (f) => f.type === 'card.created' && f.payload.bundleRef === 'vault-card@1' && (f.payload.state as { form: string }).form === form);
    return f.payload.state as CardState;
  }

  return {
    userId,
    keys,
    received,
    frames,
    frame,
    call,

    async register() {
      const { challenge } = await call<{ challenge: string }>('POST', '/v1/vault/key/challenge', {});
      const pk = { signPk: b64u(keys.signPk), logPk: b64u(keys.logPk) };
      await call('POST', '/v1/vault/key', { ...pk, challenge, proof: sign(keyProofBytes({ userId, challenge, ...pk })) });
    },

    turnOn: () => command({ type: 'set', log_pk: b64u(keys.logPk), user_key: b64u(keys.userKey), seen: setting, days: 30, first_gen: randomBytes(6).readUIntBE(0, 6) + 1 }),
    turnOff: () => command({ type: 'off', log_pk: b64u(keys.logPk), name_key: b64u(keys.nameKey), first_gen: randomBytes(6).readUIntBE(0, 6) + 1 }),
    accessUntil: async () => (await call<{ access: { until: string | null } }>('GET', '/v1/vault')).access.until,

    say(text: string): number {
      const from = frames.length;
      ws.send(JSON.stringify({ type: 'message.send', payload: { clientId: randomUUID(), text } }));
      return from;
    },

    /** 입력 카드가 뜰 때까지 기다려 그 상태를 돌려준다. */
    cardState,
    inputCard: async (from: number, form: VaultForm) => (await cardState(from, form)).requestId,

    /** 결제 수단 카드의 「저장」. 번호·CVC 만 암호문에 넣는다. */
    async saveCard(requestId: string, card: { number: string; expiry: string; cvc: string; holder: string }) {
      const plaintext = Buffer.from(JSON.stringify({ number: card.number, cvc: card.cvc }));
      const record = sealRecord({ userKey: keys.userKey, userId, keyId: keys.keyId, kind: 'vault_card', plaintext });
      await call('POST', `/v1/vault/requests/${requestId}/complete`, { kind: 'card', record, card: { last4: card.number.slice(-4), exp: card.expiry, holder: card.holder } });
    },

    /** 인증번호의 「확인」: 접근을 늘리고 노드에 맡긴 뒤 api 에는 id 만 답한다. */
    async handOver(requestId: string, site: string, value: string): Promise<string> {
      const id = b64u(randomBytes(16));
      await command({ type: 'renew', log_pk: b64u(keys.logPk), user_key: b64u(keys.userKey) });
      await command({ type: 'deposit', one_time: { id, name: `ONCE_${randomBytes(4).toString('hex').toUpperCase()}`, sites: [site], value } });
      await call('POST', `/v1/vault/requests/${requestId}/complete`, { oneTimeId: id });
      return id;
    },

    /** 「이곳에 넣기」: 카드에 보인 호스트를 그대로 서명한다. */
    confirmCardSite: (card: { requestId: string; recordId?: string; chain?: string[] }) =>
      call('POST', `/v1/vault/requests/${card.requestId}/complete`, { bind: sign(cardSiteBindBytes({ userId, recordId: card.recordId!, chain: card.chain! })) }),

    /** 허락 카드의 첫 버튼(지금 하려는 행동)을 누른다. */
    async pressPermission(from: number): Promise<void> {
      const f = await frame(from, (f) => f.type === 'card.created' && f.payload.bundleRef === 'permission-card@1');
      const { requestId, options } = f.payload.state as { requestId: string; options: Array<{ id: string }> };
      ws.send(JSON.stringify({ type: 'permission.answer', payload: { requestId, optionId: options[0]!.id } }));
    },

    /** 「넣지 않기」·✕. */
    dismiss: (requestId: string) => call('POST', `/v1/vault/requests/${requestId}/dismiss`, { reason: 'closed' }),

    /** 로그인 카드에 입력하고 저장한다. 값은 여기서 암호화돼 나간다. */
    async saveLogin(requestId: string, o: { site: string; username: string; password: string }) {
      const record = sealRecord({ userKey: keys.userKey, userId, keyId: keys.keyId, kind: 'vault_secret', plaintext: secretPlaintext(o.password, `LOGIN_${randomBytes(4).toString('hex').toUpperCase()}`, [o.site]) });
      const bind = sign(itemBindBytes({ userId, recordIds: [record.id], sites: [o.site], allowPlain: false }));
      await call('POST', `/v1/vault/requests/${requestId}/complete`, { kind: 'login', site: o.site, username: o.username, record, bind });
    },

    completeAccess: (requestId: string) => call('POST', `/v1/vault/requests/${requestId}/complete`, {}),

    /** 작업 카드가 끝날 때까지 기다려, 성공이 아니면 던진다. */
    async succeeded(from: number): Promise<void> {
      const end = await frame(from, (f) => f.type === 'card.patch' && /"(succeeded|failed)"/.test(JSON.stringify(f.payload)));
      if (!JSON.stringify(end.payload).includes('"succeeded"')) throw new Error(`작업이 실패했다: ${JSON.stringify(end.payload)}`);
    },

    close: () => ws.close(),
  };
}

export type Device = Awaited<ReturnType<typeof createDevice>>;
