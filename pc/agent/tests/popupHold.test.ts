import { describe, expect, it } from 'vitest';
// @ts-expect-error 확장은 형식 없는 JavaScript 다.
import { isHomeShaped } from '../../extension/popupHold.js';
import { homeTarget } from '../src/homeAddress.js';

describe('새 창을 막아 두는 규칙', () => {
  const home = [
    'http://localhost/', 'https://app.localhost:8443/x', 'http://printer/', 'http://nas.local./', 'http://127.0.0.1:3000/', 'http://10.1.2.3/',
    'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.0.1?a', 'http://169.254.1.1/', 'http://100.64.0.1/', 'http://0.0.0.0/', 'http://2130706433/', // leak-guard:allow 대역 경계
    'http://user:pw@192.168.0.1/', 'http://[::1]/', 'http://[::]/', 'http://[fd00::1]/', 'http://[fe80::1]/', 'http://[::ffff:192.168.0.1]/', 'http://[64:ff9b::a00:1]/', 'http://[2002:a00:1::]/',
  ];

  it('PC 가 집 안으로 보는 주소·이름은 확장도 막아 둔다', () => {
    // 확장은 크롬이 정리한 주소를 본다.
    for (const url of home.map((u) => new URL(u).href)) {
      expect(homeTarget(url), url).toBeTruthy();
      expect(isHomeShaped(url), url).toBe(true);
    }
  });

  it('밖의 주소는 막지 않는다', () => {
    for (const url of ['http://example.test/', 'https://example.test/?u=http://127.0.0.1/', 'http://172.32.0.1/', 'http://100.128.0.1/', 'http://11.0.0.1/', 'http://[2001:db8::1]/', 'http://10.example.test/']) {
      expect(isHomeShaped(url), url).toBe(false);
    }
  });
});
