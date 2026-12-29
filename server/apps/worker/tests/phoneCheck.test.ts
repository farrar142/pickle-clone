import { describe, expect, it } from 'vitest';
import { checkPhone, type PhoneCheckDeps } from '../src/voice/phoneCheck.js';

const sip = { carrier: 'koreaaitel' as const, host: 'secret.test', port: 5061, username: 'u', password: 'p', number: '07000000000', publicIp: '192.0.2.1',
  allowedAddresses: ['192.0.2.2'], mediaAddresses: [], inboundTls: null, rtpPorts: '10000-10100', numberHashKey: 'k' };
const trunk = { name: 'pickle-outbound', address: 'secret.test:5061', numbers: ['07000000000'] };

function deps(over: { sip?: typeof sip | { inboundTls: { cert: string; key: string } } | null; trunks?: unknown[]; rules?: unknown[] } = {}): PhoneCheckDeps {
  return {
    settings: {
      phoneSip: over.sip === null ? null : { ...sip, ...over.sip },
      phonePlan: { monthlyMinutes: 50, perDay: 3, planName: '요금제', billingAnchor: null, lines: 2 },
      phoneInvalid: over.sip === null ? ['PHONE_SIP_HOST'] : [],
    },
    sip: {
      listSipOutboundTrunk: async () => (over.trunks ?? [trunk]) as never,
      listSipDispatchRule: async () => (over.rules ?? []) as never,
    },
    minutesLeft: async () => 42,
  };
}

describe('실제 전화 확인', () => {
  it('발신만 켠 배포는 트렁크와 장부를 보고 남은 분을 알린다', async () => {
    const result = await checkPhone(deps());
    expect(result.ok).toBe(true);
    expect(result.lines.join('\n')).toContain('남은 발신 42분 / 50분 (요금제)');
    expect(result.lines.join('\n')).not.toMatch(/secret|070|192\.0/);
  });

  it('트렁크가 없거나 지금 값과 다르면 실패한다', async () => {
    expect((await checkPhone(deps({ trunks: [] }))).ok).toBe(false);
    expect((await checkPhone(deps({ trunks: [{ ...trunk, address: 'old.test:5061' }] }))).ok).toBe(false);
  });

  it('걸어 온 전화를 켰으면 dispatch rule 이 있어야 한다', async () => {
    const inbound = { inboundTls: { cert: 'c', key: 'k' } };
    expect((await checkPhone(deps({ sip: inbound }))).ok).toBe(false);
    expect((await checkPhone(deps({ sip: inbound, rules: [{}] }))).ok).toBe(true);
  });

  it('답이 없는 조회는 시간 제한으로 실패하고 나머지를 이어 본다', async () => {
    const hung = deps();
    hung.sip.listSipOutboundTrunk = () => new Promise(() => {});
    const result = await checkPhone({ ...hung, timeoutMs: 1 });
    expect(result.ok).toBe(false);
    expect(result.lines.join('\n')).toContain('남은 발신');
  });

  it('떠 있는 설정이 sip 이 아니면 빠진 이름만 알린다', async () => {
    const result = await checkPhone(deps({ sip: null }));
    expect(result).toMatchObject({ ok: false });
    expect(result.lines.join('\n')).toContain('PHONE_SIP_HOST');
  });
});
