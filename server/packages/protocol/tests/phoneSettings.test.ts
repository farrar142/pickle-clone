import { describe, expect, it } from 'vitest';
import { loadPhoneSettings } from '../src/index.js';

const SIP = {
  PHONE_LINE: 'sip',
  PHONE_CARRIER: 'koreaaitel',
  PHONE_SIP_HOST: 'account.sip.test',
  PHONE_SIP_USERNAME: 'u',
  PHONE_SIP_PASSWORD: 'p',
  PHONE_SIP_NUMBER: '070-1234-5678',
  PHONE_SIP_PUBLIC_IP: '192.0.2.1',
  PHONE_SIP_ALLOWED_ADDRESSES: '198.51.100.0/24, 203.0.113.7',
  PHONE_NUMBER_HASH_KEY: 'k',
};

describe('전화 환경값', () => {
  it('값이 다 있으면 sip, 인증서가 없으면 발신만', () => {
    const s = loadPhoneSettings(SIP, true);
    expect(s.phoneLine).toBe('sip');
    expect(s.phoneSip).toMatchObject({ port: 5061, number: '07012345678', allowedAddresses: ['198.51.100.0/24', '203.0.113.7'], inboundTls: null, rtpPorts: '10000-10100' });
    expect(loadPhoneSettings({ ...SIP, PHONE_SIP_TLS_CERT: '/c', PHONE_SIP_TLS_KEY: '/k' }, true).phoneSip?.inboundTls).toEqual({ cert: '/c', key: '/k' });
  });

  it('필수 값이 빠지거나 틀리면 끄고 이름만 남긴다', () => {
    const s = loadPhoneSettings({ ...SIP, PHONE_SIP_PASSWORD: '', PHONE_SIP_NUMBER: '02-234-5678', PHONE_MONTHLY_MINUTES: '5o', PHONE_BILLING_ANCHOR: '2026-12-29' }, true);
    expect(s).toMatchObject({ phoneLine: 'off', phoneSip: null });
    expect(s.phoneInvalid.sort()).toEqual(['PHONE_BILLING_ANCHOR', 'PHONE_MONTHLY_MINUTES', 'PHONE_SIP_NUMBER', 'PHONE_SIP_PASSWORD']);
  });

  it('가짜 업체는 시험 허용이 있을 때만', () => {
    expect(loadPhoneSettings({ ...SIP, PHONE_CARRIER: 'fake' }, true).phoneInvalid).toEqual(['PHONE_CARRIER']);
    expect(loadPhoneSettings({ ...SIP, PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1' }, true).phoneLine).toBe('sip');
  });

  it('통화가 꺼져 있으면 off, 한도는 읽는다', () => {
    const s = loadPhoneSettings({ ...SIP, PHONE_MONTHLY_MINUTES: '10', PHONE_BILLING_ANCHOR: '2026-12-29T13:00:00+09:00' }, false);
    expect(s).toMatchObject({ phoneLine: 'off', phoneInvalid: [], phonePlan: { monthlyMinutes: 10, billingAnchor: new Date('2026-12-29T04:00:00Z') } });
  });
});
