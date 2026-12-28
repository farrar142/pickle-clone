import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkPhoneNumber, isPhoneDevClock, isPhoneNight } from '../src/index.js';

const NIGHT = new Date('2026-12-23T14:00:00Z'); // 서울 23:00
const fake = { PHONE_CARRIER: 'fake', PHONE_FAKE_ALLOW: '1' };

function use(env: Record<string, string>) {
  for (const key of ['PHONE_CARRIER', 'PHONE_FAKE_ALLOW', 'DEV_CLOCK_ALLOW']) vi.stubEnv(key, env[key] ?? '');
}
const allowed = () => checkPhoneNumber('02-0000-0011', 'user').ok;

afterEach(() => vi.unstubAllEnvs());

describe('가짜 상대에서만 열리는 것', () => {
  it('가짜 번호는 가짜 상대에서, 밤·통수 풀기는 그 위의 시험 시계에서만', () => {
    use({ ...fake, DEV_CLOCK_ALLOW: '1' });
    expect([allowed(), isPhoneNight(NIGHT), isPhoneDevClock()]).toEqual([true, false, true]);
    use(fake);
    expect([allowed(), isPhoneNight(NIGHT), isPhoneDevClock()]).toEqual([true, true, false]);
  });

  it.each<[string, Record<string, string>]>([
    ['운영 기본', {}],
    ['진짜 업체', { PHONE_CARRIER: 'koreaaitel', PHONE_FAKE_ALLOW: '1', DEV_CLOCK_ALLOW: '1' }],
    ['허락 없는 fake', { PHONE_CARRIER: 'fake', DEV_CLOCK_ALLOW: '1' }],
    ['시계만', { DEV_CLOCK_ALLOW: '1' }],
  ])('%s: 열리지 않는다', (_, env) => {
    use(env);
    expect([allowed(), isPhoneNight(NIGHT), isPhoneDevClock()]).toEqual([false, true, false]);
  });
});
