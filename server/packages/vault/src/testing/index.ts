// 시험에서 기기 노릇을 하는 클라이언트. 프로토콜 형식 4.
import { createCipheriv, createHash, createHmac, createPrivateKey, createPublicKey, hkdfSync, randomBytes, sign, verify } from 'node:crypto';
import { hpkeOpen, hpkeSeal, x25519PublicOf } from '../hpke.js';
import type { VaultRecord } from '../record.js';

export { hpkeOpen, hpkeSeal, x25519PublicOf } from '../hpke.js';
export { logBuckets, logPrefix } from '../logNames.js';
export * from './fakes.js';

const ED25519_PKCS8 = Buffer.from('302e020100300506032b657004220420', 'hex');
const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

export const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
export const unb64u = (text: string): Buffer => Buffer.from(text, 'base64url');
const sha256 = (data: Uint8Array | string): Buffer => createHash('sha256').update(data).digest();
const derive = (ikm: Uint8Array, info: string): Buffer => Buffer.from(hkdfSync('sha256', ikm, Buffer.alloc(0), info, 32));

export interface DeviceKeys {
  signSeed: Buffer;
  signPk: Buffer;
  logPrivate: Buffer;
  logPk: Buffer;
  userKey: Buffer;
  keyId: string;
  nameKey: Buffer;
}

const ed25519Private = (seed: Uint8Array) =>
  createPrivateKey({ key: Buffer.concat([ED25519_PKCS8, seed]), format: 'der', type: 'pkcs8' });

export function deviceKeys(masterKey: Uint8Array): DeviceKeys {
  const signSeed = derive(masterKey, 'pickle.secure.v1.sign');
  const signPk = createPublicKey(ed25519Private(signSeed)).export({ format: 'der', type: 'spki' }).subarray(-32);
  const logPrivate = derive(masterKey, 'pickle.secure.v1.log');
  const userKey = derive(masterKey, 'pickle.secure.v1.user-key');
  return {
    signSeed,
    signPk,
    logPrivate,
    logPk: x25519PublicOf(logPrivate),
    userKey,
    keyId: sha256(signPk).subarray(0, 8).toString('hex'),
    nameKey: derive(userKey, 'pickle.secure.v4.log-name'),
  };
}

export interface Signed {
  body: string;
  sig: string;
}

export function signed(keys: DeviceKeys, context: string, payload: Uint8Array): Signed {
  const sig = sign(null, Buffer.concat([Buffer.from(context), payload]), ed25519Private(keys.signSeed));
  return { body: b64u(payload), sig: b64u(sig) };
}

/** node 가 서명한 답·목록을 확인하고 본문을 읽는다. */
export function openSigned<T>(nodeSignPk: Uint8Array, context: string, message: Signed): T {
  const body = unb64u(message.body);
  const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, nodeSignPk]), format: 'der', type: 'spki' });
  if (!verify(null, Buffer.concat([Buffer.from(context), body]), key, unb64u(message.sig))) {
    throw new Error(`서명이 맞지 않습니다: ${context.trim()}`);
  }
  return JSON.parse(body.toString()) as T;
}

export interface NodeIdentity {
  /** 명령이 가리키는 node 이름 = 서명 공개키 */
  node: string;
  sealPk: Buffer;
}

export function commandEnvelope(keys: DeviceKeys, node: NodeIdentity, command: Record<string, unknown>) {
  const payload = Buffer.from(JSON.stringify(command));
  const { body, sig } = signed(keys, 'pickle.secure.v4.command\n', payload);
  const sealed = hpkeSeal(node.sealPk, 'pickle.secure.v4.command', node.node, Buffer.from(JSON.stringify({ payload: body, sig })));
  return { v: 4, node: node.node, enc: b64u(sealed.enc), ct: b64u(sealed.ct) };
}

export function setCommand(keys: DeviceKeys, node: NodeIdentity, userId: string, challenge: string) {
  return commandEnvelope(keys, node, {
    v: 4,
    type: 'set',
    user_id: userId,
    node: node.node,
    challenge,
    nonce: b64u(randomBytes(16)),
    sign_pk: b64u(keys.signPk),
    log_pk: b64u(keys.logPk),
    user_key: b64u(keys.userKey),
    seen: null,
    days: 30,
    first_gen: randomBytes(6).readUIntBE(0, 6) + 1,
  });
}

export function listRequest(keys: DeviceKeys, family: 's' | 'e'): { request: Signed; nonce: string } {
  const nonce = b64u(randomBytes(16));
  const body = { v: 4, type: 'list_request', nonce, sign_pk: b64u(keys.signPk), family, after: '', until_ms: 0, max_names: 1000 };
  return { request: signed(keys, 'pickle.secure.v4.list-request\n', Buffer.from(JSON.stringify(body))), nonce };
}

/** 봉인해 돌려받은 값. `privateKey` 는 요청의 `seal_to` 짝이다. */
export function openReleased(
  privateKey: Uint8Array,
  sealed: { enc: string; ct: string },
  at: { userId: string; recordId: string; field: string; origin: string },
): string {
  const aad = `${at.userId}\n${at.recordId}\n${at.field}\n${at.origin}`;
  return hpkeOpen(privateKey, unb64u(sealed.enc), 'pickle.secure.v4.vault-release', aad, unb64u(sealed.ct)).toString();
}

/** 객체 이름의 꼬리표가 이 계정 키의 것이고 본문이 이름의 해시와 맞는지 본다. */
export function verifyLogName(keys: DeviceKeys, name: string, content: Uint8Array): void {
  const cut = name.lastIndexOf('.');
  const front = name.slice(0, cut);
  const tag = b64u(createHmac('sha256', keys.nameKey).update(`pickle.secure.v4.log-name\n${front}`).digest());
  if (name.slice(cut + 1) !== tag) throw new Error('기록 이름의 꼬리표가 맞지 않습니다');
  if (front.slice(front.lastIndexOf('.') + 1) !== b64u(sha256(content))) throw new Error('기록 본문의 해시가 이름과 다릅니다');
}

export function openLogBody<T>(keys: DeviceKeys, content: Uint8Array): T {
  const bytes = Buffer.from(content);
  return JSON.parse(hpkeOpen(keys.logPrivate, bytes.subarray(0, 32), 'pickle.secure.v4.log-body', '', bytes.subarray(32)).toString()) as T;
}

/** 기기가 저장할 때 만드는 기록(업스트림 「The credential record」). */
export function sealRecord(o: {
  userKey: Uint8Array;
  userId: string;
  keyId: string;
  kind: VaultRecord['kind'];
  plaintext: Uint8Array;
  id?: Uint8Array;
  nonce?: Uint8Array;
}): VaultRecord {
  const idBytes = o.id ?? randomBytes(16);
  const nonce = o.nonce ?? randomBytes(12);
  const id = b64u(idBytes);
  const key = Buffer.from(hkdfSync('sha256', o.userKey, idBytes, 'pickle.secure.v1.record', 32));
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(['pickle.secure.v1.record', '1', id, o.userId, o.keyId, 'enclave', o.kind, 'vault'].join('\n')), { plaintextLength: o.plaintext.length });
  const ct = Buffer.concat([cipher.update(o.plaintext), cipher.final(), cipher.getAuthTag()]);
  return { v: 1, id, user_id: o.userId, key_id: o.keyId, custody: 'enclave', kind: o.kind, provider: 'vault', nonce: b64u(nonce), ct: b64u(ct) };
}

const PADDED_BYTES = [256, 512, 1024, 2048, 4096, 8192, 12_272];

/** `vault_secret` 의 평문. 앱처럼 길이가 정한 단계 중 하나가 되게 `pad` 를 붙인다. */
export function secretPlaintext(value: string, name: string, sites: string[]): Buffer {
  const written = (pad: number) => Buffer.from(JSON.stringify({ value, name, sites, source: 'device', pad: '.'.repeat(pad) }));
  const unpadded = written(0).length;
  const padded = PADDED_BYTES.find((n) => n >= unpadded);
  if (!padded) throw new Error('값이 너무 길다');
  return written(padded - unpadded);
}
