// RFC 9180 base 모드: DHKEM(X25519, HKDF-SHA256) · HKDF-SHA256 · ChaCha20-Poly1305. 한 번에 한 건만 봉한다.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  randomBytes,
  type KeyObject,
} from 'node:crypto';

const X25519_PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const X25519_SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const KEM_SUITE = Buffer.from('4b454d0020', 'hex');
const HPKE_SUITE = Buffer.from('48504b45002000010003', 'hex');

export const x25519Private = (raw: Uint8Array): KeyObject =>
  createPrivateKey({ key: Buffer.concat([X25519_PKCS8, raw]), format: 'der', type: 'pkcs8' });
const x25519Public = (raw: Uint8Array): KeyObject =>
  createPublicKey({ key: Buffer.concat([X25519_SPKI, raw]), format: 'der', type: 'spki' });
export const x25519PublicOf = (raw: Uint8Array): Buffer =>
  createPublicKey(x25519Private(raw)).export({ format: 'der', type: 'spki' }).subarray(-32);

const hmac = (key: Uint8Array, data: Uint8Array): Buffer => createHmac('sha256', key).update(data).digest();

const extract = (suite: Buffer, salt: Uint8Array, label: string, ikm: Uint8Array): Buffer =>
  hmac(salt, Buffer.concat([Buffer.from('HPKE-v1'), suite, Buffer.from(label), ikm]));

// 여기서 뽑는 길이는 모두 32 바이트 이하라 HKDF-Expand 는 한 블록이다.
const expand = (suite: Buffer, prk: Uint8Array, label: string, info: Uint8Array, length: number): Buffer => {
  const head = Buffer.alloc(2);
  head.writeUInt16BE(length);
  const data = Buffer.concat([head, Buffer.from('HPKE-v1'), suite, Buffer.from(label), info, Buffer.from([1])]);
  return hmac(prk, data).subarray(0, length);
};

function schedule(dh: Buffer, kemContext: Buffer, info: Uint8Array): { key: Buffer; nonce: Buffer } {
  const empty = Buffer.alloc(0);
  const eae = extract(KEM_SUITE, empty, 'eae_prk', dh);
  const shared = expand(KEM_SUITE, eae, 'shared_secret', kemContext, 32);
  const context = Buffer.concat([
    Buffer.from([0]),
    extract(HPKE_SUITE, empty, 'psk_id_hash', empty),
    extract(HPKE_SUITE, empty, 'info_hash', info),
  ]);
  const secret = extract(HPKE_SUITE, shared, 'secret', empty);
  return {
    key: expand(HPKE_SUITE, secret, 'key', context, 32),
    nonce: expand(HPKE_SUITE, secret, 'base_nonce', context, 12),
  };
}

export function hpkeSeal(recipient: Uint8Array, info: string, aad: string, plaintext: Uint8Array): { enc: Buffer; ct: Buffer } {
  const ephemeral = randomBytes(32);
  const enc = x25519PublicOf(ephemeral);
  const dh = diffieHellman({ privateKey: x25519Private(ephemeral), publicKey: x25519Public(recipient) });
  const { key, nonce } = schedule(dh, Buffer.concat([enc, recipient]), Buffer.from(info));
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad), { plaintextLength: plaintext.length });
  return { enc, ct: Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]) };
}

export function hpkeOpen(privateKey: Uint8Array, enc: Uint8Array, info: string, aad: string, ct: Uint8Array): Buffer {
  const dh = diffieHellman({ privateKey: x25519Private(privateKey), publicKey: x25519Public(enc) });
  const { key, nonce } = schedule(dh, Buffer.concat([enc, x25519PublicOf(privateKey)]), Buffer.from(info));
  const decipher = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const body = ct.subarray(0, ct.length - 16);
  decipher.setAAD(Buffer.from(aad), { plaintextLength: body.length });
  decipher.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([decipher.update(body), decipher.final()]);
}
