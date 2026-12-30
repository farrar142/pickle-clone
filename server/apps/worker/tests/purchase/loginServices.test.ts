import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isLoginService, LOGIN_SERVICE_HOSTS } from '@pickle/core/purchase/loginServices.js';

describe('로그인 서비스 목록', () => {
  it('공용 목록과 같고, 맨 위 문서의 완전히 같은 호스트만 잡는다', () => {
    const shared = JSON.parse(readFileSync(new URL('../../../../../schema/fixtures/login-services.json', import.meta.url), 'utf8')) as { services: Array<{ host: string }> };
    expect([...LOGIN_SERVICE_HOSTS].sort()).toEqual(shared.services.map((s) => s.host).sort());
    const [host] = LOGIN_SERVICE_HOSTS;
    expect(isLoginService(`www.${host}`, `www.${host}`)).toBe(true);
    expect(isLoginService(host!, 'shop.example')).toBe(false);
    expect(isLoginService(`a.${host}`, `a.${host}`)).toBe(false);
  });
});
