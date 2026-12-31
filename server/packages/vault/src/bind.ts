// 앱이 `sign_pk` 의 개인 키(Ed25519)로 서명하는 바이트. 앱(#233)과 같은 벡터를 본다: schema/fixtures/vault/bind.json
import { createPublicKey, verify } from 'node:crypto';

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

const bytes = (text: string): Uint8Array => Buffer.from(text, 'utf8');

export interface ItemBinding {
  userId: string;
  /** 비밀번호·값 기록 id, 있으면 2단계 키 기록 id 를 뒤에. */
  recordIds: string[];
  /** 로그인은 `[site]`, 비밀 정보는 저장한 순서의 `sites`. */
  sites: string[];
  allowPlain: boolean;
}

export const itemBindBytes = (b: ItemBinding): Uint8Array =>
  bytes(`pickle.vault.v1.item\n${JSON.stringify([b.userId, b.recordIds, b.sites, b.allowPlain])}`);

export interface CardSiteBinding {
  userId: string;
  recordId: string;
  /** 맨 위 문서부터 값을 넣을 프레임까지의 호스트(카드에 보이는 문자열 그대로). */
  chain: string[];
}

export const cardSiteBindBytes = (b: CardSiteBinding): Uint8Array =>
  bytes(JSON.stringify(['pickle.vault.v1.card-site', b.userId, b.recordId, b.chain]));

/** 저장한 로그인을 같은 서비스의 다른 사이트에 넣어도 된다는 확인(21 §9). 카드의 확인과 서로 돌려쓰지 못하게 이름을 가른다. */
export const itemSiteBindBytes = (b: CardSiteBinding): Uint8Array =>
  bytes(JSON.stringify(['pickle.vault.v1.item-site', b.userId, b.recordId, b.chain]));

export interface KeyRegistration {
  userId: string;
  challenge: string;
  signPk: string;
  logPk: string;
}

export const keyProofBytes = (r: KeyRegistration): Uint8Array =>
  bytes(`pickle.vault.v1.register\n${JSON.stringify([r.userId, r.challenge, r.signPk, r.logPk])}`);

/** `signPk`·`sig` 는 b64u. 형식이 틀려도 던지지 않고 거짓. */
export function verifyVaultSignature(signPk: string, message: Uint8Array, sig: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI, Buffer.from(signPk, 'base64url')]), format: 'der', type: 'spki' });
    return verify(null, message, key, Buffer.from(sig, 'base64url'));
  } catch {
    return false;
  }
}
