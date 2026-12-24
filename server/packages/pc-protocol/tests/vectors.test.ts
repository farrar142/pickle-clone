import { createPublicKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as p from '../src/index.js';

// 앱(Kotlin)이 읽는 것과 같은 파일이다. 여기가 깨지면 서명하는 바이트가 바뀐 것이다.
const v = JSON.parse(readFileSync(new URL('../../../../schema/fixtures/pc/vectors.json', import.meta.url), 'utf8'));
const pc = p.parsePrivateKey(v.keys.pcPrivatePkcs8);
const phone = p.parsePrivateKey(v.keys.phonePrivatePkcs8);

describe('벡터', () => {
  it('열쇠 쌍이 맞는다', () => {
    expect(p.publicKeyText(createPublicKey(pc))).toBe(v.keys.pcPublicSpki);
    expect(p.publicKeyText(createPublicKey(phone))).toBe(v.keys.phonePublicSpki);
  });

  it('코드·HMAC', () => {
    const { pairing } = v;
    expect(p.normalizePairCode(pairing.typed)).toBe(pairing.code);
    expect(p.pairCodeHash(pairing.code)).toBe(pairing.codeHash);
    expect(p.pairPcMacMessage(v.keys.pcPublicSpki)).toBe(pairing.pcMacMessage);
    expect(p.pairMac(pairing.code, pairing.pcMacMessage)).toBe(pairing.pcMac);
    expect(p.pairPhoneMacMessage(pairing.claim)).toBe(pairing.phoneMacMessage);
    expect(p.pairMac(pairing.code, pairing.phoneMacMessage)).toBe(pairing.phoneMac);
  });

  it('PC 서명은 같은 값이 나온다', () => {
    const cases = [
      [p.pairMessage(v.pairing.codeHash, v.keys.pcPublicSpki), v.pairing.start],
      [p.pairPollMessage(v.connect.pcId, v.pairing.poll.timestamp), v.pairing.poll],
      [p.connectMessage(v.connect.pcId, v.connect.nonce), v.connect],
    ] as const;
    for (const [message, vector] of cases) {
      expect(message).toBe(vector.message);
      expect(p.signByPc(pc, message)).toBe(vector.signature);
      expect(p.verifyByPc(v.keys.pcPublicSpki, message, vector.signature)).toBe(true);
      expect(p.verifyByPc(v.keys.pcPublicSpki, `${message} `, vector.signature)).toBe(false);
    }
  });

  it('승인: 입력의 꼴·해시·서명', () => {
    expect(phone.asymmetricKeyType).toBe('ec');
    for (const a of v.approvals) {
      expect(p.canonicalJson(a.input), a.name).toBe(a.canonicalInput);
      expect(p.checkPcInput(a.statement.tool, a.input), a.name).toBeNull();
      expect(p.inputHash(a.input), a.name).toBe(a.statement.inputHash);
      expect(p.approvalMessage(a.statement), a.name).toBe(a.message);
      expect(p.verifyByPhone(v.keys.phonePublicSpki, a.message, a.signature), a.name).toBe(true);
      expect(p.verifyByPhone(v.keys.otherPhonePublicSpki, a.message, a.signature), a.name).toBe(false);
    }
  });

  it('승인: 다른 PC·해시·순번·난수·만료·폴더에는 맞지 않는다', () => {
    const { statement, signature } = v.approvals[0];
    for (const change of [{ pcId: 'other' }, { inputHash: p.inputHash({ command: 'other' }) }, { seq: 2 }, { nonce: 'other' }, { expiresAt: statement.expiresAt + 1 }, { folder: 'D:\\' }]) {
      expect(p.verifyByPhone(v.keys.phonePublicSpki, p.approvalMessage({ ...statement, ...change }), signature)).toBe(false);
    }
  });

  it('상한', () => {
    expect(p.capMessage(v.cap.cap)).toBe(v.cap.message);
    expect(p.isSignedCap(v.cap)).toBe(true);
    expect(p.verifyByPhone(v.keys.phonePublicSpki, v.cap.message, v.cap.signature)).toBe(true);
    for (const c of v.levels) expect(p.effectiveLevel(c), c.name).toBe(c.expected);
  });
});

describe('화면 벡터', () => {
  const { screen } = v;
  it.each<[string, (s: never) => string, Array<{ statement: never; message: string; signature: string }>]>([
    ['프로그램 허락', p.appGrantMessage, screen.appGrants],
    ['보내기 전', p.screenActMessage, screen.acts],
  ])('%s: 서명 글과 서명', (_, build, cases) => {
    for (const c of cases) {
      expect(build(c.statement)).toBe(c.message);
      expect(p.verifyByPhone(v.keys.phonePublicSpki, c.message, c.signature)).toBe(true);
    }
  });

  it('신원의 appId, 입력 해시, 거두기의 PC 서명', () => {
    for (const g of screen.appGrants) expect(p.appId(g.statement.card.app)).toBe(g.appId);
    for (const a of screen.acts) expect(p.inputHash(a.input)).toBe(a.statement.inputHash);
    const { revoke } = screen;
    expect(p.appRevokeMessage(revoke.pcId, revoke.appId, revoke.nonce)).toBe(revoke.message);
    expect(p.signByPc(pc, revoke.message)).toBe(revoke.signature);
  });
});
