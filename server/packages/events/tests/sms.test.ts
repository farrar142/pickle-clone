import { describe, expect, it, vi } from 'vitest';
import { loadSmsConfig, sendSms, smsSenderDaysLeft, stubSmsSender } from '../src/sms.js';

const ON = { SMS_PROVIDER: 'stub', PHONEBOOK_KEY: 'k'.repeat(32) };

describe('문자 발송', () => {
  it('설정이 없거나 모르는 값이면 끈다', () => {
    expect(loadSmsConfig({})).toBeNull();
    expect(loadSmsConfig({ SMS_PROVIDER: 'stub' })).toBeNull();
    expect(loadSmsConfig({ PHONEBOOK_KEY: ON.PHONEBOOK_KEY })).toBeNull();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(loadSmsConfig({ ...ON, SMS_PROVIDER: 'nope' })).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });

  it('상한은 비우면 100·1000 이고 적으면 그 값이다', () => {
    expect(loadSmsConfig({ ...ON, SMS_DAILY_CAP: '', SMS_MONTHLY_CAP: ' ' })).toEqual({ provider: 'stub', dailyCap: 100, monthlyCap: 1000, countries: ['82'] });
    expect(loadSmsConfig({ ...ON, SMS_DAILY_CAP: '7', SMS_MONTHLY_CAP: '0' })).toEqual({ provider: 'stub', dailyCap: 7, monthlyCap: 0, countries: ['82'] });
    expect(() => loadSmsConfig({ ...ON, SMS_DAILY_CAP: 'many' })).toThrow('SMS_DAILY_CAP');
  });

  it('발신번호 만료까지 남은 날', () => {
    const now = Date.parse('2027-01-01T00:00:00Z');
    expect(smsSenderDaysLeft({ ...ON, SMS_SENDER_EXPIRES: '2027-01-11' }, now)).toBe(10);
    expect(smsSenderDaysLeft(ON, now)).toBeNull();
    expect(smsSenderDaysLeft({ SMS_SENDER_EXPIRES: '2027-01-11' }, now)).toBeNull();
  });

  it('스텁은 끝 네 자리와 코드만 로그에 남긴다', async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((...a) => void lines.push(a.join(' ')));
    expect(await stubSmsSender.send('01000001234', '[Pickle] 인증 코드 654321. 5분 안에')).toMatchObject({ ok: true });
    log.mockRestore();
    expect(lines).toEqual([JSON.stringify({ event: 'sms_stub', last4: '1234', code: '654321' })]);
  });

  it('던지거나 시간이 넘으면 업체 장애다', async () => {
    expect(await sendSms({ send: async () => Promise.reject(new Error('boom')) }, '01000001234', 't')).toEqual({ ok: false, error: 'unavailable' });
    expect(await sendSms({ send: () => new Promise(() => {}) }, '01000001234', 't', 1)).toEqual({ ok: false, error: 'unavailable' });
  });
});
