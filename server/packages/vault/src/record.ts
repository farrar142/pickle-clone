/** 노드의 암호문 기록(업스트림 `docs/protocol.md` 「The credential record」). 서버는 `ct` 를 열지 못한다. */
export interface VaultRecord {
  v: 1;
  id: string;
  user_id: string;
  key_id: string;
  custody: 'enclave';
  /** `oauth` 는 노드가 제공자에게서 받은 토큰, `app_password` 는 노드만 여는 메일 비밀번호다. 둘 다 `release` 로 꺼낼 수 없다. */
  kind: 'vault_password' | 'vault_totp' | 'vault_card' | 'vault_secret' | 'oauth' | 'app_password';
  provider: 'vault' | 'naver_mail';
  nonce: string;
  ct: string;
}

/** 노드 `vault/release` 의 `field`. 로그인 비밀번호는 `vault_secret` 이라 `value` 다(명세 §5). */
export type ReleaseField = 'value' | 'totp' | 'card_number' | 'card_cvc';

/** `vault_fill` 의 `field`(명세 §5 「칸 제한」). */
export type FillField = 'password' | 'value' | 'totp' | 'card_number' | 'card_cvc';

/** 기기가 서명하거나 노드가 서명한 본문(b64u). */
export interface SignedMessage {
  body: string;
  sig: string;
}

/** 노드에 봉인한 명령. */
export interface CommandEnvelope {
  v: 4;
  node: string;
  enc: string;
  ct: string;
}

/** 노드 `attestation` 의 답. */
export interface VaultNodeInfo {
  v: 4;
  platform: string;
  node: string;
  release: string;
  document: string;
}
