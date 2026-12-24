import { describe, expect, it } from 'vitest';
import { homeTarget, hostToResolve, isHomeAddress } from '../src/homeAddress.js';

describe('집 안 주소', () => {
  it.each([
    'http://localhost/', 'http://LOCALHOST.:8080/', 'http://api.localhost/', 'http://nas.local/', 'http://router/', 'ws://router/x',
  ])('집 안 이름 %s', (url) => {
    expect(homeTarget(url)).toBe('name');
    expect(hostToResolve(url)).toBeNull();
  });

  it.each([
    'http://127.0.0.1/', 'http://127.255.0.9/', 'http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://0.0.0.0/', 'http://0/',
    'http://10.0.0.1/', 'http://172.16.0.1/', 'http://172.31.255.255/', 'http://192.168.0.1/', 'http://169.254.169.254/', 'http://100.64.0.1/', 'http://100.127.255.255/', // leak-guard:allow 대역 경계
    'http://[::1]/', 'http://[::]/', 'http://[fc00::1]/', 'http://[fd12::1]/', 'http://[fe80::1]/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:c0a8:1]/', 'http://[::127.0.0.1]/', 'http://[64:ff9b::a00:1]/', 'http://[2002:c0a8:101::1]/',
  ])('집 안 주소 %s', (url) => {
    expect(homeTarget(url)).toBe('address');
  });

  it.each([
    'https://example.com/', 'http://172.15.0.1/', 'http://172.32.0.1/', 'http://100.63.0.1/', 'http://100.128.0.1/', 'http://11.0.0.1/', 'http://192.169.0.1/',
    'http://[2001:db8::1]/', 'http://[::ffff:8.8.8.8]/', 'http://[64:ff9b::808:808]/', 'http://[2002:808:808::1]/',
    'http://localhost.example.com/', 'http://example.localdomain/',
    'about:blank', 'file:///etc/hosts', 'not a url',
  ])('집 밖 %s', (url) => {
    expect(homeTarget(url)).toBeNull();
  });

  it('이름이 집 안 주소 하나로라도 풀리면 집 안이다', () => {
    expect(hostToResolve('https://Shop.Example.com./a')).toBe('shop.example.com');
    expect(homeTarget('https://shop.example.com/', ['203.0.113.5', '192.168.0.2'])).toBe('resolved');
    expect(homeTarget('https://shop.example.com/', ['203.0.113.5', '2001:db8::2'])).toBeNull();
  });

  it('응답의 접속 주소에도 쓴다(대괄호·영역 번호)', () => {
    expect(isHomeAddress('[::1]')).toBe(true);
    expect(isHomeAddress('fe80::1%12')).toBe(true);
    expect(isHomeAddress('203.0.113.5')).toBe(false);
  });
});
