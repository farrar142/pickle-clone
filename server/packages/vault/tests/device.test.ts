import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  b64u,
  deviceKeys,
  hpkeOpen,
  hpkeSeal,
  logBuckets,
  logPrefix,
  openSigned,
  sealRecord,
  signed,
  unb64u,
  x25519PublicOf,
  type Signed,
} from '../src/testing/index.js';

describe('HPKE', () => {
  it('봉한 것을 열고, aad 가 다르면 열지 않는다', () => {
    const key = randomBytes(32);
    const { enc, ct } = hpkeSeal(x25519PublicOf(key), 'info', 'aad', Buffer.from('fake-value'));
    expect(hpkeOpen(key, enc, 'info', 'aad', ct).toString()).toBe('fake-value');
    expect(() => hpkeOpen(key, enc, 'info', 'other', ct)).toThrow();
  });
});

// 업스트림 고정 커밋의 protocol/vectors.json. 저장소에 옮겨 적지 않으므로 deploy/vault-node/test.sh 가 받아 둔 때만 돈다.
const vectors = process.env.UPSTREAM_VECTORS;

describe.runIf(vectors)('업스트림 벡터', () => {
  const v = () => JSON.parse(readFileSync(vectors!, 'utf8'));
  const keys = () => deviceKeys(unb64u(v().keys.master_key));

  it('키 파생', () => {
    const k = keys();
    expect({
      sign_seed: b64u(k.signSeed),
      sign_pk: b64u(k.signPk),
      log_private: b64u(k.logPrivate),
      log_pk: b64u(k.logPk),
      user_key: b64u(k.userKey),
      key_id: k.keyId,
      name_key: b64u(k.nameKey),
    }).toEqual({ ...v().keys, master_key: undefined });
  });

  it('명령 서명과 봉투', () => {
    const { command } = v();
    for (const c of command.cases) {
      const own = signed(keys(), command.signed_context_text, Buffer.from(c.payload_text));
      expect(own.sig).toBe(c.sig);
      const opened = hpkeOpen(unb64u(command.node_seal_private), unb64u(c.envelope.enc), command.info_text, command.aad_text, unb64u(c.envelope.ct));
      expect(opened.toString()).toBe(c.signed_text);
    }
  });

  it('목록 요청 서명과 목록 서명 확인', () => {
    const { list } = v();
    for (const c of list.cases) {
      expect(signed(keys(), list.request_context_text, Buffer.from(c.request.body_text))).toEqual(c.request.signed);
      const statement: Signed = c.statement.signed;
      expect(() => openSigned(unb64u(list.node), list.statement_context_text, statement)).not.toThrow();
    }
  });

  it('기록 이름 공간', () => {
    const { log } = v();
    expect(logPrefix(log.key_id)).toBe(log.prefix);
    const one = log.buckets.find((b: { log: { buckets: number } }) => b.log.buckets === 1);
    expect(logBuckets(one.log.name)).toEqual({ numbered: one.bucket, hashed: one.hashed_bucket });
  });

  it('저장 기록', () => {
    for (const c of v().record.cases) {
      const sealed = sealRecord({ userKey: unb64u(c.user_key), id: unb64u(c.id), nonce: unb64u(c.nonce), userId: c.user_id, keyId: c.key_id, kind: c.kind, plaintext: unb64u(c.plaintext) });
      if (c.record.provider === 'vault') expect(sealed).toEqual(c.record);
    }
  });
});
