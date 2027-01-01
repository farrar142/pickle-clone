import { describe, expect, it } from 'vitest';
import { dropStubs } from '../src/stubGuard.js';

describe('배포 이미지의 스텁', () => {
  const env = () => ({ NODE_ENV: 'production', FINANCE_PROVIDER: 'stub', ROUTE_PROVIDER: 'tmap', SMS_PROVIDER: 'stub' }) as Record<string, string | undefined>;

  it('허용 값이 없으면 끄고, 진짜 업체와 문자는 둔다', () => {
    const e = env();
    expect(dropStubs(e)).toEqual(['FINANCE_PROVIDER']);
    expect(e).toEqual({ NODE_ENV: 'production', ROUTE_PROVIDER: 'tmap', SMS_PROVIDER: 'stub' });
  });

  it('STUB_ALLOW=1 이거나 개발·시험이면 그대로 둔다', () => {
    for (const more of [{ STUB_ALLOW: '1' }, { NODE_ENV: 'test' }] as Record<string, string>[]) {
      const e = { ...env(), ...more };
      expect(dropStubs(e)).toEqual([]);
      expect(e.FINANCE_PROVIDER).toBe('stub');
    }
  });
});
